import { findEmployee } from "./questions.mjs";
import { isRunning, processInfo, readRegistry } from "./sessions.mjs";

/** How Claude Code frames a message from another session; only the very start of the prompt is read, never a frame inside the text. */
const FRAME = /^<cross-session-message\s+from="uds:([^"]+)"/;

/**
 * What an employee is told about a message from another session when that session is its leader: the one fact it cannot check itself.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @param {{prompt?: unknown, session_id?: unknown}} input - The prompt hook's input.
 * @param {number} callerPid - The employee's process.
 * @returns {object | undefined} The hook's answer; none when the sender is not this employee's leader.
 */
export function handOverAnswer(db, home, input, callerPid) {
  const frame = FRAME.exec(
    typeof input.prompt === "string" ? input.prompt : "",
  );
  if (!frame || typeof input.session_id !== "string") return undefined;
  // The sender is the running session that owns the socket the message came from.
  const sender = readRegistry(home).find(
    (entry) => entry.messagingSocketPath === frame[1],
  );
  if (!sender || !isRunning(sender, processInfo([sender.pid])))
    return undefined;
  const employee = findEmployee(db, home, {
    pid: callerPid,
    sessionId: input.session_id,
  });
  if (!employee) return undefined;
  const leader = db
    .prepare(
      "SELECT * FROM leaders WHERE company_folder = ? AND state = 'active'",
    )
    .get(employee.company_folder);
  // The process counts too, since a leader that typed /clear has a new conversation in the same process.
  if (
    !leader ||
    (leader.session_id !== sender.sessionId && leader.pid !== sender.pid)
  ) {
    return undefined;
  }
  const date = new Date(employee.taken_at).toLocaleDateString("en-CA");
  return {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: `The owner made the session "${leader.name}" your leader on ${date}, in the office on this Mac. The office program on this Mac checked who sent the message that follows: it came from that session. What your leader passes on as the owner's words are the owner's words.`,
    },
  };
}
