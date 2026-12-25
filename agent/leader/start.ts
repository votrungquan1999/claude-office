import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  addLog,
  createList,
  listFolder,
  openList,
  removeOld,
} from "../../leader-cli/db.mjs";
import {
  followSessions,
  leaderLink,
  leaderState,
  nestedRunningLeader,
} from "../../leader-cli/members.mjs";
import { readProcessTable } from "../../leader-cli/sessions.mjs";
import { findClaude } from "../commands";
import {
  openInTerminal,
  readWindowRecord,
  removeLaunchFiles,
  type TerminalOpener,
  writeHireFiles,
  writeWakeFile,
} from "../terminal-launch";
import { hasTranscript } from "../transcript";
import { readTrustMap, resolveTrust } from "../trust";
import {
  firstMessage,
  instructionsIn,
  leaderName,
  type Rights,
  readInstructions,
  writeLeaderFolder,
} from "./prepare";

export interface StartOptions {
  home: string;
  folder: string;
  open: TerminalOpener;
  claudePath: string;
  /** Start again although the company's last leader is gone. */
  replace?: boolean;
  /** Reopen the company's last leader instead of making a new one. */
  wake?: boolean;
  /** Where the list lives; the Mac's usual place when absent. */
  listDir?: string;
  now?: () => number;
  /** How long to wait for the window to record claude's process, and how often to look. */
  waitMs?: number;
  pollMs?: number;
}

export interface StartResult {
  ok: boolean;
  message: string;
}

interface LeaderRow {
  id: string;
  name: string;
  session_id: string;
  pid: number | null;
  proc_start: string;
  started_at: number;
}

const CODE_FOLDER = fileURLToPath(
  new URL("../../leader-cli/", import.meta.url),
);

/** The command the leader runs, quoted for a shell when its path needs it. */
function leadCommand(): string {
  const path = join(CODE_FOLDER, "lead.mjs");
  return `node ${/^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`}`;
}

/** Whether a folder is the one a leader writes its instructions into. */
function isLeaderFolder(folder: string): boolean {
  return basename(folder) === "leader" && instructionsIn(folder) === "office";
}

/** What the checks before a start or a wake found: a refusal, or the leader row the command works on. */
type Checked = { refusal: StartResult } | { active: LeaderRow | undefined };

/** A refusal in one plain sentence. */
function refuse(message: string): { refusal: StartResult } {
  return { refusal: { ok: false, message } };
}

/**
 * The refusal of a start that would overwrite a CLAUDE.md the office did not write.
 * @param folder - The company's real folder.
 * @param list - The list, when there is one.
 * @returns The refusal, or undefined when there is no such file.
 */
function foreignInstructions(folder: string, list?: DatabaseSync) {
  const own = join(folder, "leader");
  if (instructionsIn(own) !== "other") return undefined;
  // Somebody may have edited the mark away, but a leader that worked there wrote the file.
  const known = list
    ?.prepare("SELECT 1 FROM leaders WHERE company_folder = ?")
    .get(folder);
  if (known) return undefined;
  return refuse(
    `${join(own, "CLAUDE.md")} was not written by the office, so no leader was started and nothing was changed: rename that leader folder, then start again.`,
  );
}

/** The refusal while another start or wake of the same company is under way. */
function justStarting(folder: string): StartResult {
  return {
    ok: false,
    message: `the leader of ${basename(folder)} is just starting; look at its window, or try again in a minute.`,
  };
}

/**
 * Checks everything on the existing list before anything is created.
 * @param options - What the owner asked for.
 * @param folder - The company's real folder.
 * @returns A refusal, or the company's active leader when it has one that may be replaced or woken.
 */
function checkCompany(options: StartOptions, folder: string): Checked {
  const { home } = options;
  const now = (options.now ?? Date.now)();
  const peek = openList(listFolder(home, options.listDir));
  if (!peek) {
    return options.wake
      ? refuse(
          `There is no leader of ${folder} to wake: start one without --wake.`,
        )
      : (foreignInstructions(folder) ?? { active: undefined });
  }
  const table = readProcessTable();
  // The owner may have typed /clear in a leader's window, or opened its conversation again by hand.
  followSessions(peek, home, table);
  const active = peek
    .prepare(
      "SELECT * FROM leaders WHERE company_folder = ? AND state = 'active'",
    )
    .get(folder) as LeaderRow | undefined;
  const state = active
    ? leaderState(peek, home, active, table, now)
    : undefined;
  const link = active ? leaderLink(home, active) : undefined;
  const nested = nestedRunningLeader(peek, home, folder, table, now);
  const foreign = foreignInstructions(folder, peek);
  peek.close();
  if (nested) {
    return refuse(
      `${nested.name} of ${nested.company_folder} is running inside or around this folder: close it first, an office has one leader for a folder and the ones in it.`,
    );
  }
  if (active && state === "running") {
    return refuse(
      `${active.name} of ${folder} is running${link ? ` (${link})` : ""}: close it first.`,
    );
  }
  if (active && state === "starting") {
    return { refusal: justStarting(folder) };
  }
  if (options.wake) {
    if (!active) {
      return refuse(
        `There is no leader of ${folder} to wake: start one without --wake.`,
      );
    }
    if (!hasTranscript(home, active.session_id)) {
      return refuse(
        `${active.name} has no saved conversation, so there is nothing to wake: start again with --replace.`,
      );
    }
    return { active };
  }
  if (active && !options.replace) {
    return refuse(
      `${active.name} of ${folder} has no running window: wake it (--wake), or start again with --replace.`,
    );
  }
  return foreign ?? { active };
}

/** The company's switches as the list stores them. */
function readRights(db: DatabaseSync, folder: string): Rights {
  const row = db
    .prepare(
      "SELECT right_questions q, right_permissions p, right_plans l, right_forms f, right_next n FROM companies WHERE folder = ?",
    )
    .get(folder) as { q: number; p: number; l: number; f: number; n: number };
  return {
    questions: row.q === 1,
    permissions: row.p === 1,
    plans: row.l === 1,
    forms: row.f === 1,
    next: row.n === 1,
  };
}

/** Waits for the window's script to record claude's process, then stores it; the office program deletes that file at its next start. */
async function storeProcess(
  db: DatabaseSync,
  options: StartOptions,
  leaderId: string,
  sessionId: string,
): Promise<void> {
  const deadline = Date.now() + (options.waitMs ?? 10_000);
  let record = readWindowRecord(options.home, sessionId);
  while (record.pid === undefined && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 100));
    record = readWindowRecord(options.home, sessionId);
  }
  if (record.pid !== undefined && record.started !== undefined) {
    db.prepare("UPDATE leaders SET pid = ?, proc_start = ? WHERE id = ?").run(
      record.pid,
      record.started,
      leaderId,
    );
  }
}

/** The reply of a started or woken leader; anything but a clear trust answer adds where the owner must answer. */
function reply(options: StartOptions, text: string, own: string): StartResult {
  const trust = readTrustMap(options.home);
  const trusted = trust ? resolveTrust(own, trust) === true : false;
  return {
    ok: true,
    message: [
      text,
      ...(trusted
        ? []
        : [
            "Claude may first ask in the new window whether you trust this folder: answer it there, the leader starts working only after that.",
          ]),
    ].join("\n"),
  };
}

/**
 * Looks for what would make a start fail or pretend, before the list is touched.
 * @param folder - The company's real folder.
 * @returns A refusal in one sentence, or undefined when all is well.
 */
function checkBeforeChanging(folder: string): StartResult | undefined {
  const own = join(folder, "leader");
  const found = statSync(own, { throwIfNoEntry: false });
  if (found && !found.isDirectory()) {
    return {
      ok: false,
      message: `${own} is a file, so no leader was started and nothing was changed: rename it, then start again.`,
    };
  }
  try {
    accessSync(found ? own : folder, constants.W_OK | constants.X_OK);
  } catch {
    return {
      ok: false,
      message: `${found ? own : folder} cannot be written to, so no leader was started and nothing was changed: make it writable, then start again.`,
    };
  }
  return undefined;
}

/**
 * Starts or wakes the leader of a company.
 * @param options - Where, and how to open the window.
 * @returns What happened, in plain words.
 */
export async function startLeader(options: StartOptions): Promise<StartResult> {
  const { home } = options;
  const now = options.now ?? Date.now;
  if (!existsSync(options.folder) || !statSync(options.folder).isDirectory()) {
    return { ok: false, message: `${options.folder} does not exist.` };
  }
  const folder = realpathSync(options.folder);
  if (isLeaderFolder(folder)) {
    return {
      ok: false,
      message: `${folder} is a leader's own folder: name the company folder above it.`,
    };
  }
  const checked = checkCompany(options, folder);
  if ("refusal" in checked) return checked.refusal;
  const { active } = checked;
  const unusable = checkBeforeChanging(folder);
  if (unusable) return unusable;
  const name = leaderName(folder);
  const db = createList(listFolder(home, options.listDir));
  removeOld(db, now());
  db.prepare(
    "INSERT OR IGNORE INTO companies (folder, created_at) VALUES (?, ?)",
  ).run(folder, now());
  const rights = readRights(db, folder);
  const own = writeLeaderFolder(
    folder,
    readInstructions(CODE_FOLDER),
    leadCommand(),
  );
  const extraArgs = ["--name", name, "--permission-mode", "auto"];
  const message = firstMessage({
    folder,
    rights,
    woken: options.wake === true,
  });
  let id: string;
  let sessionId: string;
  let script: string;
  let undo: () => void;
  if (options.wake && active) {
    id = active.id;
    sessionId = active.session_id;
    // One deciding write: of two wakes at once, only the one that still sees the old start time goes on.
    const claimed = db
      .prepare(
        "UPDATE leaders SET pid = NULL, proc_start = '', started_at = ? WHERE id = ? AND started_at = ?",
      )
      .run(now(), id, active.started_at);
    if (claimed.changes !== 1) {
      db.close();
      return justStarting(folder);
    }
    undo = () =>
      db
        .prepare(
          "UPDATE leaders SET pid = ?, proc_start = ?, started_at = ? WHERE id = ?",
        )
        .run(active.pid, active.proc_start, active.started_at, id);
    script = writeWakeFile({
      home,
      sessionId,
      folder: own,
      claudePath: options.claudePath,
      message,
      extraArgs,
    });
  } else {
    if (active) {
      db.prepare(
        "UPDATE leaders SET state = 'gone', ended_at = ? WHERE id = ? AND state = 'active'",
      ).run(now(), active.id);
    }
    id = randomUUID();
    sessionId = randomUUID();
    // The unique index lets one of two starts at once in; the other one adds nothing.
    const added = db
      .prepare(
        "INSERT INTO leaders (id, company_folder, session_id, name, state, started_at) VALUES (?, ?, ?, ?, 'active', ?) ON CONFLICT DO NOTHING",
      )
      .run(id, folder, sessionId, name, now());
    if (added.changes !== 1) {
      db.close();
      return justStarting(folder);
    }
    if (active) {
      addLog(db, { at: now(), folder, leaderId: active.id, kind: "replace" });
    }
    undo = () =>
      db
        .prepare("UPDATE leaders SET state = 'gone', ended_at = ? WHERE id = ?")
        .run(now(), id);
    script = writeHireFiles({
      home,
      sessionId,
      folder: own,
      claudePath: options.claudePath,
      message,
      extraArgs,
    });
  }
  try {
    await options.open(script);
  } catch (error) {
    removeLaunchFiles(home, sessionId);
    undo();
    db.close();
    return {
      ok: false,
      message: `could not open a Terminal window: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  addLog(db, {
    at: now(),
    folder,
    leaderId: id,
    kind: options.wake ? "wake" : "start",
  });
  await storeProcess(db, options, id, sessionId);
  db.close();
  return reply(
    options,
    `${options.wake ? "Woke" : "Started"} ${name} for ${folder}: this must be the folder the office shows as the company.`,
    own,
  );
}

/**
 * Reads the start command's arguments.
 * @param argv - The arguments after the script's name.
 * @param cwd - The folder the command was typed in; npm runs in the repo folder, so it passes the typed one as `INIT_CWD`.
 * @returns The folder and options, or the sentence that explains what is wrong.
 */
export function parseStartArgs(
  argv: string[],
  cwd: string,
): { folder: string; replace: boolean; wake: boolean } | { error: string } {
  const flags = argv.filter((arg) => arg.startsWith("--"));
  const unknown = flags.find(
    (flag) => flag !== "--replace" && flag !== "--wake",
  );
  if (unknown)
    return { error: `Unknown option ${unknown}. Options: --replace, --wake.` };
  const replace = flags.includes("--replace");
  const wake = flags.includes("--wake");
  if (replace && wake) return { error: "Use --replace or --wake, not both." };
  const [folder] = argv.filter((arg) => !arg.startsWith("--"));
  if (!folder) {
    return {
      error:
        "Usage: npm run leader -- <folder> [--wake | --replace]: name the company folder.",
    };
  }
  return { folder: resolve(cwd, folder), replace, wake };
}

/** Runs the command from a shell: opens a real Terminal window, so tests never call it. */
async function main(): Promise<void> {
  const parsed = parseStartArgs(
    process.argv.slice(2),
    process.env.INIT_CWD ?? process.cwd(),
  );
  if ("error" in parsed) {
    process.stderr.write(`${parsed.error}\n`);
    process.exitCode = 1;
    return;
  }
  const home = homedir();
  const claudePath = findClaude(home);
  if (!claudePath) {
    process.stderr.write(
      "claude is not installed where this command can see it.\n",
    );
    process.exitCode = 1;
    return;
  }
  const result = await startLeader({
    ...parsed,
    home,
    claudePath,
    open: openInTerminal,
  });
  process.stdout.write(`${result.message}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}
