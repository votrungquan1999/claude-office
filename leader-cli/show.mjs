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
  const lastSaid = entries.findLast((item) => textOf(item) !== "");
  const typedAt = Date.parse(lastTyped?.timestamp ?? "");
  const saidAt = Date.parse(lastSaid?.timestamp ?? "");
  const message = lastSaid ? textOf(lastSaid) : entry?.lastMessage;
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
