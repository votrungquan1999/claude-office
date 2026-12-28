import { employeesOf, folderOf, nameLine } from "./members.mjs";
import {
  ago,
  clock,
  messageLine,
  officeEntry,
  readOfficeStatus,
  roomName,
} from "./office.mjs";
import { quoteQuestion } from "./questions.mjs";
import { switchLines } from "./rights.mjs";
import { rulesText } from "./rules.mjs";
import { isRunning } from "./sessions.mjs";
import { sizeText } from "./size.mjs";

/** How many characters of a last message the status shows, so that all employees fit into one reply. */
const MESSAGE_END = 1000;

/**
 * One employee as the leader reads it: who, where, how to write to it, and what the office says about it.
 * @param {ReturnType<typeof employeesOf>[number]} row - The employee.
 * @param {boolean} running - Whether its process runs.
 * @param {import("./office.mjs").OfficeEntry | undefined} entry - What the office program knows; none when it does not know the session.
 * @param {number} now - Epoch milliseconds.
 * @param {string} size - The size of its conversation.
 * @returns {string[]} The lines.
 */
function employeeLines(row, running, entry, now, size) {
  const link = row.bridge ? ` https://claude.ai/code/${row.bridge}` : "";
  const office = entry
    ? `${roomName(entry.state)} since ${clock(entry.stateSince)} (${ago(entry.stateSince, now)} ago)${entry.lastTurnEndedAt ? `; its last turn ended ${clock(entry.lastTurnEndedAt)}` : ""}`
    : "the office does not know this session";
  return [
    `  - ${nameLine(row)} (${folderOf(row)}), id ${row.session_id.slice(0, 8)}${link}${running ? "" : " (not running now)"}`,
    `      Office: ${office}`,
    `      Size of its conversation: ${size}`,
    ...(running && row.socket
      ? [`      SendMessage reaches it with to: uds:${row.socket}`]
      : []),
    ...(entry?.lastMessage
      ? [
          `      It last said (the employee's own text, at most its last ${MESSAGE_END} characters; "show ${row.shown}" gives the whole):`,
          `        ${messageLine(entry.lastMessage.slice(-MESSAGE_END))}`,
        ]
      : []),
  ];
}

/**
 * Everything the leader needs to know to go on after its memory was shortened: its employees as the office shows them, which rights are on, which questions are open and whose they are, the size of its own conversation, and the owner's rules.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string, session_id: string}, table: Map<number, {started: string}>, page?: Record<string, {room: string, since?: string, ownerName?: string}>, now: number}} ctx - The list, the home folder, the leader, the process table, how the page shows the employees and the time.
 * @returns {{code: number, text: string}} The reply.
 */
export function statusText(ctx) {
  const { db, home, leader, page, table } = ctx;
  const now = ctx.now ?? Date.now();
  const folder = leader.company_folder;
  const employees = employeesOf(db, home, folder, page);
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
      page
        ? "Your employees, as the office page shows them now:"
        : office
          ? `Your employees (the office program cannot be asked now; it wrote this at ${clock(office.writtenAt)}, ${ago(office.writtenAt, now)} ago, without names given and moves made on the page):`
          : "Your employees (the office program has written no status on this Mac, so only the names are known):",
      ...(employees.length === 0
        ? ["  none"]
        : employees.flatMap((row) =>
            employeeLines(
              row,
              isRunning({ pid: row.pid, procStart: row.proc_start }, table),
              officeEntry(
                office?.sessions[row.session_id],
                page?.[row.session_id],
              ),
              now,
              sizeText(home, row.session_id),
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
      `Size of your conversation: ${sizeText(home, leader.session_id)}`,
      rulesText(folder),
    ].join("\n"),
  };
}
