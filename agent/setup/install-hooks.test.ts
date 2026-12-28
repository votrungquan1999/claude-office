import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildLeaderHookEntries, OFFICE_HOOK_EVENTS } from "./hook-entries";
import {
  installApprovalRule,
  installHooks,
  installLeaderHooks,
  refreshLeaderHooks,
} from "./install-hooks";

const USAGE_PROMPT = {
  hooks: [
    {
      type: "command",
      command: "node /home/u/.claude/claude-usage/hooks/user-prompt-submit.mjs",
    },
  ],
};
const USAGE_START = {
  hooks: [
    {
      type: "command",
      command: "node /home/u/.claude/claude-usage/hooks/session-start.mjs",
    },
  ],
};

/** Shaped like the owner's real file: other tools' hooks, status line, env and MCP servers. */
const OWNERS_SETTINGS = {
  env: { SECRET_TOKEN: "do-not-print-me" },
  hooks: {
    UserPromptSubmit: [USAGE_PROMPT],
    SessionStart: [USAGE_START],
  },
  statusLine: { type: "command", command: "node status.mjs" },
  mcpServers: { demo: { command: "demo" } },
};

describe("installing the office hooks", () => {
  let home: string;
  let repo: string;
  let settingsFile: string;
  let printed: string[];

  const install = () =>
    installHooks({ home, repoRoot: repo, print: (line) => printed.push(line) });
  const writeSettings = (content: unknown, mode = 0o644) => {
    writeFileSync(
      settingsFile,
      typeof content === "string" ? content : JSON.stringify(content, null, 4),
    );
    chmodSync(settingsFile, mode);
  };
  const readSettings = () => JSON.parse(readFileSync(settingsFile, "utf8"));
  const claudeDir = () => join(home, ".claude");

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "claude-office-install-"));
    repo = mkdtempSync(join(tmpdir(), "claude-office-repo-"));
    mkdirSync(claudeDir(), { recursive: true });
    settingsFile = join(claudeDir(), "settings.json");
    printed = [];
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  it("adds the office entries on every event next to the owner's own hooks and keeps everything else", () => {
    // Given the owner's settings with other tools' hooks, mode 0644
    writeSettings(OWNERS_SETTINGS);
    const before = readFileSync(settingsFile, "utf8");

    // When setup installs the hooks
    const result = install();

    // Then the other tools' entries are still first on their events, and the office is on all 15
    const settings = readSettings();
    expect(result.settings).toBe("updated");
    expect(settings.hooks.UserPromptSubmit[0]).toEqual(USAGE_PROMPT);
    expect(settings.hooks.SessionStart[0]).toEqual(USAGE_START);
    expect(Object.keys(settings.hooks).sort()).toEqual(
      [...OFFICE_HOOK_EVENTS].sort(),
    );
    for (const event of OFFICE_HOOK_EVENTS) {
      const commands = settings.hooks[event].flatMap(
        (group: { hooks: Array<{ command: string }> }) =>
          group.hooks.map((hook) => hook.command),
      );
      expect(
        commands.filter((command: string) =>
          command.includes("/claude-office/hooks/claude-office-hook.mjs"),
        ),
      ).toHaveLength(1);
    }

    // And nothing outside hooks changed, the mode is kept, and one backup holds the original
    const { hooks: _hooks, ...rest } = settings;
    const { hooks: _original, ...originalRest } = OWNERS_SETTINGS;
    expect(rest).toEqual(originalRest);
    expect(statSync(settingsFile).mode & 0o777).toBe(0o644);
    expect(readFileSync(`${settingsFile}.backup-claude-office`, "utf8")).toBe(
      before,
    );

    // And the link points at the repo, and nothing printed the env values
    expect(readlinkSync(join(claudeDir(), "claude-office"))).toBe(repo);
    expect(printed.join("\n")).not.toContain("do-not-print-me");
    expect(readdirSync(claudeDir()).sort()).toEqual([
      "claude-office",
      "settings.json",
      "settings.json.backup-claude-office",
    ]);
  });

  it("changes nothing when run again: same bytes, same modification time, no new files", () => {
    // Given settings that setup already patched once
    writeSettings(OWNERS_SETTINGS);
    install();
    const bytes = readFileSync(settingsFile, "utf8");
    const modified = statSync(settingsFile).mtimeMs;
    const files = readdirSync(claudeDir()).sort();

    // When setup runs again
    const result = install();

    // Then nothing was touched
    expect(result).toEqual({ link: "unchanged", settings: "unchanged" });
    expect(readFileSync(settingsFile, "utf8")).toBe(bytes);
    expect(statSync(settingsFile).mtimeMs).toBe(modified);
    expect(readdirSync(claudeDir()).sort()).toEqual(files);
  });

  it.each([
    ["unparseable JSON", "{ not json", /settings\.json.*not valid JSON/],
    [
      "a hooks list that is not an array",
      JSON.stringify({ hooks: { Stop: { oops: true } } }),
      /hooks\.Stop.*array/,
    ],
  ])(
    "stops without touching anything when settings hold %s",
    (_name, content, message) => {
      // Given a settings file setup cannot safely merge into
      writeSettings(content);

      // When setup runs
      // Then it refuses with a clear reason
      expect(() => install()).toThrow(message);

      // And the file is untouched, with no backup or temp file left behind
      expect(readFileSync(settingsFile, "utf8")).toBe(content);
      expect(readdirSync(claudeDir())).toEqual(["settings.json"]);
    },
  );

  it("keeps a foreign hook that shares a group with an old office entry and leaves exactly one office hook per event", () => {
    // Given old-shape office entries: one sharing a group with another tool's hook, one with a matcher and no async flag
    const oldCommand =
      "node /home/u/.claude/claude-office/hooks/claude-office-hook.mjs";
    const foreign = { type: "command", command: "node other-tool.mjs" };
    writeSettings({
      hooks: {
        Stop: [
          { hooks: [foreign, { type: "command", command: oldCommand }] },
          USAGE_START,
          { hooks: [{ type: "command", command: oldCommand }, foreign] },
        ],
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: oldCommand }],
          },
        ],
      },
    });

    // When setup runs
    install();

    // Then the foreign hook and its position survive and the old office hook became the new one, in place
    const { hooks } = readSettings();
    expect(hooks.Stop[0].hooks[0]).toEqual(foreign);
    expect(hooks.Stop[0].hooks[1]).toMatchObject({
      async: true,
      command: expect.stringContaining("|| true"),
    });
    expect(hooks.Stop[1]).toEqual(USAGE_START);
    expect(hooks.Stop).toHaveLength(3);
    // And the repeated office hook in a later group is gone while its foreign neighbour stays
    expect(hooks.Stop[2].hooks).toEqual([foreign]);
    const officeStop = hooks.Stop.flatMap(
      (group: { hooks: { command: string }[] }) => group.hooks,
    ).filter((hook: { command: string }) =>
      hook.command.includes("claude-office-hook"),
    );
    expect(officeStop).toHaveLength(1);
    expect(hooks.Stop[0].hooks).toHaveLength(2);
    // And a stale matcher no longer limits the office entry
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse[0].matcher).toBeUndefined();
    expect(hooks.PreToolUse[0].hooks[0]).toMatchObject({ async: true });
  });

  it("patches a symlinked settings file at its target and keeps it a symlink", () => {
    // Given settings.json is a symlink into a dotfiles folder
    const dotfiles = mkdtempSync(join(tmpdir(), "claude-office-dotfiles-"));
    try {
      const real = join(dotfiles, "settings.json");
      writeFileSync(real, JSON.stringify(OWNERS_SETTINGS));
      chmodSync(real, 0o640);
      symlinkSync(real, settingsFile);

      // When setup runs
      install();

      // Then the target is patched with its mode and backup beside it, and the link is intact
      expect(lstatSync(settingsFile).isSymbolicLink()).toBe(true);
      expect(readlinkSync(settingsFile)).toBe(real);
      expect(JSON.parse(readFileSync(real, "utf8")).hooks.Stop).toHaveLength(1);
      expect(statSync(real).mode & 0o777).toBe(0o640);
      expect(existsSync(`${real}.backup-claude-office`)).toBe(true);
      expect(existsSync(`${settingsFile}.backup-claude-office`)).toBe(false);
    } finally {
      rmSync(dotfiles, { recursive: true, force: true });
    }
  });

  it("creates private settings when none exist, with no backup", () => {
    // Given no settings file at all
    // When setup runs
    const result = install();

    // Then a new file holds just the office hooks, private to the user
    expect(result.settings).toBe("created");
    expect(Object.keys(readSettings().hooks)).toHaveLength(15);
    expect(statSync(settingsFile).mode & 0o777).toBe(0o600);
    expect(existsSync(`${settingsFile}.backup-claude-office`)).toBe(false);
  });

  it("refuses to replace a real folder where the link belongs and leaves the settings untouched", () => {
    // Given a real folder at ~/.claude/claude-office
    mkdirSync(join(claudeDir(), "claude-office"));
    writeSettings(OWNERS_SETTINGS);
    const before = readFileSync(settingsFile, "utf8");

    // When setup runs
    // Then it refuses and changes nothing
    expect(() => install()).toThrow(/not a symlink/);
    expect(readFileSync(settingsFile, "utf8")).toBe(before);
    expect(existsSync(join(claudeDir(), "claude-office"))).toBe(true);
  });

  it("points a link left over from a moved checkout at the current repo", () => {
    // Given a link to an old checkout
    symlinkSync(
      "/nonexistent/old-checkout",
      join(claudeDir(), "claude-office"),
    );

    // When setup runs
    const result = install();

    // Then the link follows the repo
    expect(result.link).toBe("relinked");
    expect(readlinkSync(join(claudeDir(), "claude-office"))).toBe(repo);
  });
});

describe("installing the leader's waiting entries", () => {
  const SCRIPT = "/Users/q/.claude/claude-office/hooks/claude-office-wait.mjs";
  const OFFICE_BACKUP = ".backup-claude-office";
  const LEADER_BACKUP = ".backup-claude-office-leader";
  let folder: string;
  let settingsFile: string;

  const entries = (script = SCRIPT) => buildLeaderHookEntries({ script });
  const install = (script = SCRIPT) =>
    installLeaderHooks({ settingsFile, entries: entries(script) });
  const readSettings = () => JSON.parse(readFileSync(settingsFile, "utf8"));
  /** Every command of an event, flattened over its groups. */
  const commandsOf = (event: string): string[] =>
    (readSettings().hooks[event] ?? []).flatMap(
      (group: { hooks: Array<{ command: string }> }) =>
        group.hooks.map((hook) => hook.command),
    );

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "claude-office-leader-install-"));
    mkdirSync(join(folder, ".claude"));
    settingsFile = join(folder, ".claude", "settings.json");
  });
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it("adds the three entries in groups of their own beside the owner's hooks, and keeps a second backup", () => {
    // Given the owner's settings, already patched by the office setup once, with its backup
    writeFileSync(settingsFile, JSON.stringify(OWNERS_SETTINGS));
    installHooks({ home: folder, repoRoot: folder });
    const settingsWithOffice = readFileSync(settingsFile, "utf8");
    const firstBackup = readFileSync(`${settingsFile}${OFFICE_BACKUP}`, "utf8");

    // When the leader's entries are added
    const result = install();

    // Then the three events hold the new command in a group of its own, after the other hooks
    expect(result).toBe("updated");
    const { hooks } = readSettings();
    for (const event of ["PermissionRequest", "Elicitation", "Stop"]) {
      const groups = hooks[event] as Array<{
        hooks: Array<{ command: string; async?: boolean }>;
      }>;
      const ours = groups.filter((group) =>
        group.hooks.some((hook) => hook.command.includes(SCRIPT)),
      );
      expect(ours).toHaveLength(1);
      expect(ours[0].hooks).toHaveLength(1);
      expect(ours[0].hooks[0].async).toBeUndefined();
    }
    // And the office's own async entry on those events is the one it was
    expect(
      commandsOf("Stop").some((command) =>
        command.includes("claude-office-hook.mjs"),
      ),
    ).toBe(true);
    // And the owner's other hooks stand where they were
    expect(hooks.UserPromptSubmit[0]).toEqual(USAGE_PROMPT);

    // And a second backup holds the settings from before, while the first one is untouched
    expect(readFileSync(`${settingsFile}${LEADER_BACKUP}`, "utf8")).toBe(
      settingsWithOffice,
    );
    expect(readFileSync(`${settingsFile}${OFFICE_BACKUP}`, "utf8")).toBe(
      firstBackup,
    );
  });

  it("changes nothing when run again, and neither setup nor the leader's start undoes the other's entries", () => {
    // Given settings that hold the leader's entries and the office's
    writeFileSync(settingsFile, JSON.stringify(OWNERS_SETTINGS));
    install();
    installHooks({ home: folder, repoRoot: folder });
    const bytes = readFileSync(settingsFile, "utf8");
    const modified = statSync(settingsFile).mtimeMs;

    // When both run again
    const leaderAgain = install();
    const officeAgain = installHooks({ home: folder, repoRoot: folder });

    // Then neither changed a byte
    expect(leaderAgain).toBe("unchanged");
    expect(officeAgain.settings).toBe("unchanged");
    expect(readFileSync(settingsFile, "utf8")).toBe(bytes);
    expect(statSync(settingsFile).mtimeMs).toBe(modified);

    // And each event has exactly one entry of each kind
    const stop = commandsOf("Stop");
    expect(
      stop.filter((command) => command.includes("claude-office-hook.mjs")),
    ).toHaveLength(1);
    expect(
      stop.filter((command) => command.includes("claude-office-wait.mjs")),
    ).toHaveLength(1);
  });

  it("replaces an entry that names an old script path instead of adding a second one", () => {
    // Given entries that point at a checkout that moved
    writeFileSync(settingsFile, JSON.stringify(OWNERS_SETTINGS));
    install("/old/place/hooks/claude-office-wait.mjs");

    // When the entries are added for the new path
    install();

    // Then each event has one entry and it names the new path
    for (const event of ["PermissionRequest", "Elicitation", "Stop"]) {
      const waits = commandsOf(event).filter((command) =>
        command.includes("claude-office-wait.mjs"),
      );
      expect(waits).toHaveLength(1);
      expect(waits[0]).toContain(SCRIPT);
    }
  });

  it.each([
    ["unparseable JSON", "{ not json", /not valid JSON/],
    [
      "a hooks list that is not an array",
      JSON.stringify({ hooks: { Stop: { oops: true } } }),
      /hooks\.Stop.*array/,
    ],
  ])(
    "stops without touching anything when settings hold %s",
    (_name, content, message) => {
      // Given settings the merge cannot read
      writeFileSync(settingsFile, content);

      // When the entries are added
      // Then it refuses, and leaves the file as it was with no backup
      expect(() => install()).toThrow(message);
      expect(readFileSync(settingsFile, "utf8")).toBe(content);
      expect(readdirSync(join(folder, ".claude"))).toEqual(["settings.json"]);
    },
  );

  it("patches a symlinked settings file at its target and keeps the link", () => {
    // Given settings.json is a link into a dotfiles folder
    const dotfiles = mkdtempSync(join(tmpdir(), "claude-office-dotfiles-"));
    try {
      const real = join(dotfiles, "settings.json");
      writeFileSync(real, JSON.stringify(OWNERS_SETTINGS));
      symlinkSync(real, settingsFile);

      // When the entries are added
      install();

      // Then the target holds them with its backup beside it, and the link is intact
      expect(lstatSync(settingsFile).isSymbolicLink()).toBe(true);
      expect(readFileSync(real, "utf8")).toContain("claude-office-wait.mjs");
      expect(existsSync(`${real}${LEADER_BACKUP}`)).toBe(true);
      expect(existsSync(`${settingsFile}${LEADER_BACKUP}`)).toBe(false);
    } finally {
      rmSync(dotfiles, { recursive: true, force: true });
    }
  });

  it("keeps the entries current for setup where they exist, and adds none where they do not", () => {
    // Given a Mac that never had a leader: setup has patched the settings only for the office
    writeFileSync(settingsFile, JSON.stringify(OWNERS_SETTINGS));
    installHooks({ home: folder, repoRoot: folder });
    const before = readFileSync(settingsFile, "utf8");

    // When setup refreshes the leader's entries
    // Then it adds none and leaves the file alone
    expect(refreshLeaderHooks({ home: folder })).toBe("absent");
    expect(readFileSync(settingsFile, "utf8")).toBe(before);
    expect(existsSync(`${settingsFile}${LEADER_BACKUP}`)).toBe(false);

    // And once a leader's entries exist for an old checkout path, the refresh points them at the link
    install("/old/place/hooks/claude-office-wait.mjs");
    expect(refreshLeaderHooks({ home: folder })).toBe("updated");
    const waits = commandsOf("PermissionRequest").filter((command) =>
      command.includes("claude-office-wait.mjs"),
    );
    expect(waits).toHaveLength(1);
    expect(waits[0]).toContain(
      `${folder}/.claude/claude-office/hooks/claude-office-wait.mjs`,
    );
  });
});

describe("installing the safety setting for a yes that a leader passes on", () => {
  let home: string;
  let settingsFile: string;

  const install = () => installApprovalRule({ home });
  const readSettings = () => JSON.parse(readFileSync(settingsFile, "utf8"));
  const ours = expect.stringMatching(/^Claude Office leader: /);

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "claude-office-approval-"));
    mkdirSync(join(home, ".claude"));
    settingsFile = join(home, ".claude", "settings.json");
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it("adds one entry beside Claude Code's own list, keeps the rest and a backup of its own, and changes nothing when run again", () => {
    // Given the owner's settings without anything for auto mode
    const before = JSON.stringify(OWNERS_SETTINGS);
    writeFileSync(settingsFile, before);

    // When setup adds the entry
    expect(install()).toBe("updated");

    // Then the built-in list still counts, everything else is as it was, and the backup holds the original
    expect(readSettings()).toEqual({
      ...OWNERS_SETTINGS,
      autoMode: { allow: ["$defaults", ours] },
    });
    expect(
      readFileSync(`${settingsFile}.backup-claude-office-approval`, "utf8"),
    ).toBe(before);

    // And a second run changes nothing
    expect(install()).toBe("unchanged");
  });

  it("keeps the owner's own list as it is, and replaces an older wording of the entry in its place", () => {
    // Given a list the owner wrote without the built-in one, with an older wording between two entries
    writeFileSync(
      settingsFile,
      JSON.stringify({
        autoMode: {
          allow: ["first", "Claude Office leader: older words", "last"],
          environment: ["$defaults"],
        },
      }),
    );

    // When setup runs
    install();

    // Then only the wording changed
    const { autoMode } = readSettings();
    expect(autoMode).toEqual({
      allow: ["first", ours, "last"],
      environment: ["$defaults"],
    });
    expect(autoMode.allow[1]).not.toContain("older words");
  });

  it("stops without touching anything when the list is not a list", () => {
    // Given a list that setup cannot read
    const content = JSON.stringify({ autoMode: { allow: "everything" } });
    writeFileSync(settingsFile, content);

    // When setup runs, then it refuses and leaves the file as it was with no backup
    expect(install).toThrow(/autoMode\.allow.*array/);
    expect(readFileSync(settingsFile, "utf8")).toBe(content);
    expect(readdirSync(join(home, ".claude"))).toEqual(["settings.json"]);
  });
});
