import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { employeesOf, findOneEmployee } from "./members.mjs";
import { addLeaderNews } from "./news.mjs";
import { isRunning } from "./sessions.mjs";
import { sizeText } from "./size.mjs";

/** The end of the reply when a conversation cannot be compacted from here. */
const ADDON_MISSING =
  "the office's add-on that runs /compact, because the conversation was open before the add-on was installed. A conversation loads the add-on when the owner types /reload-plugins there, or when it is closed and woken; npm run setup in the office's folder installs it on a Mac.";

/**
 * A file that a conversation's add-on and this command share, in the folder office-addon/hooks/register.js names too.
 * @param {string} home - The user's home folder.
 * @param {string} sessionId - The conversation.
 * @param {"loaded" | "compact" | "result"} what - The add-on's mark, the leader's request or how it ended.
 * @returns {string} The file's path.
 */
function addonFile(home, sessionId, what) {
  return join(home, ".claude-office", "addon", `${sessionId}.${what}`);
}

/**
 * Asks a conversation to compact itself: its add-on runs /compact as soon as the conversation is free.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string, session_id: string}, table: Map<number, {started: string}>}} ctx - The list, the home folder, the leader and the process table.
 * @param {string[]} args - The words after `compact`: the employee, or "me" for the leader itself, then what the summary must keep.
 * @returns {{code: number, text: string}} The reply.
 */
export function compactConversation(ctx, args) {
  const { home, leader, table } = ctx;
  const [name, ...keep] = args;
  if (name === "me") {
    if (!existsSync(addonFile(home, leader.session_id, "loaded"))) {
      return { code: 1, text: `Not asked: you do not have ${ADDON_MISSING}` };
    }
    leaveRequest(home, leader.session_id, keep);
    return {
      code: 0,
      text: `Asked for /compact in your conversation (${sizeText(home, leader.session_id)}): it starts when your turn ends. lead wait tells how it ended.`,
    };
  }
  const found = findOneEmployee(ctx, name, "I compacted");
  if (!("row" in found)) return found;
  const { row } = found;
  if (!isRunning({ pid: row.pid, procStart: row.proc_start }, table)) {
    return {
      code: 1,
      text: `${row.shown} is not running, so its conversation cannot be compacted now.`,
    };
  }
  if (!existsSync(addonFile(home, row.session_id, "loaded"))) {
    return {
      code: 1,
      text: `Not asked: ${row.shown} does not have ${ADDON_MISSING}`,
    };
  }
  leaveRequest(home, row.session_id, keep);
  return {
    code: 0,
    text: `Asked ${row.shown} to compact its conversation (${sizeText(home, row.session_id)}): at once when it is free, after its current turn when it is busy. lead wait tells how it ended.`,
  };
}

/**
 * Leaves the request that a conversation's add-on picks up.
 * @param {string} home - The user's home folder.
 * @param {string} sessionId - The conversation.
 * @param {string[]} keep - What the summary must keep.
 */
function leaveRequest(home, sessionId, keep) {
  const file = addonFile(home, sessionId, "compact");
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(file, keep.join(" ").trim(), { mode: 0o600 });
}

/**
 * Turns what the add-ons of the leader and its employees left into news: how a compaction ended, or that the conversation closed before it began.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @param {{id: string, company_folder: string, session_id: string, pid: number | null, proc_start: string}} leader - The leader.
 * @param {Map<number, {started: string}>} [table] - The process table, when it was just read; without it nobody is taken to have closed.
 */
export function tellCompactions(db, home, leader, table) {
  const members = db
    .prepare(
      "SELECT session_id, pid, proc_start FROM employees WHERE company_folder = ? AND state = 'member'",
    )
    .all(leader.company_folder);
  for (const member of [...members, leader]) {
    const result = addonFile(home, member.session_id, "result");
    const request = addonFile(home, member.session_id, "compact");
    const ended = existsSync(result);
    const closed =
      !ended &&
      table !== undefined &&
      existsSync(request) &&
      !isRunning({ pid: member.pid, procStart: member.proc_start }, table);
    if (!ended && !closed) continue;
    const name = employeesOf(db, home, leader.company_folder).find(
      (row) => row.session_id === member.session_id,
    )?.shown;
    addLeaderNews(db, {
      leader,
      kind: "compacted",
      text: ended
        ? resultText(
            name,
            readResult(result),
            sizeText(home, member.session_id),
          )
        : `${name} closed before its conversation was compacted.`,
      now: Date.now(),
    });
    rmSync(ended ? result : request, { force: true });
  }
}

/**
 * Reads how a compaction ended.
 * @param {string} file - The file the add-on wrote.
 * @returns {{before?: number, said?: string, error?: string}} What it says; an error when it cannot be read.
 */
function readResult(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { error: "its result could not be read" };
  }
}

/**
 * How a compaction ended, for the leader.
 * @param {string | undefined} name - The employee; none for the leader itself.
 * @param {{before?: number, said?: string, error?: string}} result - What the add-on wrote.
 * @param {string} size - The size the conversation has now, in words.
 * @returns {string} The news.
 */
function resultText(name, result, size) {
  if (result.error) {
    return name
      ? `${name} was not compacted: ${result.error}. Size of its conversation: ${size}.`
      : `Your conversation was not compacted: ${result.error}. Its size now: ${size}.`;
  }
  const before = result.before
    ? `; it had ${Math.round(result.before / 1000)}k tokens before`
    : "";
  const said = result.said ? ` Claude Code said: "${result.said}".` : "";
  return name
    ? `/compact ended at ${name}${before}. Size of its conversation: ${size}.${said}`
    : `/compact ended in your conversation${before}. Its size now: ${size}.${said}`;
}
