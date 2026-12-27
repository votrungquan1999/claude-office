import { answerText, whoAnswered } from "./answers.mjs";
import { moment } from "./log.mjs";
import {
  clearedConversations,
  employeesOf,
  findOneEmployee,
} from "./members.mjs";
import { questionKind, quoteLines, quoteQuestion } from "./questions.mjs";
import { isInside } from "./sessions.mjs";

/**
 * One copied entry as lines; every text of it is quoted whole.
 * @param {object} entry - The entry's row.
 * @param {string} name - What its conversation is called.
 * @returns {string[]} The lines.
 */
function entryLines(entry, name) {
  const head = [
    `${moment(entry.at)}, ${name}, id ${entry.session_id.slice(0, 8)}`,
    ...(entry.said_before
      ? ["  It had said:", ...quoteLines(entry.said_before)]
      : []),
  ];
  if (entry.kind === "answer") {
    const asked = JSON.parse(entry.asked);
    const input = { tool_name: asked.tool, tool_input: asked.input };
    const said = JSON.parse(entry.said);
    return [
      ...head,
      `  It asked (${asked.tool}):`,
      ...quoteQuestion({
        kind: questionKind(input),
        payload: JSON.stringify(input),
      }),
      `  Answered by ${whoAnswered(said)}:`,
      ...quoteLines(answerText(said)),
    ];
  }
  return [
    ...head,
    entry.kind === "leader" ? "  The leader wrote:" : "  The owner typed:",
    ...quoteLines(entry.said),
  ];
}

/**
 * Prints what was copied from the conversations that started inside the company's folder, oldest first.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string, session_id: string, name: string}, page?: Record<string, object>}} ctx - The list, the home folder, the leader and how the page shows the employees.
 * @param {string[]} args - The words after `history`: an employee, or nothing for the whole company; then `--since` and a time, or nothing for everything.
 * @returns {{code: number, text: string}} The reply.
 */
export function historyCommand(ctx, args) {
  const { db, home, leader } = ctx;
  const cut = args.indexOf("--since");
  const query = (cut < 0 ? args : args.slice(0, cut)).join(" ").trim();
  const since = cut < 0 ? 0 : Date.parse(args.slice(cut + 1).join(" "));
  if (Number.isNaN(since)) {
    return {
      code: 1,
      text: `Not shown: --since needs a time such as "${moment(Date.now())}".`,
    };
  }
  let conversations = null;
  if (query) {
    const found = findOneEmployee(ctx, query, "I showed");
    if (!("row" in found)) return found;
    const id = found.row.session_id;
    conversations = JSON.stringify([id, ...clearedConversations(home, id)]);
  }
  const folders = db
    .prepare("SELECT DISTINCT folder FROM record")
    .all()
    .map((row) => row.folder)
    .filter((folder) => isInside(folder, leader.company_folder));
  const rows = db
    .prepare(
      `SELECT * FROM record WHERE folder IN (SELECT value FROM json_each(?))
         AND (? IS NULL OR session_id IN (SELECT value FROM json_each(?)))
         AND at >= ? ORDER BY at, id`,
    )
    .all(JSON.stringify(folders), conversations, conversations, since);
  if (rows.length === 0) {
    return {
      code: 0,
      text: since
        ? `Nothing is copied since ${moment(since)}.`
        : "Nothing is copied yet.",
    };
  }
  const names = new Map([
    ...employeesOf(db, home, leader.company_folder, ctx.page).map((row) => [
      row.session_id,
      row.shown,
    ]),
    [leader.session_id, leader.name],
  ]);
  return {
    code: 0,
    text: rows
      .map((row) =>
        entryLines(
          row,
          names.get(row.session_id) ?? `a conversation in ${row.folder}`,
        ).join("\n"),
      )
      .join("\n\n"),
  };
}
