import { employeesOf, folderOf } from "./members.mjs";
import { quoteQuestion } from "./questions.mjs";
import { rulesText } from "./rules.mjs";
import { isRunning } from "./sessions.mjs";

/** More employees that do not run than this are counted in one line instead of listed. */
const MOST_LISTED_NOT_RUNNING = 5;

/** The company rights the owner can switch, as the leader's words and the column that holds each. */
const RIGHTS = [
  ["answer questions", "right_questions"],
  ["answer permissions", "right_permissions"],
  ["approve plans", "right_plans"],
  ["fill in forms", "right_forms"],
  ["give next instructions", "right_next"],
];

/**
 * Everything the leader needs to know to go on after its memory was shortened: its employees, which rights are on, which questions are open and whose they are, and the owner's rules.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string}, table: Map<number, {started: string}>}} ctx - The list, the home folder, the leader and the process table.
 * @returns {{code: number, text: string}} The reply.
 */
export function statusText(ctx) {
  const { db, home, leader, table } = ctx;
  const folder = leader.company_folder;
  const employees = employeesOf(db, home, folder);
  const running = employees.filter((row) =>
    isRunning({ pid: row.pid, procStart: row.proc_start }, table),
  );
  const notRunning = employees.filter((row) => !running.includes(row));
  const employeeLine = (row, mark = "") =>
    `  - ${row.shown} (${folderOf(row)})${mark}`;
  const company = db
    .prepare("SELECT * FROM companies WHERE folder = ?")
    .get(folder);
  const open = db
    .prepare(
      "SELECT seq, employee_name, state, kind, payload FROM questions WHERE company_folder = ? AND state IN ('open', 'with_owner', 'answered') ORDER BY seq",
    )
    .all(folder);
  const whose = (question) => {
    if (question.state === "open") return "yours to decide";
    if (question.state === "answered") return "answered, on its way";
    return "the owner's: only their words or a rule can answer it";
  };
  return {
    code: 0,
    text: [
      "Your employees:",
      ...(employees.length === 0
        ? ["  none"]
        : [
            ...running.map((row) => employeeLine(row)),
            // They stay the leader's until given back, so a long list is counted, not dropped.
            ...(notRunning.length > MOST_LISTED_NOT_RUNNING
              ? [`  - ${notRunning.length} more employees are not running now`]
              : notRunning.map((row) =>
                  employeeLine(row, " (not running now)"),
                )),
          ]),
      "What the owner lets you do:",
      ...RIGHTS.map(
        ([name, column]) =>
          `  - ${name}: ${company?.[column] === 0 ? "off, those questions go to the owner" : "on"}`,
      ),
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
