import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
} from "node:fs";
import { join, sep } from "node:path";

/** How much of a conversation file is read to see how it began; the whole file can be hundreds of MB. */
const HEAD_BYTES = 256 * 1024;

/** One `ps -o pid=,ppid=,tty=,lstart=,args=` line. */
const PROCESS_LINE =
  /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s*(.*)$/;

/** One `ps -o pid=,lstart=,args=` line. */
const LINE_WITHOUT_TTY =
  /^\s*(\d+)\s+([A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s*(.*)$/;

/** `ps -o lstart` in the C locale, e.g. "Mon Nov  6 08:00:00 2026". */
const C_LOCALE_DATE =
  /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/;

/**
 * Collapses runs of spaces so two spellings of one start time compare equal.
 * @param {string} text - A start time.
 * @returns {string} The same time with single spaces.
 */
export function normalizeStart(text) {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Reads every running process in one call, in the locale and zone Claude Code records.
 * @returns {Map<number, {started: string, args: string, ppid: number}>} Each pid with its start time and command line.
 */
export function readProcessTable() {
  const stdout = execFileSync(
    "ps",
    ["-ww", "-A", "-o", "pid=,ppid=,tty=,lstart=,args="],
    {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    },
  );
  const table = new Map();
  for (const line of stdout.split("\n")) {
    const match = PROCESS_LINE.exec(line);
    if (match) {
      table.set(Number(match[1]), {
        ppid: Number(match[2]),
        started: normalizeStart(match[4]),
        args: match[5].trim(),
      });
    }
  }
  return table;
}

/**
 * Reads a few processes in one call.
 * @param {number[]} pids - The processes to look up; ones that do not exist are left out.
 * @returns {Map<number, {started: string, args: string}>} Each running pid with its start time and command line.
 */
export function processInfo(pids) {
  const wanted = [
    ...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0)),
  ];
  const table = new Map();
  if (wanted.length === 0) return table;
  let stdout = "";
  try {
    stdout = execFileSync(
      "ps",
      ["-ww", "-p", wanted.join(","), "-o", "pid=,lstart=,args="],
      {
        encoding: "utf8",
        env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
  } catch (error) {
    // ps exits 1 when one of the pids is gone, and still lists the others.
    stdout = typeof error?.stdout === "string" ? error.stdout : "";
  }
  for (const line of stdout.split("\n")) {
    const match = LINE_WITHOUT_TTY.exec(line);
    if (match) {
      table.set(Number(match[1]), {
        started: normalizeStart(match[2]),
        args: match[3].trim(),
      });
    }
  }
  return table;
}

/**
 * Whether any process has this pid; cheaper than `ps`, but blind to a reused pid.
 * @param {number} pid - The process.
 * @returns {boolean} True when it exists.
 */
export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Another user's process exists but may not be signalled.
    return error?.code === "EPERM";
  }
}

/**
 * Whether a recorded process is the one running under its pid (pids get reused).
 * @param {{pid?: number | null, procStart?: string | null}} process - The recorded pid and start time.
 * @param {Map<number, {started: string}>} table - The process table.
 * @returns {boolean} True when the pid is alive and not a later process that reused it.
 */
export function isRunning(process, table) {
  if (process.pid === undefined || process.pid === null) return false;
  const started = table.get(process.pid)?.started;
  if (started === undefined) return false;
  if (!process.procStart) return true;
  const recorded = normalizeStart(process.procStart);
  // A start time in another locale cannot be compared, so such a process is judged by its pid alone.
  return !C_LOCALE_DATE.test(recorded) || recorded === started;
}

/**
 * Whether a command line is a one-off `claude -p` run: `-p` or `--print` as an option, before any `--`.
 * @param {string | undefined} args - The process's command line.
 * @returns {boolean} True for a print run.
 */
export function isPrintRunArgs(args) {
  if (!args) return false;
  for (const token of args.split(/\s+/)) {
    if (token === "--") return false;
    if (token === "-p" || token === "--print") return true;
  }
  return false;
}

/**
 * Whether the office shows a session: a chat session, not a `claude -p` run or an Agent SDK program.
 * @param {{kind?: string, entrypoint?: string}} entry - The session's registry entry.
 * @param {string | undefined} args - The command line of its process.
 * @returns {boolean} True when the session counts as an employee candidate.
 */
export function isShownEntry(entry, args) {
  return (
    entry.kind === "interactive" &&
    !entry.entrypoint?.startsWith("sdk-") &&
    !isPrintRunArgs(args)
  );
}

/**
 * Whether a command line starts claude for one conversation (`--session-id` or `--resume`); only the options before the first `--` count.
 * @param {string} args - The process's command line.
 * @param {string} sessionId - The conversation.
 * @returns {boolean} True only for that very command.
 */
export function isLaunchOf(args, sessionId) {
  const tokens = args.split(/\s+/);
  const end = tokens.indexOf("--");
  const options = end === -1 ? tokens : tokens.slice(0, end);
  return options.some(
    (token, index) =>
      (token === "--session-id" || token === "--resume") &&
      options[index + 1] === sessionId,
  );
}

/**
 * Reads Claude Code's own session files (`~/.claude/sessions/<pid>.json`); the `.key` files beside them are secrets and never read.
 * @param {string} home - The user's home folder.
 * @returns {Array<{sessionId: string, pid?: number, kind?: string, entrypoint?: string, name?: string, cwd?: string, status?: string, startedAt?: number, procStart?: string, bridgeSessionId?: string, messagingSocketPath?: string}>} The readable entries.
 */
export function readRegistry(home) {
  const dir = join(home, ".claude", "sessions");
  let files;
  try {
    files = readdirSync(dir).filter((file) => file.endsWith(".json"));
  } catch {
    return [];
  }
  const entries = [];
  for (const file of files) {
    try {
      const raw = JSON.parse(readFileSync(join(dir, file), "utf8"));
      if (typeof raw?.sessionId !== "string") continue;
      const text = (value) => (typeof value === "string" ? value : undefined);
      const number = (value) => (typeof value === "number" ? value : undefined);
      entries.push({
        sessionId: raw.sessionId,
        pid: number(raw.pid),
        kind: text(raw.kind),
        entrypoint: text(raw.entrypoint),
        name: text(raw.name),
        cwd: text(raw.cwd),
        status: text(raw.status),
        startedAt: number(raw.startedAt),
        procStart: text(raw.procStart),
        bridgeSessionId: text(raw.bridgeSessionId),
        messagingSocketPath: text(raw.messagingSocketPath),
      });
    } catch {
      // A file mid-write or removed since the listing.
    }
  }
  return entries;
}

/**
 * Reads one session's own file, `~/.claude/sessions/<pid>.json`.
 * @param {string} home - The user's home folder.
 * @param {number} pid - The session's process.
 * @returns {{sessionId?: string, procStart?: string, status?: string, name?: string, kind?: string, entrypoint?: string, bridgeSessionId?: string} | undefined} The fields the waiting code needs, or undefined when there is no readable file.
 */
export function readSessionFile(home, pid) {
  try {
    const raw = JSON.parse(
      readFileSync(join(home, ".claude", "sessions", `${pid}.json`), "utf8"),
    );
    const text = (value) => (typeof value === "string" ? value : undefined);
    return {
      sessionId: text(raw?.sessionId),
      procStart: text(raw?.procStart),
      status: text(raw?.status),
      name: text(raw?.name),
      kind: text(raw?.kind),
      entrypoint: text(raw?.entrypoint),
      bridgeSessionId: text(raw?.bridgeSessionId),
    };
  } catch {
    return undefined;
  }
}

/**
 * The real path of a folder, or the path as given when the folder is gone.
 * @param {string} folder - A folder path.
 * @returns {string} The real path.
 */
export function realFolder(folder) {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

/**
 * Whether a folder is the company folder or lies inside it, compared on whole path parts so `/work/app2` is not inside `/work/app`.
 * @param {string | undefined} folder - The folder to test, when it is known.
 * @param {string} company - The company folder.
 * @returns {boolean} True when it is inside or equal; an unknown folder never is.
 */
export function isInside(folder, company) {
  // Node reads an empty path as the folder this program runs in.
  if (!folder) return false;
  const inner = realFolder(folder);
  const outer = realFolder(company);
  return (
    inner === outer ||
    inner.startsWith(outer.endsWith(sep) ? outer : outer + sep)
  );
}

/**
 * Whether one folder is inside or around the other.
 * @param {string} a - A folder.
 * @param {string} b - Another folder.
 * @returns {boolean} True when either contains the other.
 */
export function isNested(a, b) {
  return isInside(a, b) || isInside(b, a);
}

/**
 * A name as compared for matching: no capitals, no accents.
 * @param {string} name - A session name.
 * @returns {string} The comparable form.
 */
export function comparable(name) {
  return (
    name
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      // These letters have no accent to strip, so they are spelled out.
      .replace(/[đłøæœß]/g, (letter) => UNDECOMPOSED[letter])
      .trim()
  );
}

const UNDECOMPOSED = { đ: "d", ł: "l", ø: "o", æ: "ae", œ: "oe", ß: "ss" };

/**
 * The start time of one process.
 * @param {number} pid - The process.
 * @returns {string | undefined} Its start time, or undefined when it does not exist.
 */
export function startOf(pid) {
  try {
    const text = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    return normalizeStart(text) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the pid and start time a launch script recorded for a leader's window.
 * @param {string} home - The user's home folder.
 * @param {string} sessionId - The conversation the window starts.
 * @returns {{pid: number, started: string} | undefined} The record, or undefined when there is none.
 */
export function readLaunchPid(home, sessionId) {
  const file = join(home, ".claude-office", "launch", `${sessionId}.pid`);
  if (!existsSync(file)) return undefined;
  const match = /^(\d+)\s+(\S.*)$/.exec(readFileSync(file, "utf8").trim());
  return match
    ? { pid: Number(match[1]), started: normalizeStart(match[2]) }
    : undefined;
}

/**
 * The Remote Control page of a session.
 * @param {string | undefined} bridgeSessionId - The id Claude Code reports while Remote Control is connected.
 * @returns {string | undefined} The page URL, or undefined when there is no safe id to link to.
 */
export function remoteLink(bridgeSessionId) {
  const id = bridgeSessionId?.trim();
  if (!id || /[/?#]/.test(id)) return undefined;
  return `https://claude.ai/code/${encodeURIComponent(id)}`;
}

/**
 * Reads the first part of a file.
 * @param {string} path - The file.
 * @returns {string | undefined} The text, or undefined when it cannot be read.
 */
function readHead(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(HEAD_BYTES);
    const got = readSync(fd, buffer, 0, HEAD_BYTES, 0);
    return buffer.toString("utf8", 0, got);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The folder a conversation started in, which is the first one its file names.
 * @param {string} file - The conversation file.
 * @returns {string | undefined} The folder, or undefined when the first part of the file names none.
 */
export function startFolder(file) {
  for (const line of readHead(file)?.split("\n") ?? []) {
    try {
      const { cwd } = JSON.parse(line);
      if (cwd) return cwd;
    } catch {
      // Not a whole record.
    }
  }
  return undefined;
}

/**
 * The saved file of a conversation.
 * @param {string} home - The user's home folder.
 * @param {string} sessionId - The conversation.
 * @returns {string | undefined} The file, or undefined when there is none.
 */
export function conversationFile(home, sessionId) {
  const projects = join(home, ".claude", "projects");
  try {
    return readdirSync(projects)
      .map((folder) => join(projects, folder, `${sessionId}.jsonl`))
      .find((file) => existsSync(file));
  } catch {
    return undefined;
  }
}

/**
 * The conversation that `/clear` ended to start this one, which Claude Code notes near the top of the new file.
 * @param {string} home - The user's home folder.
 * @param {string} sessionId - The conversation.
 * @returns {string | undefined} The earlier conversation, or undefined when this one did not start with `/clear` or its file cannot be read.
 */
export function clearedFrom(home, sessionId) {
  const file = conversationFile(home, sessionId);
  const head = file === undefined ? undefined : readHead(file);
  for (const line of head?.split("\n") ?? []) {
    try {
      const record = JSON.parse(line);
      // A copied record names the conversation it was copied from.
      if (record?.type !== "derived-from" || record.sessionId !== sessionId) {
        continue;
      }
      const from = record.sessions?.[0];
      return from?.via === "clear" && typeof from.id === "string"
        ? from.id
        : undefined;
    } catch {
      // Not a whole record.
    }
  }
  return undefined;
}
