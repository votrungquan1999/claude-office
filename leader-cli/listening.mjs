import { addLog } from "./db.mjs";
import { followSessions, identifyLeader } from "./members.mjs";
import { addLeaderNews } from "./news.mjs";
import { envMs, passToOwner, sweepQuestions } from "./questions.mjs";
import { isRunning, processInfo, readProcessTable } from "./sessions.mjs";

/** How long a listening command that is just starting may take before the leader counts as deaf. */
const LISTENER_START_MS = 3000;

/** How many end-of-turn refusals in a row a leader gets before it may stop. */
export const MAX_REFUSALS = 3;

/** A refusal this old no longer counts towards the three. */
const REFUSAL_FORGOTTEN_MS = 30 * 60 * 1000;

/**
 * Whether the leader's listening command is running.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} leaderId - The leader.
 * @returns {boolean} True when its process, with its start time, is alive.
 */
function listens(db, leaderId) {
  const row = db
    .prepare(
      "SELECT listener_pid, listener_proc_start FROM leaders WHERE id = ?",
    )
    .get(leaderId);
  if (row.listener_pid === null) return false;
  return isRunning(
    { pid: row.listener_pid, procStart: row.listener_proc_start },
    processInfo([row.listener_pid]),
  );
}

/**
 * The answer to the end of a leader's turn: a refusal while nobody listens, and after three refusals in a row the leader may stop and its open questions are the owner's.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @param {{session_id?: string, background_tasks?: unknown}} input - The end-of-turn hook input.
 * @param {{callerPid: number, leadCommand: string}} caller - The session's process and the command the leader runs.
 * @returns {Promise<object | undefined>} What Claude Code is sent as JSON, or undefined to let the turn end.
 */
export async function endOfTurn(db, home, input, caller) {
  // The process and its start time say who the leader is, so a new conversation after `/clear` is still guarded.
  const env = { CLAUDE_PID: String(caller.callerPid) };
  let leader = identifyLeader(db, env);
  // A leader that has run no command since it was started or woken may still stand in the list without its process.
  if (
    !leader &&
    db
      .prepare(
        "SELECT 1 FROM leaders WHERE session_id = ? AND state = 'active'",
      )
      .get(input.session_id ?? "")
  ) {
    followSessions(db, home, readProcessTable());
    leader = identifyLeader(db, env);
  }
  if (leader?.state !== "active") return undefined;
  sweepQuestions(db, home, Date.now());
  // Tests shorten the wait through the environment.
  const until =
    Date.now() + envMs(process.env.OFFICE_STOP_WAIT_MS, LISTENER_START_MS);
  while (!listens(db, leader.id) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const deaf = !listens(db, leader.id);
  if (!deaf) {
    // Only a leader with a count to clear writes, so a healthy turn never locks the list.
    if (leader.stop_refusals !== 0 || leader.stop_problem !== null) {
      db.prepare(
        "UPDATE leaders SET stop_refusals = 0, stop_problem = NULL WHERE id = ?",
      ).run(leader.id);
    }
    return undefined;
  }
  const problem = "nobody is listening";
  const now = Date.now();
  const before =
    leader.last_refusal_at !== null &&
    now - leader.last_refusal_at < REFUSAL_FORGOTTEN_MS
      ? leader.stop_refusals
      : 0;
  const refusals = before + 1;
  if (refusals < MAX_REFUSALS) {
    db.prepare(
      "UPDATE leaders SET stop_refusals = ?, stop_problem = ?, last_refusal_at = ? WHERE id = ?",
    ).run(refusals, problem, now, leader.id);
    return {
      decision: "block",
      reason: `Your turn goes on: ${problem}. \`${caller.leadCommand} wait\` does not run in the background of this chat, and news reaches you only through it.`,
    };
  }
  // The turn ends now, so the next end of turn is a new one with three tries of its own.
  db.prepare(
    "UPDATE leaders SET stop_refusals = 0, stop_problem = ?, last_refusal_at = ? WHERE id = ?",
  ).run(problem, now, leader.id);
  const open = db
    .prepare(
      "SELECT * FROM questions WHERE leader_id = ? AND state = 'open' ORDER BY seq",
    )
    .all(leader.id);
  for (const row of open) passToOwner(db, home, row, "leader_stopped", now);
  const text = `The leader stopped trying to listen (${problem}). ${open.length === 0 ? "No question was open." : `${open.length} undecided question(s) are now the owner's, without a guess.`} The owner's next message here makes the leader listen again.`;
  addLeaderNews(db, { leader, kind: "stopped_listening", text, now });
  addLog(db, {
    at: now,
    folder: leader.company_folder,
    leaderId: leader.id,
    kind: "stopped listening",
    detail: { problem, questions: open.map((row) => row.seq) },
  });
  return { systemMessage: text };
}
