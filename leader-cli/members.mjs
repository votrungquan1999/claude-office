import { addLog } from "./db.mjs";
import {
  clearedFrom,
  comparable,
  isInside,
  isLaunchOf,
  isNested,
  isRunning,
  isShownEntry,
  normalizeStart,
  readLaunchPid,
  readRegistry,
  remoteLink,
  startOf,
} from "./sessions.mjs";

/** A leader whose process is not seen yet counts as running for this long after its window opened. */
export const STARTING_MS = 60_000;

/**
 * Finds the process of a leader whose process is not stored yet and stores it: first Claude Code's session files, then the launch record, then the process table.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @param {{id: string, session_id: string}} leader - The leader's row.
 * @param {Map<number, {started: string, args: string}>} table - The process table.
 * @returns {{pid: number, procStart: string} | undefined} The process found, if it runs.
 */
function findLeaderProcess(db, home, leader, table) {
  const candidates = [];
  for (const entry of readRegistry(home)) {
    if (entry.sessionId === leader.session_id && entry.pid !== undefined) {
      candidates.push({ pid: entry.pid, procStart: entry.procStart ?? "" });
    }
  }
  const launch = readLaunchPid(home, leader.session_id);
  if (launch) candidates.push({ pid: launch.pid, procStart: launch.started });
  for (const [pid, info] of table) {
    if (isLaunchOf(info.args, leader.session_id)) {
      candidates.push({ pid, procStart: info.started });
    }
  }
  const found = candidates.find((candidate) => isRunning(candidate, table));
  if (!found) return undefined;
  // The list finds a caller by this exact text, and Claude Code pads a one-digit day with a second space.
  const procStart = normalizeStart(
    found.procStart || table.get(found.pid)?.started || "",
  );
  db.prepare(
    "UPDATE leaders SET pid = ?, proc_start = ? WHERE id = ? AND pid IS NULL",
  ).run(found.pid, procStart, leader.id);
  return { pid: found.pid, procStart };
}

/**
 * Whether the active leader of a company is running, just starting, or gone.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @param {{id: string, session_id: string, pid: number | null, proc_start: string, started_at: number}} leader - The leader's row.
 * @param {Map<number, {started: string, args: string}>} table - The process table.
 * @param {number} now - Epoch milliseconds.
 * @returns {"running" | "starting" | "gone"} The state.
 */
export function leaderState(db, home, leader, table, now) {
  if (leader.pid !== null) {
    return isRunning({ pid: leader.pid, procStart: leader.proc_start }, table)
      ? "running"
      : "gone";
  }
  if (findLeaderProcess(db, home, leader, table)) return "running";
  return now - leader.started_at < STARTING_MS ? "starting" : "gone";
}

/**
 * The link to a leader's chat, when its session file has one.
 * @param {string} home - The user's home folder.
 * @param {{session_id: string}} leader - The leader's row.
 * @returns {string | undefined} The link.
 */
export function leaderLink(home, leader) {
  const entry = readRegistry(home).find(
    (e) => e.sessionId === leader.session_id,
  );
  return remoteLink(entry?.bridgeSessionId);
}

/**
 * The running leader of another company whose folder lies inside or around a folder.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @param {string} folder - The company folder.
 * @param {Map<number, {started: string, args: string}>} table - The process table.
 * @param {number} now - Epoch milliseconds.
 * @returns {{name: string, company_folder: string} | undefined} That leader.
 */
export function nestedRunningLeader(db, home, folder, table, now) {
  const others = db
    .prepare(
      "SELECT * FROM leaders WHERE state = 'active' AND company_folder <> ?",
    )
    .all(folder);
  return others.find(
    (other) =>
      isNested(folder, other.company_folder) &&
      leaderState(db, home, other, table, now) !== "gone",
  );
}

/**
 * Finds which leader is calling, by its process first and by its conversation second.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {NodeJS.ProcessEnv} env - The caller's environment.
 * @returns {{id: string, company_folder: string, session_id: string, name: string, state: string} | undefined} The leader's row.
 */
export function identifyLeader(db, env) {
  const pid = Number(env.CLAUDE_PID);
  const started = Number.isInteger(pid) && pid > 0 ? startOf(pid) : undefined;
  if (started !== undefined) {
    const byProcess = db
      .prepare("SELECT * FROM leaders WHERE pid = ? AND proc_start = ?")
      .get(pid, normalizeStart(started));
    if (byProcess) return byProcess;
  }
  const sessionId = env.CLAUDE_CODE_SESSION_ID;
  if (!sessionId) return undefined;
  return db
    .prepare("SELECT * FROM leaders WHERE session_id = ?")
    .get(sessionId);
}

/**
 * Every running session the office would show, with its command line.
 * @param {string} home - The user's home folder.
 * @param {Map<number, {started: string, args: string}>} table - The process table.
 * @returns {Array<ReturnType<typeof readRegistry>[number] & {args: string}>} The running, shown sessions.
 */
export function runningSessions(home, table) {
  const found = [];
  for (const entry of readRegistry(home)) {
    if (!isRunning(entry, table)) continue;
    const args = table.get(entry.pid)?.args ?? "";
    if (isShownEntry(entry, args)) found.push({ ...entry, args });
  }
  return found;
}

/**
 * What a session is called when talking about it.
 * @param {{name?: string, sessionId: string}} entry - A session.
 * @returns {string} Its name, or its id when it has none.
 */
function labelOf(entry) {
  return entry.name || entry.sessionId;
}

/**
 * The folder of a session or employee as shown to the leader.
 * @param {{cwd?: string}} entry - A session, or an employee's row, which stores an unknown folder as an empty text.
 * @returns {string} The folder, or words that say it is not known.
 */
export function folderOf(entry) {
  return entry.cwd || "an unknown folder";
}

/** The shortest start of a session id that a name can be told from. */
const MIN_ID_START = 4;

/**
 * Whether a query is the beginning of a session id.
 * @param {string} sessionId - A session's id.
 * @param {string} query - What the leader wrote.
 * @returns {boolean} True when the query looks like the start of an id and this id begins with it.
 */
function startsId(sessionId, query) {
  return (
    query.length >= MIN_ID_START &&
    /^[0-9a-f-]+$/i.test(query) &&
    sessionId.toLowerCase().startsWith(query.toLowerCase())
  );
}

/**
 * A session's short id and link, as a list of matches shows them.
 * @param {string} sessionId - The session's id.
 * @param {string | undefined | null} bridgeSessionId - Its link id.
 * @returns {string} "id <start>" and, when there is one, the link.
 */
function idAndLink(sessionId, bridgeSessionId) {
  const link = remoteLink(bridgeSessionId ?? undefined);
  return `id ${sessionId.slice(0, 8)}${link ? `, ${link}` : ""}`;
}

/**
 * Takes one running session over as an employee of the leader's company.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {id: string, company_folder: string}, table: Map<number, {started: string, args: string}>, now: number}} ctx - The list, the leader and the process table.
 * @param {string} query - A name, a link, a session id or the start of one.
 * @returns {{code: number, text: string}} The reply.
 */
export function takeOver(ctx, query) {
  const { db, home, leader, table } = ctx;
  const leaderIds = new Set(
    db
      .prepare("SELECT session_id FROM leaders")
      .all()
      .map((row) => row.session_id),
  );
  const sessions = runningSessions(home, table).filter(
    (entry) => !leaderIds.has(entry.sessionId),
  );
  const wanted = query.replace(/^https:\/\/claude\.ai\/code\//, "");
  const wantedName = comparable(query);
  // From the closest fit to the loosest; the first that fits anybody counts, wherever that session works, so a loose fit never stands in for the one that was named.
  const ways = [
    (entry) => entry.sessionId === query || entry.bridgeSessionId === wanted,
    (entry) => startsId(entry.sessionId, query),
    (entry) => comparable(labelOf(entry)) === wantedName,
    (entry) => comparable(labelOf(entry)).includes(wantedName),
  ];
  const fitting =
    ways.map((way) => sessions.filter(way)).find((found) => found.length > 0) ??
    [];
  // A session outside the company never blocks an equal fit inside; one whose folder is unknown might be inside, so it still counts.
  const inside = fitting.filter(
    (entry) => !entry.cwd || isInside(entry.cwd, leader.company_folder),
  );
  const matches = inside.length > 0 ? inside : fitting;
  if (matches.length === 0) {
    const inCompany = sessions.filter((entry) =>
      isInside(entry.cwd, leader.company_folder),
    );
    return {
      code: 1,
      text: `No running session matches "${query}". Sessions I can see in ${leader.company_folder}: ${inCompany.map(labelOf).join(", ") || "none"}.`,
    };
  }
  if (matches.length > 1) {
    return {
      code: 1,
      text: `"${query}" fits several sessions, so I took none (take one by the id shown):\n${matches
        .map(
          (entry) =>
            `- ${labelOf(entry)} (${folderOf(entry)}, started ${new Date(entry.startedAt ?? 0).toISOString()}, ${idAndLink(entry.sessionId, entry.bridgeSessionId)})`,
        )
        .join("\n")}`,
    };
  }
  const [entry] = matches;
  const name = labelOf(entry);
  const row = db
    .prepare("SELECT * FROM employees WHERE session_id = ?")
    .get(entry.sessionId);
  if (row?.state === "member" && row.company_folder !== leader.company_folder) {
    return {
      code: 1,
      text: `${name} is an employee of ${row.company_folder}: it is not moved.`,
    };
  }
  if (!isInside(entry.cwd, leader.company_folder)) {
    return {
      code: 1,
      text: `${name} works in ${folderOf(entry)}, which is not inside ${leader.company_folder}.`,
    };
  }
  if (row?.state === "member") {
    return {
      code: 0,
      text: `${name} is already an employee of ${leader.company_folder}.`,
    };
  }
  addEmployee(ctx, entry);
  const link = remoteLink(entry.bridgeSessionId);
  const waiting =
    entry.status === "waiting"
      ? " It is waiting at a prompt: that prompt stays the owner's."
      : "";
  return {
    code: 0,
    text: `Took over ${name}${link ? ` (${link})` : ""}.${waiting}`,
  };
}

/**
 * Writes one running session into the list as an employee of the leader's company.
 * @param {{db: import("node:sqlite").DatabaseSync, leader: {id: string, company_folder: string}, table: Map<number, {started: string}>, now: number}} ctx - The list, the leader and the process table.
 * @param {ReturnType<typeof readRegistry>[number]} entry - The session.
 */
function addEmployee(ctx, entry) {
  const { db, leader, table } = ctx;
  const procStart = normalizeStart(
    entry.procStart ?? table.get(entry.pid)?.started ?? "",
  );
  db.prepare(
    `INSERT INTO employees (company_folder, session_id, pid, proc_start, name, cwd, bridge_session_id, state, taken_at, reported_stop_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'member', ?, ?)
     ON CONFLICT (session_id) DO UPDATE SET company_folder = excluded.company_folder, pid = excluded.pid,
       proc_start = excluded.proc_start, name = excluded.name, cwd = excluded.cwd,
       bridge_session_id = excluded.bridge_session_id, state = 'member', taken_at = excluded.taken_at,
       reported_stop_at = excluded.reported_stop_at`,
  ).run(
    leader.company_folder,
    entry.sessionId,
    entry.pid ?? null,
    procStart,
    entry.name ?? "",
    entry.cwd ?? "",
    entry.bridgeSessionId ?? null,
    ctx.now,
    // A turn that ended before the hand-over is no news.
    ctx.now,
  );
  addLog(db, {
    at: ctx.now,
    folder: leader.company_folder,
    leaderId: leader.id,
    kind: "take-over",
    detail: { employee: entry.sessionId },
  });
}

/**
 * Takes over every running employee of the leader's company.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {id: string, company_folder: string, session_id: string}, table: Map<number, {started: string, args: string}>, now: number}} ctx - The list, the leader and the process table.
 * @returns {{code: number, text: string}} The reply.
 */
export function takeOverAll(ctx) {
  const { db, home, leader, table } = ctx;
  const leaderIds = new Set(
    db
      .prepare("SELECT session_id FROM leaders")
      .all()
      .map((row) => row.session_id),
  );
  const joined = [];
  const leftOut = [];
  for (const entry of runningSessions(home, table)) {
    if (!isInside(entry.cwd, leader.company_folder)) continue;
    const row = db
      .prepare("SELECT * FROM employees WHERE session_id = ?")
      .get(entry.sessionId);
    if (leaderIds.has(entry.sessionId)) {
      // The leader itself is not mentioned; any other leader is.
      if (entry.sessionId !== leader.session_id)
        leftOut.push(`${labelOf(entry)} (a leader)`);
      continue;
    }
    if (
      row?.state === "member" &&
      row.company_folder !== leader.company_folder
    ) {
      leftOut.push(`${labelOf(entry)} (an employee of ${row.company_folder})`);
      continue;
    }
    if (row?.state === "member") continue;
    addEmployee(ctx, entry);
    joined.push(labelOf(entry));
  }
  return {
    code: 0,
    text: [
      joined.length > 0
        ? `Took over: ${joined.join(", ")}.`
        : "Nobody new joined.",
      "Note: sleeping employees are not included (only sessions that run now can be taken over), and a prompt that is already open at one stays the owner's.",
      ...(leftOut.length > 0 ? [`Left out: ${leftOut.join(", ")}.`] : []),
    ].join("\n"),
  };
}

/**
 * Hands a session the office just opened to the leader of its company, when that leader runs or is starting; one that is an employee already stays as it is.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, table: Map<number, {started: string, args: string}>, now: number}} ctx - The list, the home folder, the process table and the time.
 * @param {{sessionId: string, cwd: string, name?: string, startedByLeader?: boolean}} opened - The session, the folder it starts in, its name when it has one, and whether the leader hired it; its process follows once Claude Code registers it.
 */
export function joinLeader(ctx, opened) {
  const { db, home, table, now } = ctx;
  const known = db
    .prepare(
      "SELECT 1 FROM employees WHERE session_id = ? AND state = 'member'",
    )
    .get(opened.sessionId);
  if (known) return;
  const leader = db
    .prepare("SELECT * FROM leaders WHERE state = 'active'")
    .all()
    .find(
      (row) =>
        isInside(opened.cwd, row.company_folder) &&
        leaderState(db, home, row, table, now) !== "gone",
    );
  if (!leader) return;
  addEmployee({ ...ctx, leader }, opened);
  if (opened.startedByLeader) {
    db.prepare(
      "UPDATE employees SET started_by_leader = 1 WHERE session_id = ?",
    ).run(opened.sessionId);
  }
}

/**
 * What the list says each conversation is to its company's leader.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @returns {Map<string, {role: "leader" | "started" | "handled", thinking: boolean}>} By conversation; thinking while the leader holds a question of it that it has neither answered nor left.
 */
export function leaderFacts(db) {
  const facts = new Map();
  for (const row of db
    .prepare(
      `SELECT session_id, started_by_leader,
         EXISTS (SELECT 1 FROM questions WHERE employee_session_id = employees.session_id AND questions.state = 'open') AS thinking
       FROM employees WHERE state = 'member'`,
    )
    .all()) {
    facts.set(row.session_id, {
      role: row.started_by_leader === 1 ? "started" : "handled",
      thinking: row.thinking === 1,
    });
  }
  for (const row of db
    .prepare("SELECT session_id FROM leaders WHERE state = 'active'")
    .all()) {
    facts.set(row.session_id, { role: "leader", thinking: false });
  }
  return facts;
}

/**
 * The conversations that led to this one through `/clear`, the latest first.
 * @param {string} home - The user's home folder.
 * @param {string} sessionId - The conversation.
 * @returns {Generator<string, void, void>} Their ids, without this one's.
 */
export function* clearedConversations(home, sessionId) {
  const seen = new Set();
  let id = clearedFrom(home, sessionId);
  while (id !== undefined && !seen.has(id)) {
    yield id;
    seen.add(id);
    id = clearedFrom(home, id);
  }
}

/**
 * Whether a new conversation in a known process continues the old one through `/clear`; one opened there with `/resume` or as a fork does not.
 * @param {string} home - The user's home folder.
 * @param {string} oldId - The conversation the row holds.
 * @param {string} newId - The conversation the process shows now.
 * @returns {boolean} True when the row may move.
 */
export function continuesConversation(home, oldId, newId) {
  // Nobody may have looked between two `/clear`, so the way back can take several steps.
  for (const id of clearedConversations(home, newId)) {
    if (id === oldId) return true;
  }
  return false;
}

/**
 * Makes the rows of employees and leaders follow their sessions: the same process with a new conversation moves the row to it, and the same conversation in a new process gets the new process.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @param {Map<number, {started: string, args: string}>} table - The process table.
 */
export function followSessions(db, home, table) {
  const registry = readRegistry(home);
  const tables = [
    { name: "employees", where: "state = 'member'" },
    { name: "leaders", where: "state = 'active'" },
  ];
  for (const { name, where } of tables) {
    for (const row of db
      .prepare(`SELECT * FROM ${name} WHERE ${where}`)
      .all()) {
      // A window that opened too late for the start command left the leader without a process, and no question reaches it like that.
      if (row.pid === null && name === "leaders") {
        findLeaderProcess(db, home, row, table);
        continue;
      }
      const mine = { pid: row.pid, procStart: row.proc_start };
      if (isRunning(mine, table)) {
        const entry = registry.find(
          (e) => e.pid === row.pid && e.sessionId !== row.session_id,
        );
        // The process shows the row's conversation, or no session file names it.
        if (!entry) continue;
        const taken = db
          .prepare(`SELECT 1 FROM ${name} WHERE session_id = ?`)
          .get(entry.sessionId);
        if (
          !taken &&
          continuesConversation(home, row.session_id, entry.sessionId)
        ) {
          db.prepare(`UPDATE ${name} SET session_id = ? WHERE id = ?`).run(
            entry.sessionId,
            row.id,
          );
          continue;
        }
      }
      // The process ended or shows another conversation, so the row's own one may run elsewhere.
      const woken = registry.find(
        (e) =>
          e.sessionId === row.session_id &&
          e.pid !== undefined &&
          isRunning(e, table) &&
          isShownEntry(e, table.get(e.pid)?.args),
      );
      if (woken) {
        db.prepare(
          `UPDATE ${name} SET pid = ?, proc_start = ? WHERE id = ?`,
        ).run(
          woken.pid,
          normalizeStart(
            woken.procStart ?? table.get(woken.pid)?.started ?? "",
          ),
          row.id,
        );
      }
    }
  }
}

/**
 * Lets a leader whose row was marked gone lead again when its company has no other leader.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {{id: string, state: string}} leader - The calling leader's row.
 * @returns {boolean} True when the caller may lead.
 */
export function mayLead(db, leader) {
  if (leader.state === "active") return true;
  // The unique index lets one active leader per company through, so a second claim changes nothing.
  const claimed = db
    .prepare(
      "UPDATE OR IGNORE leaders SET state = 'active', ended_at = NULL WHERE id = ?",
    )
    .run(leader.id);
  return claimed.changes === 1;
}

/**
 * The employees of a company, each with the name it shows now.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @param {string} companyFolder - The company folder.
 * @param {Record<string, {ownerName?: string}>} [page] - How the page shows them, when that was asked; a name given there comes first.
 * @returns {Array<{id: number, session_id: string, cwd: string, shown: string, own: string, bridge: string | null | undefined}>} Their rows; `own` is the name of the conversation itself.
 */
export function employeesOf(db, home, companyFolder, page) {
  const registry = readRegistry(home);
  return db
    .prepare(
      "SELECT * FROM employees WHERE company_folder = ? AND state = 'member' ORDER BY id",
    )
    .all(companyFolder)
    .map((row) => {
      // A name given since the hand-over counts, so the one shown now is looked up first.
      const live = registry.find((entry) => entry.sessionId === row.session_id);
      const own = live?.name || row.name || row.session_id;
      return {
        ...row,
        shown: page?.[row.session_id]?.ownerName ?? own,
        own,
        bridge: live?.bridgeSessionId ?? row.bridge_session_id,
        socket: live?.messagingSocketPath,
      };
    });
}

/**
 * An employee's name as the leader reads it, with the conversation's own name when the page shows another.
 * @param {{shown: string, own: string}} row - The employee.
 * @returns {string} The name or names.
 */
export function nameLine(row) {
  return row.shown === row.own
    ? row.shown
    : `${row.shown} (its conversation is called ${row.own})`;
}

/**
 * The employees that a name, session id, start of an id or link names: the closest kind of fit that fits anybody counts.
 * @template {{session_id: string, shown: string, own: string, bridge?: string | null}} Row
 * @param {Row[]} rows - The company's employees.
 * @param {string} query - What the leader wrote.
 * @returns {Row[]} Those that fit.
 */
function matchEmployees(rows, query) {
  const wantedLink = query.replace(/^https:\/\/claude\.ai\/code\//, "");
  const wanted = comparable(query);
  const byId = rows.filter(
    (row) => row.session_id === query || row.bridge === wantedLink,
  );
  const byStart = rows.filter((row) => startsId(row.session_id, query));
  const names = (row) => [comparable(row.shown), comparable(row.own)];
  const exact = rows.filter((row) => names(row).includes(wanted));
  if (byId.length > 0) return byId;
  if (byStart.length > 0) return byStart;
  if (exact.length > 0) return exact;
  return rows.filter((row) => names(row).some((name) => name.includes(wanted)));
}

/**
 * The one employee of the leader's company that a query names, or the reply that says why there is none.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string}, page?: Record<string, {ownerName?: string}>}} ctx - The list, the leader and, when it was asked, the page.
 * @param {string} query - The name the employee shows now, or its session id, the start of it or its link.
 * @param {string} verb - What would be done with it, for the reply about several matches.
 * @returns {{row: ReturnType<typeof employeesOf>[number]} | {code: number, text: string}} The employee, or the reply.
 */
export function findOneEmployee(ctx, query, verb) {
  const { db, home, leader } = ctx;
  const rows = employeesOf(db, home, leader.company_folder, ctx.page);
  return chooseEmployee(rows, query, {
    verb,
    none: () =>
      `No employee of ${leader.company_folder} is called "${query}". Employees: ${rows.map((row) => row.shown).join(", ") || "none"}.`,
  });
}

/**
 * The one of some employees that a query names, or the reply that says why there is none.
 * @template {{session_id: string, shown: string, own: string, cwd: string, bridge?: string | null, absent?: {room: string, since?: string}}} Row
 * @param {Row[]} rows - The employees.
 * @param {string} query - What the leader wrote.
 * @param {{verb: string, prefer?: (row: Row) => boolean, none: () => string}} how - What would be done, for the reply about several matches; which of several equal fits come first; the reply when nobody fits.
 * @returns {{row: Row} | {code: number, text: string}} The employee, or the reply.
 */
export function chooseEmployee(rows, query, { verb, prefer, none }) {
  const fitting = matchEmployees(rows, query);
  const preferred = prefer ? fitting.filter(prefer) : [];
  const matches = preferred.length > 0 ? preferred : fitting;
  if (matches.length === 0) return { code: 1, text: none() };
  if (matches.length > 1) {
    const since = ({ absent }) =>
      absent
        ? `, ${absent.room} since ${new Date(absent.since ?? 0).toLocaleString()}`
        : "";
    return {
      code: 1,
      text: `"${query}" fits several employees, so ${verb} none (name one by the id shown):\n${matches.map((row) => `- ${row.shown} (${folderOf(row)}, ${idAndLink(row.session_id, row.bridge)}${since(row)})`).join("\n")}`,
    };
  }
  return { row: matches[0] };
}

/**
 * Gives an employee of the leader's company back to the owner.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {id: string, company_folder: string}, now: number}} ctx - The list and the leader.
 * @param {string} query - The name the employee shows now, or its session id, the start of it or its link.
 * @returns {{code: number, text: string}} The reply.
 */
export function giveBack(ctx, query) {
  const { db, leader, now } = ctx;
  const found = findOneEmployee(ctx, query, "I gave back");
  if (!("row" in found)) return found;
  const { row } = found;
  db.prepare(
    "UPDATE employees SET state = 'given_back' WHERE id = ? AND state = 'member'",
  ).run(row.id);
  // A question the script still holds goes back to the owner; one the owner already holds stays held.
  db.prepare(
    "UPDATE questions SET state = 'closed', closed_reason = 'given_back', decided_by = 'nobody', closed_at = ?, rev = rev + 1 WHERE employee_session_id = ? AND state = 'open'",
  ).run(now, row.session_id);
  addLog(db, {
    at: now,
    folder: leader.company_folder,
    leaderId: leader.id,
    kind: "give-back",
    detail: { employee: row.session_id },
  });
  return { code: 0, text: `Gave ${row.shown} back to the owner.` };
}
