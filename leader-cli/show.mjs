import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { findOneEmployee } from "./members.mjs";
import { ago, clock, readOfficeStatus, roomName } from "./office.mjs";
import { quoteLines } from "./questions.mjs";
import { conversationFile } from "./sessions.mjs";

/** How much of the end of a conversation file is read; the newest messages are all that is looked for. */
const TAIL_BYTES = 2 * 1024 * 1024;

/**
 * The entries in the last part of a conversation file, oldest first.
 * @param {string} file - The conversation file.
 * @returns {object[]} The entries; an empty list when the file cannot be read.
 */
function readTail(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const bytes = Buffer.alloc(size - start);
    readSync(fd, bytes, 0, bytes.length, start);
    const lines = bytes.toString("utf8").split("\n");
    // Unless the read began at the file's start, its first line may be cut.
    return (start === 0 ? lines : lines.slice(1)).flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Whether an entry is words the owner typed at the employee, whether it was read at once or while the employee worked.
 * @param {object} entry - A conversation entry.
 * @returns {boolean} True for typed words; not for a leader's message, a tool result or a scheduled round.
 */
function isTyped(entry) {
  if (entry.isMeta) return false;
  const origin = entry.origin ?? entry.attachment?.origin;
  if (entry.type === "attachment") {
    return (
      entry.attachment?.type === "queued_command" &&
      (origin ? origin.kind === "human" : entry.humanTurn === true)
    );
  }
  if (entry.type !== "user") return false;
  const content = entry.message?.content;
  const hasText =
    typeof content === "string" ||
    (Array.isArray(content) && content.some((block) => block?.type === "text"));
  if (!hasText) return false;
  if (origin) return origin.kind === "human";
  return (
    entry.turnOrigin === "human" ||
    entry.promptSource === "typed" ||
    entry.humanTurn === true
  );
}

/**
 * Whether an entry is something the employee was told by a person or by another session.
 * @param {object} entry - A conversation entry.
 * @returns {boolean} True for typed words or a message from another session.
 */
function isReceived(entry) {
  if (isTyped(entry)) return true;
  const content = entry.message?.content;
  const text = typeof content === "string" ? content : content?.[0]?.text;
  return (
    entry.type === "user" &&
    typeof text === "string" &&
    text.startsWith("<cross-session-message")
  );
}

/**
 * When the owner last typed at an employee.
 * @param {string} home - The user's home folder.
 * @param {string} sessionId - The employee's conversation.
 * @returns {number | undefined} Epoch milliseconds; undefined when the part of the conversation that was read holds none.
 */
export function lastTypedAt(home, sessionId) {
  const file = conversationFile(home, sessionId);
  const at = Date.parse(
    (file ? readTail(file) : []).findLast(isTyped)?.timestamp ?? "",
  );
  return Number.isNaN(at) ? undefined : at;
}

/**
 * The text of an assistant entry.
 * @param {object} entry - A conversation entry.
 * @returns {string} Its text blocks joined; empty when it has none.
 */
function textOf(entry) {
  const content = entry.message?.content;
  if (entry.type !== "assistant" || !Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && block.text)
    .map((block) => block.text)
    .join("\n");
}

/**
 * Shows one employee in full: what the office says about it, its last message whole and when the owner last typed there.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string}, now: number}} ctx - The list, the home folder and the leader.
 * @param {string[]} args - The words after `show`.
 * @returns {{code: number, text: string}} The reply.
 */
export function showEmployee(ctx, args) {
  const query = args.join(" ").trim();
  if (!query) return { code: 1, text: "Usage: show <employee>" };
  const found = findOneEmployee(ctx, query, "I showed");
  if (!("row" in found)) return found;
  const { row } = found;
  const now = ctx.now ?? Date.now();
  const entry = readOfficeStatus(ctx.home)?.sessions[row.session_id];
  const file = conversationFile(ctx.home, row.session_id);
  const entries = file ? readTail(file) : [];
  const lastTyped = entries.findLast(isTyped);
  // Everything it wrote since it was last told something: one turn can end in several messages.
  const received = entries.findLastIndex(isReceived);
  const said = entries
    .slice(received + 1)
    .filter((item) => textOf(item) !== "");
  const lastSaid = said.at(-1);
  const typedAt = Date.parse(lastTyped?.timestamp ?? "");
  const saidAt = Date.parse(lastSaid?.timestamp ?? "");
  const message = lastSaid ? said.map(textOf).join("\n\n") : entry?.lastMessage;
  return {
    code: 0,
    text: [
      `${row.shown} (${row.cwd || "an unknown folder"}), id ${row.session_id.slice(0, 8)}`,
      entry
        ? `Office: ${roomName(entry.state)} since ${clock(entry.stateSince)} (${ago(entry.stateSince, now)} ago)`
        : "Office: the office does not know this session",
      Number.isNaN(typedAt)
        ? "The owner's last typing there: not in the part of the conversation that was read."
        : `The owner last typed there at ${new Date(typedAt).toLocaleString()} (${ago(typedAt, now)} ago).`,
      message
        ? `Its last message${Number.isNaN(saidAt) ? "" : `, written ${ago(saidAt, now)} ago`}${lastSaid ? "" : " (only its end is known)"}, the employee's own text:`
        : "It has no message in the part of the conversation that was read.",
      ...(message ? quoteLines(message) : []),
    ].join("\n"),
  };
}
