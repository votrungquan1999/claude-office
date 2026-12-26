import { employeesOf, folderOf } from "./members.mjs";
import {
  ago,
  clock,
  messageEnds,
  readOfficeStatus,
  roomName,
} from "./office.mjs";
import { quoteQuestion } from "./questions.mjs";
import { switchLines } from "./rights.mjs";
import { rulesText } from "./rules.mjs";
import { isRunning } from "./sessions.mjs";

/**
 * One employee as the leader reads it: who, where, how to write to it, and what the office says about it.
 * @param {ReturnType<typeof employeesOf>[number]} row - The employee.
 * @param {boolean} running - Whether its process runs.
 * @param {import("./office.mjs").OfficeEntry | undefined} entry - What the office program knows; none when it does not know the session.
 * @param {number} now - Epoch milliseconds.
 * @returns {string[]} The lines.
 */
function employeeLines(row, running, entry, now) {
  const link = row.bridge ? ` https://claude.ai/code/${row.bridge}` : "";
  const office = entry
    ? `${roomName(entry.state)} since ${clock(entry.stateSince)} (${ago(entry.stateSince, now)} ago)${entry.lastTurnEndedAt ? `; its last turn ended ${clock(entry.lastTurnEndedAt)}` : ""}`
    : "the office does not know this session";
  return [
    `  - ${row.shown} (${folderOf(row)}), id ${row.session_id.slice(0, 8)}${link}${running ? "" : " (not running now)"}`,
    `      Office: ${office}`,
    ...(running && row.socket
      ? [`      Write to it with SendMessage, to: uds:${row.socket}`]
      : []),
    ...(entry?.lastMessage
      ? [
          "      It last said (the employee's own text):",
          ...messageEnds(entry.lastMessage).map((line) => `        ${line}`),
        ]
      : []),
  ];
}

/**
 * Everything the leader needs to know to go on after its memory was shortened: its employees as the office shows them, which rights are on, which questions are open and whose they are, and the owner's rules.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string}, table: Map<number, {started: string}>, now: number}} ctx - The list, the home folder, the leader, the process table and the time.
 * @returns {{code: number, text: string}} The reply.
 */
export function statusText(ctx) {
  const { db, home, leader, table } = ctx;
  const now = ctx.now ?? Date.now();
  const folder = leader.company_folder;
  const employees = employeesOf(db, home, folder);
  const office = readOfficeStatus(home);
  const company = db
    .prepare("SELECT * FROM companies WHERE folder = ?")
    .get(folder);
  const open = db
    .prepare(
      "SELECT seq, employee_name, state, kind, payload FROM questions WHERE company_folder = ? AND state IN ('open', 'with_owner', 'answered') ORDER BY seq",
    )
    .all(folder);
  const whose = (question) =>
    question.state === "open"
      ? "waiting for your answer"
      : question.state === "answered"
        ? "answered, on its way"
        : "with the owner, who may answer it in this chat; you may answer too";
  return {
    code: 0,
    text: [
      office
        ? `Your employees, as the office page shows them (the office program wrote this at ${clock(office.writtenAt)}, ${ago(office.writtenAt, now)} ago; a room the owner moved a session to by hand on the page shows here as the program last saw it):`
        : "Your employees (the office program has written no status on this Mac, so only the names are known):",
      ...(employees.length === 0
        ? ["  none"]
        : employees.flatMap((row) =>
            employeeLines(
              row,
              isRunning({ pid: row.pid, procStart: row.proc_start }, table),
              office?.sessions[row.session_id],
              now,
            ),
          )),
      "What the owner lets you do:",
      ...switchLines(company).map((line) => `  - ${line}`),
      "Open questions:",
      ...(open.length === 0
        ? ["  none"]
        : open.flatMap((row) => [
            `  - Question ${row.seq} from ${String(row.employee_name).replace(/\s+/g, " ")}: ${whose(row)}. The employee's own text:`,
            ...quoteQuestion(row),
          ])),
      rulesText(folder),
    ].join("\n"),
  };
}
