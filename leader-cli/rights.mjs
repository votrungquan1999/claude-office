import { addLog } from "./db.mjs";

/** The owner's switches: the word the leader types and the column that holds it. */
const SWITCHES = [
  { name: "questions", column: "right_questions" },
  { name: "permissions", column: "right_permissions" },
  { name: "plans", column: "right_plans" },
  { name: "forms", column: "right_forms" },
  { name: "next", column: "right_next" },
];

/**
 * The five switches as lines for the leader.
 * @param {object} company - The company's row.
 * @returns {string[]} One line per switch.
 */
export function switchLines(company) {
  return SWITCHES.map(
    ({ name, column }) =>
      `${name}: ${company[column] === 0 ? (name === "next" ? "off, finished turns are not reported to you" : "off, those questions go to the owner") : "on"}`,
  );
}

/**
 * Shows the company's five switches, or changes one on the owner's word.
 * @param {{db: import("node:sqlite").DatabaseSync, leader: {company_folder: string}, now: number}} ctx - The list, the leader and the clock.
 * @param {string[]} args - The words after the command.
 * @returns {{code: number, text: string}} The reply.
 */
export function rightsCommand(ctx, args) {
  const company = ctx.db
    .prepare("SELECT * FROM companies WHERE folder = ?")
    .get(ctx.leader.company_folder);
  const [name, value] = args;
  if (name === undefined)
    return { code: 0, text: switchLines(company).join("\n") };
  const target = SWITCHES.find((item) => item.name === name);
  const at = args.indexOf("--owner");
  const owner = at === -1 ? "" : (args[at + 1] ?? "").trim();
  const usage = `Use: rights <${SWITCHES.map((item) => item.name).join("|")}> <on|off> --owner "<what the owner typed in this chat>"`;
  if (!target || (value !== "on" && value !== "off")) {
    return { code: 1, text: usage };
  }
  if (owner === "") {
    return {
      code: 1,
      text: `Only the owner changes a switch, and only in this chat: add their words. ${usage}`,
    };
  }
  // One write for the switch and its log line, so the log never disagrees with the switch.
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    ctx.db
      .prepare(`UPDATE companies SET ${target.column} = ? WHERE folder = ?`)
      .run(value === "on" ? 1 : 0, ctx.leader.company_folder);
    addLog(ctx.db, {
      at: ctx.now,
      folder: ctx.leader.company_folder,
      leaderId: ctx.leader.id,
      kind: "switch",
      detail: { right: name, value, owner },
    });
    ctx.db.exec("COMMIT");
  } catch (error) {
    ctx.db.exec("ROLLBACK");
    throw error;
  }
  const fresh = ctx.db
    .prepare("SELECT * FROM companies WHERE folder = ?")
    .get(ctx.leader.company_folder);
  return { code: 0, text: switchLines(fresh).join("\n") };
}
