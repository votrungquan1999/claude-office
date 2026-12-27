import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addLog } from "./db.mjs";

/**
 * The lines of a rules file that count as rules; its headings and explaining first lines are not rules.
 * @param {string} text - The file's text.
 * @returns {string[]} The rules, spaces trimmed.
 */
export function ruleLines(text) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line !== "" &&
        !line.startsWith("#") &&
        !line.startsWith("One rule per line,"),
    );
}

/**
 * The owner's rules as the leader reads them: every rule, never shortened.
 * @param {string} companyFolder - The company folder.
 * @returns {string} The rules, or one short line when there are none or the file cannot be read.
 */
export function rulesText(companyFolder) {
  const file = join(companyFolder, "leader", "rules.md");
  if (!existsSync(file)) return "The owner's rules: rules.md is missing.";
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return "The owner's rules: rules.md cannot be read.";
  }
  const rules = ruleLines(text);
  if (rules.length === 0) return "The owner has given no rules yet.";
  return [
    "The owner's rules (all of them, one per line):",
    ...rules.map((rule) => `- ${rule.replace(/^- /, "")}`),
  ].join("\n");
}

/**
 * Keeps the owner's rules as they are now, once for each text they have had, so that a guess can be read with the rules of its time.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {{id: string, company_folder: string}} leader - The leader.
 * @param {number} now - Epoch milliseconds.
 */
export function keepRules(db, leader, now) {
  const folder = leader.company_folder;
  try {
    const text = readFileSync(join(folder, "leader", "rules.md"), "utf8");
    const last = db
      .prepare(
        "SELECT json_extract(detail, '$.text') AS text FROM log WHERE company_folder = ? AND kind = 'rules' ORDER BY id DESC LIMIT 1",
      )
      .get(folder);
    if (last?.text === text) return;
    const detail = { text };
    addLog(db, { at: now, folder, leaderId: leader.id, kind: "rules", detail });
  } catch {
    // The leader's command goes on without the copy; the next one tries again.
  }
}
