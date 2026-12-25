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
import { readProcessTable } from "./sessions.mjs";

/** The commands, each with its one-line help. */
const COMMANDS = {
  "take-over":
    "take-over <name | link | id> | take-over --all: make a running employee of this company yours",
  "give-back":
    "give-back <name | link | id>: give an employee back to the owner",
};

/**
 * Runs one `lead` command.
 * @param {string[]} argv - The arguments after the command's name.
 * @param {NodeJS.ProcessEnv} env - The environment, which names the caller.
 * @returns {{code: number, text: string}} The exit code and what to print.
 */
export function run(argv, env) {
  const [command] = argv;
  if (!command || !(command in COMMANDS)) {
    return {
      code: command ? 1 : 0,
      text: Object.values(COMMANDS).join("\n"),
    };
  }
  const db = openList(listFolder(homedir()));
  if (!db) {
    return {
      code: 1,
      text: "There is no leader list on this Mac: start a leader first.",
    };
  }
  try {
    const table = readProcessTable();
    followSessions(db, homedir(), table);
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
  const { code, text } = run(process.argv.slice(2), process.env);
  process.stdout.write(`${text}\n`);
  process.exitCode = code;
}
