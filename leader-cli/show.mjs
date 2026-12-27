import {
  isLeaderHireMessage,
  isLeaderStartMessage,
} from "../src/shared/leader-hire.mjs";
import { readTail } from "./conversation-tail.mjs";
import { findOneEmployee, nameLine } from "./members.mjs";
import {
  ago,
  clock,
  officeEntry,
  readOfficeStatus,
  roomName,
} from "./office.mjs";
import { quoteLines } from "./questions.mjs";
import { conversationFile } from "./sessions.mjs";
import { sizeText } from "./size.mjs";

/** How much of the end of a conversation file is read; the newest messages are all that is looked for. */
const TAIL_BYTES = 2 * 1024 * 1024;

/**
 * The text a message entry starts with.
 * @param {object} entry - A conversation entry.
 * @returns {string} The text; empty when it starts with something else.
 */
function openingText(entry) {
  const content = entry.message?.content;
  const text = typeof content === "string" ? content : content?.[0]?.text;
  return typeof text === "string" ? text : "";
}

/**
 * Whether an entry is words the owner typed at the employee, whether it was read at once or while the employee worked.
 * @param {object} entry - A conversation entry.
 * @returns {boolean} True for typed words; not for a leader's message or first message, the office's message to a leader at its start or wake, a tool result, a scheduled round or Claude Code's summary of the conversation.
 */
export function isTyped(entry) {
  // A summary can carry the mark of a typed message.
  if (entry.isMeta || entry.isCompactSummary) return false;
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
  // Claude Code stores a window's first message as typed, also the one a leader or the office wrote.
  const opening = openingText(entry);
  if (isLeaderHireMessage(opening) || isLeaderStartMessage(opening)) {
    return false;
  }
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
  const text = openingText(entry);
  return (
    entry.type === "user" &&
    (text.startsWith("<cross-session-message") || isLeaderHireMessage(text))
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
    (file ? readTail(file, TAIL_BYTES) : []).findLast(isTyped)?.timestamp ?? "",
  );
  return Number.isNaN(at) ? undefined : at;
}

/**
 * The text of an assistant entry.
 * @param {object} entry - A conversation entry.
 * @returns {string} Its text blocks joined; empty when it has none.
 */
export function textOf(entry) {
  const content = entry.message?.content;
  if (entry.type !== "assistant" || !Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && block.text)
    .map((block) => block.text)
    .join("\n");
}

/**
 * Shows one employee in full: what the office says about it, its last message whole and when the owner last typed there.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string}, page?: Record<string, object>, now: number}} ctx - The list, the home folder, the leader and how the page shows the employees.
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
  const entry = officeEntry(
    readOfficeStatus(ctx.home)?.sessions[row.session_id],
    ctx.page?.[row.session_id],
  );
  const file = conversationFile(ctx.home, row.session_id);
  const entries = file ? readTail(file, TAIL_BYTES) : [];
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
      `${nameLine(row)} (${row.cwd || "an unknown folder"}), id ${row.session_id.slice(0, 8)}`,
      entry
        ? `Office: ${roomName(entry.state)} since ${clock(entry.stateSince)} (${ago(entry.stateSince, now)} ago)`
        : "Office: the office does not know this session",
      `Size of its conversation: ${sizeText(ctx.home, row.session_id)}`,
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
