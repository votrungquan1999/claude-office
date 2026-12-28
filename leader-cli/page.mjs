import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chooseEmployee, employeesOf, findOneEmployee } from "./members.mjs";

/** How long the office program may take for a move, which is a few calls to its database. */
const MOVE_MS = 15_000;

/** How long it may take to open a window or to end a conversation and close its window, with an order of the owner's before it. */
const ORDER_MS = 110_000;

/** How long a restart may take before the page says that the office program has not come back. */
const RESTART_MS = 60_000;

/** How many of the employees that are not open a reply names when none fits. */
const NAMED_ABSENT = 30;

/** How long it may take to say how the page shows the employees; without it the commands go by its file. */
const LOOK_MS = 5000;

/**
 * Where the office program that runs now can be reached.
 * @param {string} home - The user's home folder.
 * @returns {{port: number, token: string} | undefined} Its address and key, new at each of its starts; undefined when it does not run.
 */
function readAgent(home) {
  try {
    return JSON.parse(
      readFileSync(join(home, ".claude-office", "agent.json"), "utf8"),
    );
  } catch {
    return undefined;
  }
}

/**
 * Asks the office program on this Mac, the only one with the office's database, to do one thing on the page.
 * @param {string} home - The user's home folder.
 * @param {object} action - The action, as agent/leader/page-actions.ts reads it.
 * @param {number} limitMs - How long it may take.
 * @returns {Promise<{answer: object} | {problem: string, stopped?: boolean}>} Its answer, or why there is none; `stopped` when it ended after it was asked.
 */
async function askPage(home, action, limitMs) {
  const agent = readAgent(home);
  if (!agent) return { problem: "the office program does not run on this Mac" };
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${agent.port}/leader`, {
      method: "POST",
      headers: { authorization: `Bearer ${agent.token}` },
      body: JSON.stringify(action),
      signal: AbortSignal.timeout(limitMs),
    });
  } catch (error) {
    const refused = error?.cause?.code === "ECONNREFUSED";
    const timedOut = error?.name === "TimeoutError";
    return {
      stopped: !refused && !timedOut,
      problem: timedOut
        ? "the office program on this Mac did not answer in time; it may still do it"
        : refused
          ? "the office program does not run on this Mac"
          : "the office program on this Mac stopped before it answered; it may have done it",
    };
  }
  if (response.ok) return { answer: await response.json() };
  return {
    problem:
      response.status === 500
        ? "the office program could not reach its database"
        : "the office program on this Mac runs older code, which does not know this command",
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
 * @param {number} [limitMs] - How long it may take.
 * @returns {Promise<{code: number, text: string}>} The reply.
 */
async function act(home, action, limitMs = MOVE_MS) {
  const asked = await askPage(home, action, limitMs);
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

/**
 * Hires an employee in a folder of the company, with a first message.
 * @param {{home: string, leader: {company_folder: string, name: string}}} ctx - The home folder and the leader.
 * @param {string[]} args - The words after `hire`: the folder, then the message.
 * @param {string} usage - The command's help.
 * @returns {Promise<{code: number, text: string}>} The reply.
 */
export async function hireEmployee(ctx, args, usage) {
  const [folder, ...words] = args;
  const message = words.join(" ");
  if (!folder || !message.trim()) return { code: 1, text: usage };
  const company = ctx.leader.company_folder;
  return act(
    ctx.home,
    {
      action: "hire",
      company,
      folder: resolve(company, folder),
      leaderName: ctx.leader.name,
      message,
    },
    ORDER_MS,
  );
}

/**
 * Wakes or dismisses an employee of the company, also one that is asleep or went home and is not the leader's.
 * @param {{db: import("node:sqlite").DatabaseSync, home: string, leader: {company_folder: string}, page?: Record<string, object>}} ctx - The list, the home folder, the leader and how the page shows the employees.
 * @param {"wake" | "dismiss"} action - What to do.
 * @param {string[]} args - The words after the command.
 * @param {string} usage - The command's help.
 * @returns {Promise<{code: number, text: string}>} The reply.
 */
export async function wakeOrDismiss(ctx, action, args, usage) {
  const query = args.join(" ").trim();
  if (!query) return { code: 1, text: usage };
  const { db, home, leader } = ctx;
  const company = leader.company_folder;
  const asked = await askPage(home, { action: "absent", company }, LOOK_MS);
  if ("problem" in asked) {
    return { code: 1, text: `Not done: ${asked.problem}.` };
  }
  const absent = new Map(asked.answer.desks.map((d) => [d.sessionId, d]));
  // A leader that was replaced went home too, and it is no employee.
  for (const row of db.prepare("SELECT session_id FROM leaders").all()) {
    absent.delete(row.session_id);
  }
  const members = employeesOf(db, home, company, ctx.page).map((row) => ({
    ...row,
    absent: absent.get(row.session_id),
  }));
  for (const row of members) absent.delete(row.session_id);
  const others = [...absent.values()].map((desk) => ({
    session_id: desk.sessionId,
    shown: desk.name,
    own: desk.ownName ?? desk.name,
    cwd: desk.cwd,
    bridge: desk.bridgeSessionId,
    absent: desk,
  }));
  const found = chooseEmployee([...members, ...others], query, {
    verb: action === "wake" ? "I woke" : "I dismissed",
    // Of several with the same name, the ones the command can do something with.
    prefer: (row) =>
      action === "wake"
        ? row.absent !== undefined
        : row.absent?.room !== "Went home",
    none: () =>
      `No employee of ${company} is called "${query}". Employees: ${members.map((row) => row.shown).join(", ") || "none"}. Others that are asleep or went home, the latest first: ${
        others
          .slice(0, NAMED_ABSENT)
          .map((row) => row.shown)
          .join(", ") || "none"
      }${others.length > NAMED_ABSENT ? `, and ${others.length - NAMED_ABSENT} earlier` : ""}.`,
  });
  if (!("row" in found)) return found;
  return act(home, { action, sessionId: found.row.session_id }, ORDER_MS);
}

/**
 * Asks for a run that looks for what caused the owner's corrections.
 * @param {{home: string}} ctx - The home folder.
 * @returns {Promise<{code: number, text: string}>} The reply.
 */
export async function askForImproving(ctx) {
  return act(ctx.home, { action: "improve" });
}

/**
 * Restarts the office program of this Mac and waits until the new one can be reached.
 * @param {{home: string}} ctx - The home folder.
 * @returns {Promise<{code: number, text: string}>} The reply.
 */
export async function restartOffice(ctx) {
  const before = readAgent(ctx.home);
  const asked = await askPage(ctx.home, { action: "restart" }, MOVE_MS);
  // The program can be gone before its answer is out.
  if ("problem" in asked && !asked.stopped) {
    return { code: 1, text: `Not done: ${asked.problem}.` };
  }
  if (asked.answer?.done === false) return { code: 1, text: asked.answer.text };
  const askedAt = Date.now();
  while (Date.now() - askedAt < RESTART_MS) {
    const now = readAgent(ctx.home);
    if (now && now.token !== before?.token) {
      return {
        code: 0,
        text: `The office program of this Mac is back, ${Math.round((Date.now() - askedAt) / 1000)} s after it was asked to restart.`,
      };
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  return {
    code: 1,
    text: "The office program has not come back after a minute.",
  };
}
