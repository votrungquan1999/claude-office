import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The layout version stored in the list; a newer list is unreadable to this code. */
export const SCHEMA_VERSION = 1;

/** One year in milliseconds: how long questions, news, log lines and copied texts are kept. */
export const KEEP_MS = 365 * 24 * 3_600_000;

/** SQLite's error for a list that another program holds; the last byte of the code names it. */
const SQLITE_BUSY = 5;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS companies (
  folder TEXT PRIMARY KEY,
  right_questions INTEGER NOT NULL DEFAULT 1,
  right_permissions INTEGER NOT NULL DEFAULT 1,
  right_plans INTEGER NOT NULL DEFAULT 1,
  right_forms INTEGER NOT NULL DEFAULT 1,
  right_next INTEGER NOT NULL DEFAULT 1,
  log_asked_at INTEGER,
  log_shown_from INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS leaders (
  id TEXT PRIMARY KEY,
  company_folder TEXT NOT NULL,
  session_id TEXT NOT NULL,
  pid INTEGER,
  proc_start TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active',
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  listener_pid INTEGER,
  listener_proc_start TEXT,
  stop_refusals INTEGER NOT NULL DEFAULT 0,
  stop_problem TEXT,
  last_refusal_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_leader_per_company
  ON leaders (company_folder) WHERE state = 'active';
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_folder TEXT NOT NULL,
  session_id TEXT NOT NULL UNIQUE,
  pid INTEGER,
  proc_start TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '',
  bridge_session_id TEXT,
  state TEXT NOT NULL DEFAULT 'member',
  taken_at INTEGER NOT NULL,
  reported_stop_at INTEGER NOT NULL DEFAULT 0,
  started_by_leader INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  seq INTEGER UNIQUE,
  company_folder TEXT NOT NULL,
  leader_id TEXT,
  employee_session_id TEXT NOT NULL,
  employee_name TEXT NOT NULL DEFAULT '',
  employee_pid INTEGER,
  employee_proc_start TEXT,
  agent_id TEXT,
  kind TEXT NOT NULL,
  tool_name TEXT,
  cwd TEXT,
  payload TEXT,
  call_ids TEXT,
  conversation_end TEXT,
  hook_pid INTEGER,
  hook_proc_start TEXT,
  state TEXT NOT NULL DEFAULT 'open',
  owner_reason TEXT,
  closed_reason TEXT,
  think_until INTEGER,
  owner_only INTEGER NOT NULL DEFAULT 0,
  parts TEXT,
  answer_json TEXT,
  reason TEXT,
  level TEXT NOT NULL DEFAULT '',
  sure INTEGER,
  small INTEGER NOT NULL DEFAULT 0,
  decided_by TEXT,
  rule_text TEXT,
  owner_words TEXT,
  owner_said_where TEXT,
  seen INTEGER NOT NULL DEFAULT 0,
  seen_by_pid INTEGER,
  seen_by_proc_start TEXT,
  seen_by_session TEXT,
  created_at INTEGER NOT NULL,
  left_to_owner_at INTEGER,
  answered_at INTEGER,
  handed_in_at INTEGER,
  confirmed_at INTEGER,
  closed_at INTEGER,
  rev INTEGER NOT NULL DEFAULT 1,
  cloud_rev INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS news (
  id TEXT PRIMARY KEY,
  seq INTEGER,
  leader_id TEXT,
  company_folder TEXT NOT NULL,
  employee_session_id TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  full_text_path TEXT,
  held_until INTEGER,
  dropped_at INTEGER,
  seen INTEGER NOT NULL DEFAULT 0,
  seen_by_pid INTEGER,
  seen_by_proc_start TEXT,
  seen_by_session TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  company_folder TEXT NOT NULL,
  leader_id TEXT,
  kind TEXT NOT NULL,
  detail TEXT
);
`;

/** What was said in the conversations of this Mac, copied word for word; `id` is the number Claude Code gave the line, `folder` where the conversation started. */
const RECORD_SCHEMA = `
CREATE TABLE IF NOT EXISTS record (
  id TEXT PRIMARY KEY,
  saved_at INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  session_id TEXT NOT NULL,
  folder TEXT NOT NULL,
  call_id TEXT,
  said_before TEXT,
  asked TEXT,
  said TEXT NOT NULL
);
`;

/** The runs that look for what caused the owner's corrections, and the items of the improvements page; `content` is an item's text as JSON, `read_to` the last `saved_at` a run read, `given_at` the answer a run was last given. */
const IMPROVE_SCHEMA = `
CREATE TABLE IF NOT EXISTS improve_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  state TEXT NOT NULL,
  read_to INTEGER NOT NULL,
  tokens INTEGER,
  problem TEXT,
  left_alone TEXT
);
CREATE TABLE IF NOT EXISTS improvements (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open',
  note TEXT,
  created_at INTEGER NOT NULL,
  decision TEXT,
  comment TEXT,
  answered_at INTEGER,
  given_at INTEGER,
  published INTEGER NOT NULL DEFAULT 0
);
`;

/**
 * The folder that holds the list, worked out once per program.
 * @param {string} home - The user's home folder.
 * @param {string} [override] - A folder to use instead, for trial runs.
 * @returns {string} The list folder.
 */
export function listFolder(home, override) {
  return override ?? join(home, ".claude-office", "leader");
}

/**
 * The list file inside a list folder.
 * @param {string} folder - The list folder.
 * @returns {string} The path of `leader.db`.
 */
export function listFile(folder) {
  return join(folder, "leader.db");
}

/**
 * Sets how long a locked list is waited for.
 * @param {DatabaseSync} db - An open list.
 * @param {number} busyMs - How long a locked list is waited for.
 */
function configure(db, busyMs) {
  db.exec(`PRAGMA busy_timeout = ${busyMs}`);
}

/**
 * Runs a step again while another program holds the list.
 * SQLite's own waiting does not cover the change to WAL: it fails at once when another program is writing.
 * @template T
 * @param {() => T} step - The step; it must be safe to repeat.
 * @param {number} limitMs - How long to keep trying.
 * @returns {T} What the step returned.
 */
function retryWhileLocked(step, limitMs) {
  const deadline = Date.now() + limitMs;
  for (;;) {
    try {
      return step();
    } catch (error) {
      const busy = (error?.errcode & 0xff) === SQLITE_BUSY;
      if (!busy || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

/**
 * Adds what a list made by an earlier version lacks, so it keeps working without a manual step.
 * @param {DatabaseSync} db - An open list.
 */
function addWhatIsMissing(db) {
  db.exec(RECORD_SCHEMA);
  db.exec(IMPROVE_SCHEMA);
  const columns = db.prepare("PRAGMA table_info(employees)").all();
  const added = (name) => {
    if (columns.some((column) => column.name === name)) return false;
    try {
      db.exec(
        `ALTER TABLE employees ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`,
      );
      return true;
    } catch {
      // Another program added it a moment ago; its own update below has run or is running.
      return false;
    }
  };
  added("started_by_leader");
  if (added("reported_stop_at")) {
    // Turns that ended before this moment are no news.
    db.prepare("UPDATE employees SET reported_stop_at = ?").run(Date.now());
  }
}

/**
 * Creates the list when it is missing and opens it; only the start command calls this.
 * @param {string} folder - The list folder.
 * @returns {DatabaseSync} The open list.
 */
export function createList(folder) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const file = listFile(folder);
  const db = new DatabaseSync(file);
  // The file is private before anything is written to it; SQLite gives its -wal and -shm files the same mode.
  chmodSync(file, 0o600);
  configure(db, 5000);
  // WAL is stored in the file, so only the creator sets it.
  retryWhileLocked(() => db.exec("PRAGMA journal_mode = WAL"), 5000);
  const version = db.prepare("PRAGMA user_version").get().user_version;
  if (version > SCHEMA_VERSION) {
    db.close();
    throw new Error("the list was made by a newer version");
  }
  db.exec(SCHEMA);
  addWhatIsMissing(db);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  return db;
}

/**
 * Opens the list if it exists and is readable; never creates it.
 * @param {string} folder - The list folder.
 * @param {number} [busyMs] - How long a locked list is waited for.
 * @returns {DatabaseSync | undefined} The open list, or undefined when it is missing, half made or unreadable.
 */
export function openList(folder, busyMs = 5000) {
  const file = listFile(folder);
  if (!existsSync(file)) return undefined;
  try {
    const db = new DatabaseSync(file);
    configure(db, busyMs);
    const version = db.prepare("PRAGMA user_version").get().user_version;
    // The version is written last, so a list without one is still being made.
    if (version < 1 || version > SCHEMA_VERSION) {
      db.close();
      return undefined;
    }
    addWhatIsMissing(db);
    return db;
  } catch {
    return undefined;
  }
}

/**
 * Adds a line to the log.
 * @param {DatabaseSync} db - An open list.
 * @param {{at: number, folder: string, leaderId: string, kind: "start" | "wake" | "replace" | "take-over" | "give-back" | "switch" | "stopped listening" | "review list not written" | "leave" | "rules", detail?: object}} line - When, for which company and leader, and what happened.
 */
export function addLog(db, { at, folder, leaderId, kind, detail }) {
  db.prepare(
    "INSERT INTO log (at, company_folder, leader_id, kind, detail) VALUES (?, ?, ?, ?, ?)",
  ).run(
    at,
    folder,
    leaderId,
    kind,
    detail === undefined ? null : JSON.stringify(detail),
  );
}

/**
 * Removes questions, news, log lines and copied texts older than a year; employees, companies and leaders never expire.
 * @param {DatabaseSync} db - An open list.
 * @param {number} now - Epoch milliseconds.
 */
export function removeOld(db, now) {
  db.prepare("DELETE FROM questions WHERE expires_at < ?").run(now);
  db.prepare("DELETE FROM news WHERE expires_at < ?").run(now);
  db.prepare("DELETE FROM log WHERE at < ?").run(now - KEEP_MS);
  db.prepare("DELETE FROM record WHERE at < ?").run(now - KEEP_MS);
}
