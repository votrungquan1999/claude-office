#!/usr/bin/env node
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { listFolder, openList } from "./db.mjs";
import {
  followSessions,
  giveBack,
  identifyLeader,
  mayLead,
  takeOver,
  takeOverAll,
} from "./members.mjs";
import {
  answerQuestion,
  confirmHandedIn,
  leaveQuestion,
  showAtEmployee,
  waitForQuestions,
} from "./questions.mjs";
import { readProcessTable } from "./sessions.mjs";

/** The commands, each with its one-line help. */
const COMMANDS = {
  "take-over":
    "take-over <name | link | id> | take-over --all: make a running employee of this company yours",
  "give-back":
    "give-back <name | link | id>: give an employee back to the owner",
  wait: "wait: print the questions of the employees and end; run it in the background and run it again after every answer",
  answer:
    'answer <number> yes | no "<text for the employee>" | choose "<pick>" ... --why "<reason>" --level <not_severe|medium|severe> --sure <0-100> [--small] [--owner "<the owner\'s words>" --where chat|employee | --rule "<a line of rules.md>"]: answer a permission or a multiple-choice question; a question that is the owner\'s needs their words or a rule; --small puts a small visible choice on the owner\'s review list',
  leave:
    'leave <number> --level <not_severe|medium|severe> --guess "<your own guess>" [--guess ...] [--mine <numbers>]: leave a question to the owner with your own guess',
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
    if (command === "show-at-employee")
      return showAtEmployee(ctx, argv.slice(1));
    if (command === "leave") return leaveQuestion(ctx, argv.slice(1));
    if (command === "answer")
      return await answerQuestion(ctx, argv.slice(1), env);
    if (command === "take-over" && argv[1] === "--all") return takeOverAll(ctx);
    // A name of several words may come without quotes; its first word alone could fit somebody else.
    const name = argv.slice(1).join(" ").trim();
    // An empty name is part of every name, so it would fit whoever is the only one.
    if (!name) return { code: 1, text: COMMANDS[command] };
    return command === "give-back" ? giveBack(ctx, name) : takeOver(ctx, name);
  } finally {
    db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { code, text } = await run(process.argv.slice(2), process.env);
  process.stdout.write(`${text}\n`);
  process.exitCode = code;
}
