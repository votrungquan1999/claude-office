// Plain JavaScript, because the leader's commands run it without a build step.

/** The line that opens the first message of an employee the leader hired. */
const LEADER_LINE =
  /^This message is from .+, the leader the owner made for this company; the owner did not type it\.\s*/;

/** The line that opens the office's first message to a started leader. */
export const LEADER_START_LINE = "You are the leader of this company.";

/** The line that opens the office's message to a woken leader. */
export const LEADER_WAKE_LINE =
  "You were woken: you are still the leader of this company.";

/**
 * Whether a message is the one the office gives a leader at its start or wake; the conversation holds it as if the owner had typed it.
 * @param {string} message - Any message.
 * @returns {boolean} True when its first line is the office's.
 */
export function isLeaderStartMessage(message) {
  const [first] = message.split("\n", 1);
  return first === LEADER_START_LINE || first === LEADER_WAKE_LINE;
}

/**
 * The first message of an employee the leader hires: it reaches the conversation as if the owner had typed it, so its first line says who wrote it.
 * @param {string} leaderName - The leader's name.
 * @param {string} message - What the leader wrote.
 * @returns {string} The whole message.
 */
export function leaderHireMessage(leaderName, message) {
  return `This message is from ${leaderName}, the leader the owner made for this company; the owner did not type it.\n\n${message}`;
}

/**
 * Whether a first message is one the leader wrote for an employee it hired.
 * @param {string} message - Any message.
 * @returns {boolean} True when it opens with the line that says so.
 */
export function isLeaderHireMessage(message) {
  return LEADER_LINE.test(message);
}

/**
 * A first message without the line that says it is the leader's, which describes no task.
 * @param {string} message - Any first message.
 * @returns {string} The rest of it; the whole message when the leader did not write it.
 */
export function withoutLeaderLine(message) {
  return message.replace(LEADER_LINE, "");
}
