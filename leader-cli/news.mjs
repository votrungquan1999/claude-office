import { randomUUID } from "node:crypto";
import { KEEP_MS } from "./db.mjs";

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
 * Marks news as read by the listening command.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string[]} ids - The news.
 * @param {{pid: number, procStart: string}} reader - The listening command's process.
 */
export function markNewsSeen(db, ids, reader) {
  for (const id of ids) {
    db.prepare(
      "UPDATE news SET seen = 1, seen_by_pid = ?, seen_by_proc_start = ? WHERE id = ? AND seen = 0",
    ).run(reader.pid, reader.procStart, id);
  }
}
