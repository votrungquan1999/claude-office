#!/usr/bin/env node
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { compactConversation } from "./compact.mjs";
import { listFolder, openList } from "./db.mjs";
import { historyCommand } from "./history.mjs";
import { logCommand } from "./log.mjs";
import {
  followSessions,
  giveBack,
  identifyLeader,
  mayLead,
  takeOver,
  takeOverAll,
} from "./members.mjs";
import { takeQuietNews } from "./news.mjs";
import {
  askForImproving,
  hireEmployee,
  moveEmployee,
  readPage,
  renameEmployee,
  restartOffice,
  wakeOrDismiss,
} from "./page.mjs";
import {
  answerQuestion,
  confirmHandedIn,
  leaveQuestion,
  sweepQuestions,
  waitForQuestions,
} from "./questions.mjs";
import { rightsCommand } from "./rights.mjs";
import { keepRules } from "./rules.mjs";
import { readProcessTable } from "./sessions.mjs";
import { showEmployee } from "./show.mjs";
import { statusText } from "./status.mjs";

/** The commands, each with its one-line help. */
const COMMANDS = {
  "take-over":
    "take-over <name | link | id> | take-over --all: make a running session of this company your employee; a prompt that is open there already stays the owner's",
  "give-back":
    "give-back <name | link | id>: give an employee back to the owner, with its undecided questions",
  wait: "wait: print what is new (questions, plans, prompts at an employee's screen, finished turns, how a compaction ended) and end; a finished turn is told once the owner has not typed at that employee for 5 minutes; each piece of news is told once, so a sub-agent that runs this takes it from you",
  status:
    "status: your employees as the office page shows them, with the address and the size of each conversation and of yours, the owner's switches, the open questions and the owner's rules",
  show: "show <employee>: everything it wrote since it was last told something, what the office page shows for it, the size of its conversation and when the owner last typed there",
  move: "move <employee> idle | review: put it in that room of the owner's page, until its next finished turn; move <employee> top | bottom | before <other employee> | after <other employee>: give it that place in the owner's list",
  rename:
    'rename <employee> "<name>": the name the owner\'s page shows for it; "" gives its automatic name back',
  hire: 'hire <folder> "<first message>": open a new employee in a folder of this company that the office knows, by its path or its path inside the company folder; it is yours, and its first message starts with a line that says it is from you, not from the owner',
  wake: "wake <employee>: open the conversation of an employee of this company that is asleep or went home, in a new window; it is yours afterwards",
  dismiss:
    "dismiss <employee>: send an employee home; its running conversation ends and its window closes when the office opened that window",
  "restart-office":
    "restart-office: restart the office program of this Mac and say when it is back; conversations go on meanwhile",
  improve:
    "improve: have a new agent look now, not only once a day, for what caused the owner's corrections; it changes the leaders' notes.md, and everything else it proposes waits for the owner's yes on the office's Improvements page",
  compact:
    'compact <employee> | me ["<what the summary must keep>"]: run /compact in its conversation, or in yours, after the current turn when it is busy; wait tells how it ended; only the summary stays and this command saves no notes: have /pre-compact-flush run in that conversation first',
  answer:
    'answer <number> yes | no "<text the employee reads>" | choose "<pick>" ... [--why "<reason>"] [--level <not_severe|medium|severe>] [--sure <0-100>] [--owner "<the owner\'s words>"] [--where chat|employee] [--rule "<a line of rules.md>"] [--small]: answer a permission, a plan or a multiple-choice question, with one pick per question in order, an option\'s label or your own text; a yes carries no words; the options are notes for the record, and --small puts a choice on the owner\'s review list',
  leave:
    'leave <number> [--situation "<what is going on>"] [--guess "<your guess>" [--sure <0-100>] [--why "<reason>"]] ... [--level <not_severe|medium|severe>] [--mine <numbers>]: make a question the owner\'s, with one guess per question of the prompt, each followed by how sure you are and why; all of these are notes for the record, and leaving it again adds new ones without changing the old; --mine names the ones that are the owner\'s; you can still answer it; one undecided for 10 minutes becomes the owner\'s by itself',
  log: "log: what was decided since the last plain log, the small choices first; log --all: each of those decisions in full, with your guess and the owner's answer at the employee once it is copied, within 5 minutes; log --today | --last <n> | --id <number>: another period or one decision",
  history:
    'history [<employee>] [--since <time>]: what the owner answered and typed and what you wrote to employees, whole and oldest first, with what the employee said before it; also of conversations of this company that are not your employees; a new text is there within 5 minutes, and what an employee wrote after the last message to it is in show; without --since "2026-12-27 14:05" it can be very long',
  rights:
    "rights | rights <questions|permissions|plans|forms|next> <on|off> --owner \"<the owner's words>\": show the owner's five switches, or change one",
};

/** The commands that ask the office program how the page shows the employees. */
const NEEDS_PAGE = [
  "status",
  "show",
  "history",
  "move",
  "rename",
  "compact",
  "give-back",
  "wake",
  "dismiss",
];

/** The commands a sub-agent of the leader runs to read; the leader itself may never see what they print. */
const READ_BY_HELPERS = ["show", "history"];

/**
 * Takes the `--list <folder>` option out of the arguments; a trial names its own list folder this way, because a window does not inherit environment variables.
 * @param {string[]} args - All arguments.
 * @returns {{argv: string[], listDir: string | undefined}} The other arguments and the folder.
 */
function takeListOption(args) {
  // Only a leading option counts, so the words of an answer can never name a folder.
  if (args[0] !== "--list") return { argv: args, listDir: undefined };
  return { argv: args.slice(2), listDir: args[1] };
}

/**
 * Runs a command that a leader may run, except the listening one.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: object, table: Map<number, object>, now: number}} ctx - The list, the home folder, the leader, the process table and the time.
 * @param {string} command - The command's name.
 * @param {string[]} argv - The command's name and its arguments.
 * @param {NodeJS.ProcessEnv} env - The environment.
 * @returns {Promise<{code: number, text: string}>} The exit code and what to print.
 */
async function runCommand(ctx, command, argv, env) {
  if (command === "status") return statusText(ctx);
  if (command === "show") return showEmployee(ctx, argv.slice(1));
  if (command === "log") return logCommand(ctx, argv.slice(1));
  if (command === "history") return historyCommand(ctx, argv.slice(1));
  if (command === "rights") return rightsCommand(ctx, argv.slice(1));
  if (command === "leave") return leaveQuestion(ctx, argv.slice(1));
  if (command === "answer")
    return await answerQuestion(ctx, argv.slice(1), env);
  if (command === "move")
    return await moveEmployee(ctx, argv.slice(1), COMMANDS.move);
  if (command === "rename")
    return await renameEmployee(ctx, argv.slice(1), COMMANDS.rename);
  if (command === "hire")
    return await hireEmployee(ctx, argv.slice(1), COMMANDS.hire);
  if (command === "wake" || command === "dismiss")
    return await wakeOrDismiss(ctx, command, argv.slice(1), COMMANDS[command]);
  if (command === "restart-office") return await restartOffice(ctx);
  if (command === "improve") return await askForImproving(ctx);
  if (command === "compact" && argv[1]?.trim())
    return compactConversation(ctx, argv.slice(1));
  if (command === "take-over" && argv[1] === "--all") return takeOverAll(ctx);
  // A name of several words may come without quotes; its first word alone could fit somebody else.
  const name = argv.slice(1).join(" ").trim();
  // An empty name is part of every name, so it would fit whoever is the only one.
  if (!name || command === "compact")
    return { code: 1, text: COMMANDS[command] };
  return command === "give-back" ? giveBack(ctx, name) : takeOver(ctx, name);
}

/**
 * Runs one `lead` command.
 * @param {string[]} allArgs - The arguments after the command's name.
 * @param {NodeJS.ProcessEnv} env - The environment, which names the caller.
 * @returns {Promise<{code: number, text: string}>} The exit code and what to print.
 */
export async function run(allArgs, env) {
  const { argv, listDir } = takeListOption(allArgs);
  const [command] = argv;
  if (!command || !(command in COMMANDS)) {
    return {
      code: command ? 1 : 0,
      text: Object.values(COMMANDS).join("\n"),
    };
  }
  const db = openList(listFolder(homedir(), listDir));
  if (!db) {
    return {
      code: 1,
      text: "There is no leader list on this Mac: no leader was started here yet.",
    };
  }
  try {
    const table = readProcessTable();
    followSessions(db, homedir(), table);
    try {
      sweepQuestions(db, homedir(), Date.now());
    } catch (error) {
      // An answer says by itself that the list cannot be written and where the owner can answer.
      if (command !== "answer") throw error;
    }
    confirmHandedIn(db, Date.now());
    const leader = identifyLeader(db, env);
    if (!leader) {
      return {
        code: 1,
        text: "This command is for a leader's chat: this session is not a leader.",
      };
    }
    if (!mayLead(db, leader)) {
      return {
        code: 1,
        text: "This company has another leader: you are an ordinary session now.",
      };
    }
    keepRules(db, leader, Date.now());
    const ctx = { db, home: homedir(), leader, table, now: Date.now() };
    if (command === "wait") return await waitForQuestions(ctx, env);
    // These name an employee, who may have another name on the page, or say how the page shows it.
    const page = NEEDS_PAGE.includes(command)
      ? await readPage(ctx.home)
      : undefined;
    const reply = await runCommand({ ...ctx, page }, command, argv, env);
    if (READ_BY_HELPERS.includes(command)) return reply;
    // The leader tells the owner something with nearly every reply, so it reads first which questions are over.
    const over = takeQuietNews(db, leader.company_folder);
    return { ...reply, text: [...over, reply.text].join("\n\n") };
  } finally {
    db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { code, text } = await run(process.argv.slice(2), process.env);
  process.stdout.write(`${text}\n`);
  process.exitCode = code;
}
