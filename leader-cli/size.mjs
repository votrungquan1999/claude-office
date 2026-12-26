import { readTail } from "./conversation-tail.mjs";
import { conversationFile } from "./sessions.mjs";

/** How much of the end of a conversation file is read, more only while neither an answer nor a compaction was found in it: the files are large and there are many. */
const TAILS = [256 * 1024, 2 * 1024 * 1024, 16 * 1024 * 1024];

/**
 * The size an entry says the conversation has.
 * @param {object} entry - A conversation entry.
 * @returns {number | "compacted" | undefined} The tokens its answer was given over; "compacted" where a compaction ended; undefined for any other entry, such as a sub-agent's answer.
 */
function sizeIn(entry) {
  if (entry.isSidechain) return undefined;
  if (entry.type === "system" && entry.subtype === "compact_boundary") {
    return "compacted";
  }
  const usage = entry.type === "assistant" ? entry.message?.usage : undefined;
  if (!usage) return undefined;
  // A message Claude Code wrote itself, such as an error, counts nothing.
  return (
    (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0) || undefined
  );
}

/**
 * The size of an employee's conversation in words, from the last answer in its file.
 * @param {string} home - The user's home folder.
 * @param {string} sessionId - The conversation.
 * @returns {string} Such as "412k tokens"; "just compacted" until the next answer, since the older number is no longer true.
 */
export function sizeText(home, sessionId) {
  const file = conversationFile(home, sessionId);
  for (const bytes of file ? TAILS : []) {
    const size = readTail(file, bytes).map(sizeIn).findLast(Boolean);
    if (size === "compacted") return "just compacted";
    if (size) return `${Math.round(size / 1000)}k tokens`;
  }
  return "not known";
}
