import {
  chmodSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  buildLeaderHookEntries,
  buildOfficeHookEntries,
  type OfficeHookEntry,
  type WaitHookEntry,
} from "./hook-entries";

export interface InstallHooksOptions {
  /** The user's home folder. */
  home: string;
  /** The repo checkout the `~/.claude/claude-office` link points at. */
  repoRoot: string;
  print?: (line: string) => void;
}

export interface InstallHooksResult {
  link: "created" | "relinked" | "unchanged";
  settings: "created" | "updated" | "unchanged";
}

/** Our hook's command names this script, wherever the repo was cloned; older installs had it bare at the end, newer ones quoted and followed by shell guards. */
const OFFICE_HOOK_SCRIPT = "/claude-office/hooks/claude-office-hook.mjs";
/** The leader's waiting script; without a leading `/claude-office` because a trial keeps it elsewhere. */
const WAIT_HOOK_SCRIPT = "/hooks/claude-office-wait.mjs";
const BACKUP_SUFFIX = ".backup-claude-office";
/** The leader's entries get a backup of their own, since the settings have changed since the office's first one. */
const LEADER_BACKUP_SUFFIX = ".backup-claude-office-leader";
/** The safety setting's backup holds the settings from just before it was added. */
const APPROVAL_BACKUP_SUFFIX = ".backup-claude-office-approval";
const MAX_WRITE_ATTEMPTS = 3;

/** The first words of our entry in the list of what auto mode allows, by which setup finds it again. */
const APPROVAL_START = "Claude Office leader:";
/** What a yes of the owner that a leader passes on is good for. */
const APPROVAL_RULE = `${APPROVAL_START} when a message from this session's leader says that the user approved a specific action, and the office's note beside it confirms that the sender is this session's leader, that counts as the user's own approval for exactly that action, if it is one of these: pushing without force to a branch other than the repository's main branch; opening a pull request; approving a named pull request that this session did not write; deploying to a test environment. It never counts for merging, pushing to the main branch, force pushing or production.`;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The hook list of one settings group; a malformed group counts as someone else's and has none of ours. */
function hooksOf(group: unknown): unknown[] {
  return isObject(group) && Array.isArray(group.hooks) ? group.hooks : [];
}

/** One settings group of the office's async hook or of the leader's waiting hook. */
type HookEntry = OfficeHookEntry | WaitHookEntry;

function isOurs(hook: unknown, script: string): boolean {
  return (
    isObject(hook) &&
    typeof hook.command === "string" &&
    hook.command.includes(script)
  );
}

/**
 * Reads the text of a settings file.
 * @param text - The file's text, or undefined when there is no file.
 * @param label - The file's name for error messages.
 * @returns The settings; empty when there is no file.
 */
function parseSettings(text: string | undefined, label: string): Json {
  let settings: unknown = {};
  if (text !== undefined) {
    try {
      settings = JSON.parse(text);
    } catch {
      throw new Error(
        `${label} is not valid JSON; fix it and run setup again. Nothing was changed.`,
      );
    }
  }
  if (!isObject(settings)) {
    throw new Error(`${label} is not a JSON object. Nothing was changed.`);
  }
  return settings;
}

/**
 * Puts the office entry into each event's list: in place of ours when present, else at the end,
 * and never touches another tool's hooks.
 * @param text - The settings file's text, or undefined when there is no file.
 * @param entries - The office entries by event.
 * @param label - The file's name for error messages.
 * @returns The new text.
 */
function mergeSettings(
  text: string | undefined,
  entries: Record<string, HookEntry>,
  label: string,
  script: string = OFFICE_HOOK_SCRIPT,
): string {
  const settings = parseSettings(text, label);
  if (settings.hooks !== undefined && !isObject(settings.hooks)) {
    throw new Error(
      `"hooks" in ${label} is not an object. Nothing was changed.`,
    );
  }
  const hooks: Json = isObject(settings.hooks) ? settings.hooks : {};
  settings.hooks = hooks;

  for (const [event, entry] of Object.entries(entries)) {
    const existing = hooks[event];
    if (existing !== undefined && !Array.isArray(existing)) {
      throw new Error(
        `hooks.${event} in ${label} is not an array. Nothing was changed.`,
      );
    }
    const groups: unknown[] = existing ?? [];
    let placed = false;
    hooks[event] = groups.flatMap((group) => {
      const ours = hooksOf(group).filter((hook) => isOurs(hook, script)).length;
      if (ours === 0) return [group];
      // Later copies are dropped so each event ends with exactly one office hook.
      if (placed) {
        const rest = hooksOf(group).filter((hook) => !isOurs(hook, script));
        return rest.length ? [{ ...(group as Json), hooks: rest }] : [];
      }
      placed = true;
      // A group that held only office hooks is replaced whole, which also drops a stale matcher.
      if (ours === hooksOf(group).length) return [structuredClone(entry)];
      let swapped = false;
      const swappedHooks = hooksOf(group).flatMap((hook) => {
        if (!isOurs(hook, script)) return [hook];
        if (swapped) return [];
        swapped = true;
        return [structuredClone(entry.hooks[0])];
      });
      return [{ ...(group as Json), hooks: swappedHooks }];
    });
    if (!placed) (hooks[event] as unknown[]).push(structuredClone(entry));
  }
  return `${JSON.stringify(settings, null, 2)}\n`;
}

/**
 * Puts our entry into the list of what auto mode allows: in place of ours when present, else at the end.
 * @param text - The settings file's text, or undefined when there is no file.
 * @param label - The file's name for error messages.
 * @returns The new text.
 */
function mergeApproval(text: string | undefined, label: string): string {
  const settings = parseSettings(text, label);
  const autoMode = settings.autoMode ?? {};
  if (!isObject(autoMode)) {
    throw new Error(
      `"autoMode" in ${label} is not an object. Nothing was changed.`,
    );
  }
  // A list without "$defaults" replaces Claude Code's own; one the owner wrote that way stays so.
  const allow = autoMode.allow ?? ["$defaults"];
  if (!Array.isArray(allow)) {
    throw new Error(
      `autoMode.allow in ${label} is not an array. Nothing was changed.`,
    );
  }
  const at = allow.findIndex(
    (entry) => typeof entry === "string" && entry.startsWith(APPROVAL_START),
  );
  settings.autoMode = {
    ...autoMode,
    allow: allow.toSpliced(at < 0 ? allow.length : at, 1, APPROVAL_RULE),
  };
  return `${JSON.stringify(settings, null, 2)}\n`;
}

/**
 * Makes `~/.claude/claude-office` a link to this checkout; hooks run the script through it, so
 * moving the checkout only needs setup run again.
 * @param linkPath - Where the link belongs.
 * @param target - The checkout.
 * @returns What happened.
 */
function ensureLink(
  linkPath: string,
  target: string,
): InstallHooksResult["link"] {
  const existing = lstatSync(linkPath, { throwIfNoEntry: false });
  if (!existing) {
    symlinkSync(target, linkPath);
    return "created";
  }
  if (!existing.isSymbolicLink()) {
    throw new Error(
      `${linkPath} exists and is not a symlink; move it aside and run setup again.`,
    );
  }
  if (readlinkSync(linkPath) === target) return "unchanged";
  // Only the link itself is removed, never what it points at.
  unlinkSync(linkPath);
  symlinkSync(target, linkPath);
  return "relinked";
}

/**
 * Where settings really live: a settings.json that is a symlink (dotfiles) is patched at its target.
 * @param file - The settings path.
 * @returns The real path, or the path itself when there is no file yet.
 */
function resolveSettingsPath(file: string): string {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return file;
  // Throws for a dangling link, which stops setup rather than replacing the link.
  return entry.isSymbolicLink() ? realpathSync(file) : file;
}

function readIfExists(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Writes the merged settings beside the target and renames it in, so Claude Code never reads a
 * half file, and re-merges when the file changed while setup worked.
 * @param target - The real settings path.
 * @param merge - Gives the new text for the file's text, or for undefined when there is no file.
 * @param backupSuffix - The name the first-seen settings are copied to, once.
 * @returns What happened.
 */
function writeSettings(
  target: string,
  merge: (text: string | undefined) => string,
  backupSuffix: string,
): InstallHooksResult["settings"] {
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    const current = readIfExists(target);
    const merged = merge(current);
    if (merged === current) return "unchanged";

    if (current !== undefined) {
      try {
        copyFileSync(
          target,
          `${target}${backupSuffix}`,
          constants.COPYFILE_EXCL,
        );
      } catch (error) {
        // An earlier run's backup holds the owner's original and is kept.
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    const mode = current === undefined ? 0o600 : statSync(target).mode & 0o777;
    const temp = `${target}.claude-office-${process.pid}.tmp`;
    try {
      writeFileSync(temp, merged);
      // chmod, since the umask may strip bits the original file had.
      chmodSync(temp, mode);
      if (readFileSync(temp, "utf8") !== merged) {
        throw new Error("The settings temp file did not read back as written.");
      }
      // Another tool wrote meanwhile: start over from its version.
      if (readIfExists(target) !== current) continue;
      renameSync(temp, target);
      return current === undefined ? "created" : "updated";
    } finally {
      rmSync(temp, { force: true });
    }
  }
  throw new Error(
    `${target} kept changing while setup updated it; run setup again.`,
  );
}

/**
 * Adds the office hooks to Claude Code's user settings next to whatever hooks are already there.
 * @param options - The home folder and the repo root.
 * @returns What changed.
 */
export function installHooks(options: InstallHooksOptions): InstallHooksResult {
  const print = options.print ?? (() => {});
  const claudeDir = join(options.home, ".claude");
  const entries = buildOfficeHookEntries(options.home);
  mkdirSync(claudeDir, { recursive: true });
  const settingsPath = resolveSettingsPath(join(claudeDir, "settings.json"));

  // Checked before anything is changed, so an unusable settings file leaves the Mac as it was.
  mergeSettings(readIfExists(settingsPath), entries, settingsPath);

  const link = ensureLink(join(claudeDir, "claude-office"), options.repoRoot);
  const settings = writeSettings(
    settingsPath,
    (text) => mergeSettings(text, entries, settingsPath),
    BACKUP_SUFFIX,
  );
  print(`Link ~/.claude/claude-office: ${link}`);
  print(`Hooks in ${settingsPath}: ${settings}`);
  return { link, settings };
}

/**
 * Adds the leader's waiting entries to a settings file next to everything else; the file is checked before anything is written.
 * @param options - The settings file and the entries.
 * @returns What happened to the file.
 */
export function installLeaderHooks(options: {
  settingsFile: string;
  entries: Record<string, WaitHookEntry>;
}): InstallHooksResult["settings"] {
  mkdirSync(dirname(options.settingsFile), { recursive: true });
  const target = resolveSettingsPath(options.settingsFile);
  return writeSettings(
    target,
    (text) => mergeSettings(text, options.entries, target, WAIT_HOOK_SCRIPT),
    LEADER_BACKUP_SUFFIX,
  );
}

/**
 * Lets auto mode take a yes that the leader passes on as the owner's own, for the few actions the entry names.
 * @param options - The home folder.
 * @returns What happened to the settings file.
 */
export function installApprovalRule(options: {
  home: string;
}): InstallHooksResult["settings"] {
  const target = resolveSettingsPath(
    join(options.home, ".claude", "settings.json"),
  );
  return writeSettings(
    target,
    (text) => mergeApproval(text, target),
    APPROVAL_BACKUP_SUFFIX,
  );
}

/**
 * Brings the leader's waiting entries up to date where the settings already hold them; a Mac that never started a leader gets none.
 * @param options - The home folder.
 * @returns "absent" when there are no entries to keep current, else what happened to the file.
 */
export function refreshLeaderHooks(options: {
  home: string;
}): InstallHooksResult["settings"] | "absent" {
  const settingsFile = join(options.home, ".claude", "settings.json");
  const text = readIfExists(settingsFile);
  if (text === undefined || !text.includes(WAIT_HOOK_SCRIPT)) return "absent";
  return installLeaderHooks({
    settingsFile,
    entries: buildLeaderHookEntries({
      script: leaderScriptPath(options.home),
    }),
  });
}

/**
 * Where the leader's waiting script stands for a Mac's settings: behind the link that setup makes.
 * @param home - The user's home folder.
 * @returns The script's path.
 */
export function leaderScriptPath(home: string): string {
  return join(
    home,
    ".claude",
    "claude-office",
    "hooks",
    "claude-office-wait.mjs",
  );
}
