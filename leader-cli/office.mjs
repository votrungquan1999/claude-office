import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The words the office page shows for each state its program publishes. */
const ROOM_NAMES = {
  working: "Working",
  needsPermission: "Needs permission",
  waitingForYou: "Waiting for you",
  review: "Review",
  idle: "Idle",
  wentHome: "Went home",
  asleep: "Asleep",
};

/**
 * What the office program on this Mac knows about its sessions, as it wrote it to its private file.
 * @typedef {{name?: string, state: string, stateSince: number, lastTurnEndedAt?: number, lastMessage?: string}} OfficeEntry
 */

/**
 * Reads the file the office program keeps for the leader; it is replaced whole, so it is never half written.
 * @param {string} home - The user's home folder.
 * @returns {{writtenAt: number, sessions: Record<string, OfficeEntry>} | undefined} The file's content, or undefined when the program has not written it or it cannot be read.
 */
export function readOfficeStatus(home) {
  try {
    const file = JSON.parse(
      readFileSync(join(home, ".claude-office", "office-status.json"), "utf8"),
    );
    if (typeof file?.sessions !== "object" || file.sessions === null) {
      return undefined;
    }
    return { writtenAt: Number(file.writtenAt) || 0, sessions: file.sessions };
  } catch {
    return undefined;
  }
}

/**
 * The name the office page shows for a state.
 * @param {string} state - The state as the office program publishes it.
 * @returns {string} The page's words.
 */
export function roomName(state) {
  return ROOM_NAMES[state] ?? state;
}

/**
 * The time of day a moment is shown as to the leader.
 * @param {number} at - Epoch milliseconds.
 * @returns {string} Hours, minutes and seconds.
 */
export function clock(at) {
  return new Date(at ?? Date.now()).toTimeString().slice(0, 8);
}

/**
 * How long ago a moment was, in plain words.
 * @param {number} at - Epoch milliseconds.
 * @param {number} now - Epoch milliseconds.
 * @returns {string} Such as "40 s", "12 min" or "3 h".
 */
export function ago(at, now) {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 90) return `${seconds} s`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

/** How much of a message's start and end the status shows when it is longer than both together. */
const START_CHARS = 200;
const END_CHARS = 300;

/**
 * The beginning and end of a message, on one line each, with what lies between counted.
 * @param {string} text - The message.
 * @returns {string[]} One or two quoted lines.
 */
export function messageEnds(text) {
  const plain = text.replace(/\s+/g, " ").trim();
  if (plain.length <= START_CHARS + END_CHARS) return [`"${plain}"`];
  const left = plain.length - START_CHARS - END_CHARS;
  return [
    `"${plain.slice(0, START_CHARS)}" ... (${left} characters left out) ...`,
    `"${plain.slice(-END_CHARS)}"`,
  ];
}
