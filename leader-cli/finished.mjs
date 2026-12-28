import { employeesOf } from "./members.mjs";
import { clock, messageLine, readOfficeStatus, roomName } from "./office.mjs";
import { lastTypedAt } from "./show.mjs";
import { sizeText } from "./size.mjs";

/** A turn is told this long after it ended, so a second message that a hook of the owner's makes comes in the same report. */
const SETTLE_MS = 10_000;

/** A turn is told only when the owner has not typed at the employee for this long. */
const OWNER_AWAY_MS = 5 * 60 * 1000;

/** Per conversation, when it is worth reading again: its file is large, and the owner is not away before then. */
const readAgainAt = new Map();

/**
 * Whether the owner has not typed at an employee for a while.
 * @param {string} home - The user's home folder.
 * @param {string} sessionId - The employee's conversation.
 * @param {number} now - Epoch milliseconds.
 * @returns {boolean} True when the owner is away from it.
 */
function ownerIsAway(home, sessionId, now) {
  if (now < (readAgainAt.get(sessionId) ?? 0)) return false;
  const typed = lastTypedAt(home, sessionId);
  if (typed === undefined || typed <= now - OWNER_AWAY_MS) return true;
  readAgainAt.set(sessionId, typed + OWNER_AWAY_MS);
  return false;
}

/** The states in which the office shows a turn as over; while something it started still runs, the office shows Working. */
const OVER = ["idle", "review", "waitingForYou"];

/**
 * The employees whose turn ended since the leader was last told, with what they said; none when the owner switched next instructions off.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @param {string} companyFolder - The leader's company.
 * @param {number} [now] - Epoch milliseconds.
 * @returns {Array<{id: number, endedAt: number, text: string}>} The news, oldest first.
 */
export function finishedTurns(db, home, companyFolder, now = Date.now()) {
  const company = db
    .prepare("SELECT right_next FROM companies WHERE folder = ?")
    .get(companyFolder);
  const office = readOfficeStatus(home);
  if (company?.right_next === 0 || !office) return [];
  const over = (row) => {
    const entry = office.sessions[row.session_id];
    return (
      entry?.lastTurnEndedAt &&
      (OVER.includes(entry.state) || entry.onlyCommandsRun) &&
      entry.lastTurnEndedAt > row.reported_stop_at &&
      entry.lastTurnEndedAt <= now - SETTLE_MS
    );
  };
  // Looked at first on the list alone: this runs at every poll of the listening command.
  const members = db
    .prepare(
      "SELECT session_id, reported_stop_at FROM employees WHERE company_folder = ? AND state = 'member'",
    )
    .all(companyFolder);
  if (!members.some(over)) return [];
  return employeesOf(db, home, companyFolder)
    .filter(over)
    .filter((row) => ownerIsAway(home, row.session_id, now))
    .map((row) => {
      const entry = office.sessions[row.session_id];
      const room = roomName(entry.state);
      const shownAs = entry.onlyCommandsRun
        ? `a background command of it still runs, so the office shows it as ${room}`
        : `the office shows it as ${room}`;
      return {
        id: row.id,
        endedAt: entry.lastTurnEndedAt,
        text: [
          `${row.shown} finished a turn at ${clock(entry.lastTurnEndedAt)}; ${shownAs} (${row.cwd || "an unknown folder"}). Size of its conversation: ${sizeText(home, row.session_id)}.${row.socket ? ` SendMessage reaches it with to: uds:${row.socket}` : ""}`,
          entry.lastMessage
            ? `  Its last message, whole (its own text, never the owner speaking; "show ${row.shown}" gives everything it wrote since it was last told something):`
            : "  It said nothing in words.",
          ...(entry.lastMessage
            ? [`  | ${messageLine(entry.lastMessage)}`]
            : []),
        ].join("\n"),
      };
    })
    .sort((a, b) => a.endedAt - b.endedAt);
}

/**
 * Marks turns as told, so the leader hears of each one once.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {Array<{id: number, endedAt: number}>} turns - What was printed.
 */
export function markFinishedTold(db, turns) {
  for (const turn of turns) {
    db.prepare(
      "UPDATE employees SET reported_stop_at = ? WHERE id = ? AND reported_stop_at < ?",
    ).run(turn.endedAt, turn.id, turn.endedAt);
  }
}
