import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findOneEmployee } from "./members.mjs";

/** How long the office program may take for a move, which is a few calls to its database. */
const MOVE_MS = 15_000;

/** How long it may take to say how the page shows the employees; without it the commands go by its file. */
const LOOK_MS = 5000;

/**
 * Asks the office program on this Mac, the only one with the office's database, to do one thing on the page.
 * @param {string} home - The user's home folder.
 * @param {object} action - The action, as agent/leader/page-actions.ts reads it.
 * @param {number} limitMs - How long it may take.
 * @returns {Promise<{answer: object} | {problem: string}>} Its answer, or why there is none.
 */
async function askPage(home, action, limitMs) {
  let agent;
  try {
    agent = JSON.parse(
      readFileSync(join(home, ".claude-office", "agent.json"), "utf8"),
    );
  } catch {
    return { problem: "the office program does not run on this Mac" };
  }
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${agent.port}/leader`, {
      method: "POST",
      headers: { authorization: `Bearer ${agent.token}` },
      body: JSON.stringify(action),
      signal: AbortSignal.timeout(limitMs),
    });
  } catch (error) {
    return {
      problem:
        error?.name === "TimeoutError"
          ? "the office program on this Mac did not answer in time; it may still do it"
          : "the office program does not run on this Mac",
    };
  }
  if (response.ok) return { answer: await response.json() };
  return {
    problem:
      response.status === 500
        ? "the office program could not reach its database"
        : "the office program on this Mac is older than this command; restart it",
  };
}

/**
 * How the page shows this Mac's sessions now, with what was moved or renamed there.
 * @param {string} home - The user's home folder.
 * @returns {Promise<Record<string, {room: string, since?: string, ownerName?: string}> | undefined>} By conversation; undefined when the office program cannot say.
 */
export async function readPage(home) {
  const asked = await askPage(home, { action: "rooms" }, LOOK_MS);
  return "answer" in asked ? asked.answer.desks : undefined;
}

/**
 * Does one thing on the page and says what came of it.
 * @param {string} home - The user's home folder.
 * @param {object} action - The action.
 * @returns {Promise<{code: number, text: string}>} The reply.
 */
async function act(home, action) {
  const asked = await askPage(home, action, MOVE_MS);
  if ("problem" in asked) {
    return { code: 1, text: `Not done: ${asked.problem}.` };
  }
  return { code: asked.answer.done ? 0 : 1, text: asked.answer.text };
}

/**
 * Moves an employee to another room or to another place in the owner's list.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string}}} ctx - The list, the home folder and the leader.
 * @param {string[]} args - The words after `move`.
 * @param {string} usage - The command's help.
 * @returns {Promise<{code: number, text: string}>} The reply.
 */
export async function moveEmployee(ctx, args, usage) {
  const ends = ["idle", "review", "top", "bottom"];
  const beside = args.findLastIndex(
    (arg, at) =>
      at > 0 && at < args.length - 1 && ["before", "after"].includes(arg),
  );
  const at = beside > 0 ? beside : args.length - 1;
  const to = args[at];
  const name = args.slice(0, at).join(" ").trim();
  if (!name || (beside < 0 && !ends.includes(to))) {
    return { code: 1, text: usage };
  }
  const found = findOneEmployee(ctx, name, "I moved");
  if (!("row" in found)) return found;
  const sessionId = found.row.session_id;
  if (to === "idle" || to === "review") {
    return act(ctx.home, { action: "room", sessionId, to });
  }
  if (beside < 0) return act(ctx.home, { action: "place", sessionId, to });
  const beyond = args.slice(at + 1).join(" ");
  const other = findOneEmployee(ctx, beyond.trim(), "I moved");
  if (!("row" in other)) return other;
  const otherId = other.row.session_id;
  return act(ctx.home, { action: "place", sessionId, to, otherId });
}

/**
 * Names an employee on the page; an empty name takes the given name away.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string}}} ctx - The list, the home folder and the leader.
 * @param {string[]} args - The words after `rename`; the last one is the name.
 * @param {string} usage - The command's help.
 * @returns {Promise<{code: number, text: string}>} The reply.
 */
export async function renameEmployee(ctx, args, usage) {
  const name = args.slice(0, -1).join(" ").trim();
  if (!name) return { code: 1, text: usage };
  const found = findOneEmployee(ctx, name, "I renamed");
  if (!("row" in found)) return found;
  return act(ctx.home, {
    action: "name",
    sessionId: found.row.session_id,
    name: args.at(-1),
  });
}
