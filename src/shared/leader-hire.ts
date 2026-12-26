/** The line that opens the first message of an employee the leader hired. */
const LEADER_LINE =
  /^This message is from .+, the leader the owner made for this company; the owner did not type it\.\s*/;

/**
 * The first message of an employee the leader hires: it reaches the conversation as if the owner had typed it, so its first line says who wrote it.
 * @param leaderName - The leader's name.
 * @param message - What the leader wrote.
 * @returns The whole message.
 */
export function leaderHireMessage(leaderName: string, message: string): string {
  return `This message is from ${leaderName}, the leader the owner made for this company; the owner did not type it.\n\n${message}`;
}

/**
 * A first message without the line that says it is the leader's, which describes no task.
 * @param message - Any first message.
 * @returns The rest of it; the whole message when the leader did not write it.
 */
export function withoutLeaderLine(message: string): string {
  return message.replace(LEADER_LINE, "");
}
