import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { basename, join } from "node:path";
import { moment } from "../../leader-cli/log.mjs";
import {
  LEADER_START_LINE,
  LEADER_WAKE_LINE,
} from "../../src/shared/leader-hire.mjs";
import { writeFileAtomic } from "../config";

/** The rights a company can switch, as the list stores them. */
export interface Rights {
  questions: boolean;
  permissions: boolean;
  plans: boolean;
  forms: boolean;
  next: boolean;
}

/** The first line of every CLAUDE.md the office writes for a leader, by which it knows the file again after somebody edited it. */
const MARK =
  "<!-- Written by the office for this company's leader, and replaced at every start. -->";

const RULES_START =
  "# Rules from the owner\n\nOne rule per line, in the owner's words. The leader gets all of them each time a question or news reaches it.\n";

const NOTES_START = "# Notes about this company\n";

const REVIEW_START =
  "# Small choices the leader made\n\nThe owner's review list: each line is a small visible choice the leader took for an employee.\n";

/**
 * The leader's name, from the company folder.
 * @param folder - The company folder.
 * @returns "<company> leader".
 */
export function leaderName(folder: string): string {
  return `${basename(folder)} leader`;
}

/**
 * Who wrote the CLAUDE.md in a folder named for a leader.
 * @param own - The folder.
 * @returns "office" when it holds the office's mark, "other" when it does not or cannot be read, "none" when there is no such file.
 */
export function instructionsIn(own: string): "office" | "other" | "none" {
  // A plain file named leader has nothing below it to read.
  if (!statSync(own, { throwIfNoEntry: false })?.isDirectory()) return "none";
  const file = join(own, "CLAUDE.md");
  if (!lstatSync(file, { throwIfNoEntry: false })) return "none";
  try {
    return readFileSync(file, "utf8").includes(MARK) ? "office" : "other";
  } catch {
    return "other";
  }
}

/**
 * Writes the leader's own folder inside the company folder: its instructions new each time, its rules, review list and notes only when missing.
 * @param folder - The company folder.
 * @param instructionsTemplate - The text of `leader-cli/instructions.md`, with `<lead>` where the command goes.
 * @param leadCommand - The full command the leader runs.
 * @returns The leader's folder.
 */
export function writeLeaderFolder(
  folder: string,
  instructionsTemplate: string,
  leadCommand: string,
): string {
  const own = join(folder, "leader");
  mkdirSync(own, { recursive: true });
  writeFileAtomic(
    join(own, "CLAUDE.md"),
    `${MARK}\n${instructionsTemplate.replaceAll("<lead>", leadCommand)}`,
    0o644,
  );
  for (const [name, text] of [
    ["rules.md", RULES_START],
    ["review.md", REVIEW_START],
    ["notes.md", NOTES_START],
  ] as const) {
    if (!existsSync(join(own, name))) writeFileSync(join(own, name), text);
  }
  return own;
}

/**
 * Reads the instructions template that ships with the code.
 * @param codeFolder - The `leader-cli` folder.
 * @returns The template text.
 */
export function readInstructions(codeFolder: string): string {
  return readFileSync(join(codeFolder, "instructions.md"), "utf8");
}

/**
 * The first message of a started or woken leader.
 * @param options - The company folder, the rights as they stand and whether this is a wake; a woken leader also reads when the Mac was started, since after a restart its employees are asleep.
 * @returns The message text.
 */
export function firstMessage(options: {
  folder: string;
  rights: Rights;
  woken: boolean;
}): string {
  const state = (on: boolean) => (on ? "on" : "off");
  const { rights } = options;
  return [
    options.woken ? LEADER_WAKE_LINE : LEADER_START_LINE,
    ...(options.woken
      ? [
          `This Mac was last started on ${moment(Date.now() - uptime() * 1000)}.`,
        ]
      : []),
    `The company folder is ${options.folder}.`,
    "Your instructions are in CLAUDE.md in your folder.",
    `Your rights: questions ${state(rights.questions)}, permissions ${state(rights.permissions)}, plans ${state(rights.plans)}, forms ${state(rights.forms)}, next instructions ${state(rights.next)}.`,
  ].join("\n");
}
