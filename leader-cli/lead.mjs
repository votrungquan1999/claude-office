#!/usr/bin/env node
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { listFolder, openList } from "./db.mjs";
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
  answerQuestion,
  confirmHandedIn,
  leaveQuestion,
  showAtEmployee,
  sweepQuestions,
  waitForQuestions,
} from "./questions.mjs";
import { rightsCommand } from "./rights.mjs";
import { readProcessTable } from "./sessions.mjs";
import { statusText } from "./status.mjs";

/** The commands, each with its one-line help. */
const COMMANDS = {
  "take-over":
    "take-over <name | link | id> | take-over --all: make a running employee of this company yours",
  "give-back":
    "give-back <name | link | id>: give an employee back to the owner",
  wait: "wait: print the questions of the employees and end; run it in the background and run it again after every answer",
  status:
    "status: print your employees, what the owner lets you do, the open questions and whose they are, and the owner's rules; run it after a start, a wake or /clear, or when unsure",
  answer:
    'answer <number> yes | no "<text for the employee>" | choose "<pick>" ... --why "<reason>" --level <not_severe|medium|severe> --sure <0-100> [--small] [--owner "<the owner\'s words>" --where chat|employee | --rule "<a line of rules.md>"]: answer a permission or a multiple-choice question; a question that is the owner\'s needs their words or a rule; --small puts a small visible choice on the owner\'s review list',
  leave:
    'leave <number> --level <not_severe|medium|severe> --guess "<your own guess>" [--guess ...] [--mine <numbers>]: leave a question to the owner with your own guess',
  log: "log: what you decided since the owner last asked, the small choices first; log --all: each of those decisions in full; log --today or --last <n> or --id <number>: other periods or one decision, without moving what the owner last asked; run it only when the owner asks",
  rights:
    "rights | rights <questions|permissions|plans|forms|next> <on|off> --owner \"<the owner's words>\": show the owner's five switches, or change one when the owner asks you to",
  "show-at-employee":
    "show-at-employee <number>: let a held question go back to the employee's own prompt, where the owner can answer it",
};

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
  if (command === "show-at-employee") return showAtEmployee(ctx, argv.slice(1));
  if (command === "log") return logCommand(ctx, argv.slice(1));
  if (command === "rights") return rightsCommand(ctx, argv.slice(1));
  if (command === "leave") return leaveQuestion(ctx, argv.slice(1));
  if (command === "answer")
    return await answerQuestion(ctx, argv.slice(1), env);
  if (command === "take-over" && argv[1] === "--all") return takeOverAll(ctx);
  // A name of several words may come without quotes; its first word alone could fit somebody else.
  const name = argv.slice(1).join(" ").trim();
  // An empty name is part of every name, so it would fit whoever is the only one.
  if (!name) return { code: 1, text: COMMANDS[command] };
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
      text: "There is no leader list on this Mac: start a leader first.",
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
    const ctx = { db, home: homedir(), leader, table, now: Date.now() };
    if (command === "wait") return await waitForQuestions(ctx, env);
    const reply = await runCommand(ctx, command, argv, env);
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
