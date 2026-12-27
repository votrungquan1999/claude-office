import { randomUUID } from "node:crypto";
import { KEEP_MS } from "./db.mjs";
import { largeLine } from "./size.mjs";

/**
 * Adds a line of news for the leader: something that happened to a question that it has to know about.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {{question: {seq: number, leader_id: string, company_folder: string, employee_session_id: string}, kind: string, text: string, now: number}} news - The question it is about, what happened, and what the leader reads.
 */
export function addNews(db, { question, kind, text, now }) {
  db.prepare(
    `INSERT INTO news (id, seq, leader_id, company_folder, employee_session_id, kind, text, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    question.seq,
    question.leader_id,
    question.company_folder,
    question.employee_session_id,
    kind,
    text,
    now,
    now + KEEP_MS,
  );
}

/** Leaves out the news that a question is the owner's now once that question is closed: the owner would be asked about something that is over. */
const STILL_TRUE =
  "NOT (kind = 'owners_now' AND EXISTS (SELECT 1 FROM questions WHERE questions.seq = news.seq AND questions.state = 'closed'))";

/** The kind of news that never wakes the leader: a question it takes to be the owner's is over. */
export const QUIET_KIND = "settled";

/**
 * The news that may wake the leader and that it has not read yet, oldest first.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} companyFolder - The leader's company.
 * @returns {Array<{id: string, text: string}>} The news.
 */
export function unseenNews(db, companyFolder) {
  return db
    .prepare(
      `SELECT id, text FROM news WHERE company_folder = ? AND seen = 0 AND kind <> '${QUIET_KIND}' AND ${STILL_TRUE} ORDER BY created_at, rowid`,
    )
    .all(companyFolder);
}

/**
 * Takes the quiet news the leader has not read yet, oldest first; whoever takes it must print it.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} companyFolder - The leader's company.
 * @returns {string[]} The texts.
 */
export function takeQuietNews(db, companyFolder) {
  const news = db
    .prepare(
      "SELECT id, text FROM news WHERE company_folder = ? AND seen = 0 AND kind = ? ORDER BY created_at, rowid",
    )
    .all(companyFolder, QUIET_KIND);
  try {
    // Handled at once: a leader that lost its memory asks for the open questions instead.
    for (const { id } of news) {
      db.prepare("UPDATE news SET seen = 2 WHERE id = ?").run(id);
    }
  } catch {
    // A list that cannot be written must not cost the leader the reply it goes with; the news then comes again.
  }
  return news.map((item) => item.text);
}

/**
 * What a leader is told together with a message that reaches its chat: which questions it takes to be the owner's are over, and that its conversation is large.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @param {{session_id?: unknown}} input - The prompt hook's input.
 * @param {number} callerPid - The session's process.
 * @returns {object | undefined} The hook's answer; none for a session that is no leader, or with nothing to tell.
 */
export function quietNewsAnswer(db, home, input, callerPid) {
  // The process counts too, since a leader that typed /clear has a new conversation in the same process.
  const leader = db
    .prepare(
      "SELECT company_folder FROM leaders WHERE state = 'active' AND (session_id = ? OR pid = ?)",
    )
    .get(String(input.session_id), callerPid);
  if (!leader) return undefined;
  const lines = [
    ...takeQuietNews(db, leader.company_folder),
    ...largeLine(home, String(input.session_id)),
  ];
  if (lines.length === 0) return undefined;
  return {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: lines.join("\n"),
    },
  };
}

/**
 * Who is reading: the leader's process and the conversation it is in; news counts as handled only for the same one.
 * @typedef {{pid: number | null, procStart: string, session: string}} Reader
 */

/**
 * Marks news as shown to the reader.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string[]} ids - The news.
 * @param {Reader} reader - The leader's process and conversation.
 */
export function markNewsSeen(db, ids, reader) {
  for (const id of ids) {
    db.prepare(
      "UPDATE news SET seen = 1, seen_by_pid = ?, seen_by_proc_start = ?, seen_by_session = ? WHERE id = ? AND seen IN (0, 1)",
    ).run(reader.pid, reader.procStart, reader.session, id);
  }
}

/**
 * News that was shown and not finished with: the leader's listening command did not start again in the same process and conversation.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} companyFolder - The leader's company.
 * @returns {Array<{id: string, text: string, seen_by_pid: number | null, seen_by_proc_start: string | null, seen_by_session: string | null}>} The news.
 */
export function shownNews(db, companyFolder) {
  return db
    .prepare(
      `SELECT id, text, seen_by_pid, seen_by_proc_start, seen_by_session FROM news WHERE company_folder = ? AND seen = 1 AND ${STILL_TRUE} ORDER BY created_at, rowid`,
    )
    .all(companyFolder);
}

/**
 * Marks news as handled: its reader came back in the same process and conversation.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string[]} ids - The news.
 */
export function settleNews(db, ids) {
  for (const id of ids) {
    db.prepare("UPDATE news SET seen = 2 WHERE id = ? AND seen = 1").run(id);
  }
}

/**
 * Adds a line of news that belongs to no question, such as the leader having been let go.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {{leader: {id: string, company_folder: string}, kind: string, text: string, now: number}} news - The leader, what happened, and what it reads.
 */
export function addLeaderNews(db, { leader, kind, text, now }) {
  db.prepare(
    `INSERT INTO news (id, leader_id, company_folder, kind, text, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    leader.id,
    leader.company_folder,
    kind,
    text,
    now,
    now + KEEP_MS,
  );
}
