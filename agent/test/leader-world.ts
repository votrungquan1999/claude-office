import { randomUUID } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach } from "vitest";
import { listFolder, openList } from "../../leader-cli/db.mjs";
import { answerQuestion } from "../../leader-cli/questions.mjs";
import { readProcessTable } from "../../leader-cli/sessions.mjs";
import { startLeader } from "../leader/start";
import { makeFakeHome } from "./fake-home";
import { createFakeTerminal } from "./fake-terminal";
import type { useLiveProcesses } from "./live-process";
import { startHook } from "./run-hook";
import { runLead } from "./run-leader";

/** The waiting script, as Claude Code starts it. */
export const WAIT_SCRIPT = join(
  process.cwd(),
  "hooks",
  "claude-office-wait.mjs",
);

/** Polling every 50 ms keeps the tests quick; the script and the commands read it from the environment. */
export const FAST = { OFFICE_WAIT_POLL_MS: "50" };

/** A permission prompt as Claude Code sends it to a hook. */
export function permissionPayload(
  sessionId: string,
  cwd: string,
  command = "touch made-by-test",
  extra: Record<string, unknown> = {},
) {
  return {
    hook_event_name: "PermissionRequest",
    session_id: sessionId,
    cwd,
    tool_name: "Bash",
    tool_input: { command },
    ...extra,
  };
}

/** One question of a multiple-choice prompt, as Claude Code sends it. */
export interface ChoiceQuestion {
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
}

/** A multiple-choice prompt (the AskUserQuestion tool) as Claude Code sends it to a hook. */
export function choicePayload(
  sessionId: string,
  cwd: string,
  questions: ChoiceQuestion[],
) {
  return {
    hook_event_name: "PermissionRequest",
    session_id: sessionId,
    cwd,
    tool_name: "AskUserQuestion",
    tool_input: { questions },
  };
}

/** Waits until a check holds, looking every 20 ms. */
export async function until(
  check: () => boolean,
  what: string,
  limitMs = 8000,
): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Resolves true when the promise settles within the time, false when it is still pending. */
export async function settlesWithin(promise: Promise<unknown>, ms: number) {
  return Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
  ]);
}

/**
 * Runs the leader's `answer` in this process, with a change made to the list after the answer was read and just before it is written.
 * @param world - The world of the test.
 * @param args - The words after `answer`, without the word itself.
 * @param changeBeforeWrite - Changes the list the way another program could in that moment.
 * @param write - Part of the statement the change comes before; the deciding write when absent.
 * @returns The reply, as the command prints it.
 */
export function answerWithChangeBeforeWrite(
  world: Awaited<ReturnType<typeof leaderWorld>>,
  args: string[],
  changeBeforeWrite: () => void,
  write = "SET state = 'answered'",
) {
  const db = new Proxy(world.db, {
    get(target, key) {
      if (key === "prepare") {
        return (sql: string) => {
          if (sql.includes(write)) changeBeforeWrite();
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const ctx = {
    db,
    home: world.fake.home,
    leader: { ...world.leader, company_folder: world.company },
    table: readProcessTable(),
    now: Date.now(),
  };
  return answerQuestion(ctx, args) as Promise<{ code: number; text: string }>;
}

/** What a test left running or on disk; cleared after each test. */
const strays: Array<() => void> = [];
afterEach(() => {
  for (const stray of strays.splice(0).reverse()) stray();
});

/**
 * A fake Mac with a company whose leader runs, plus helpers to add employees, run the leader's commands and start the waiting script as an employee's session would.
 * @param processes - The live stand-in processes of the test.
 * @returns The world.
 */
export async function leaderWorld(
  processes: ReturnType<typeof useLiveProcesses>,
) {
  const fake = makeFakeHome("machine-waiting");
  strays.push(() => fake.remove());
  const terminal = createFakeTerminal(fake);
  const company = realpathSync(fake.makeFolder("acme"));
  fake.trust(company, true);
  fake.linkOffice();
  const claudePath = join(fake.home, "bin-claude");
  writeFileSync(claudePath, "#!/bin/sh\n", { mode: 0o755 });
  const claude = await processes.live();
  const open = async (script: string) => {
    await terminal.open(script);
    terminal.attach([claude.pid]);
  };
  await startLeader({ home: fake.home, folder: company, open, claudePath });
  const db = openList(listFolder(fake.home));
  if (!db) throw new Error("the list does not exist");
  const leader = db.prepare("SELECT * FROM leaders").get() as {
    id: string;
    session_id: string;
  };
  fake.addSession({
    sessionId: leader.session_id,
    cwd: join(company, "leader"),
    pid: claude.pid,
    procStart: claude.procStart,
    name: "acme leader",
  });

  /** The leader's own commands, as its chat runs them. */
  const lead = (args: string[], env: Record<string, string> = {}) =>
    runLead(
      fake.home,
      args,
      { CLAUDE_PID: String(claude.pid), ...FAST, ...env },
      join(company, "leader"),
    );

  /** A running session of the company that the leader has taken over. */
  const addEmployee = async (name: string, folder = company) => {
    const process = await processes.live();
    const sessionId = randomUUID();
    fake.addSession({
      sessionId,
      cwd: folder,
      pid: process.pid,
      procStart: process.procStart,
      name,
      entrypoint: "cli",
    });
    const taken = await lead(["take-over", name]);
    if (taken.code !== 0) throw new Error(taken.stdout);
    return { sessionId, ...process };
  };

  /** Starts the waiting script for a prompt of one session and sends the prompt. */
  const ask = (
    employee: { pid: number },
    payload: object | string,
    env: Record<string, string> = {},
  ) => {
    const hook = startHook(
      fake.home,
      payload,
      { CLAUDE_PID: String(employee.pid), ...FAST, ...env },
      { script: WAIT_SCRIPT, hangLimitMs: Number.POSITIVE_INFINITY },
    );
    const done = hook.finish();
    // A question the test leaves open must not outlive it.
    strays.push(() => hook.kill("SIGKILL"));
    return { hook, done };
  };

  /** Starts the leader's listening command and waits until the list shows it listens; `heard` resolves with what it prints. */
  const listen = async () => {
    // A restarted listening command shows a question that is still undecided and ends; the steady listener starts after that.
    const undecided = db
      .prepare("SELECT 1 FROM questions WHERE state = 'open' AND seen = 1")
      .get();
    if (undecided) await lead(["wait"]);
    const waiting = lead(["wait"]);
    // A listening command the test leaves running must not outlive it.
    strays.push(() => {
      const row = db.prepare("SELECT listener_pid FROM leaders").get() as
        | { listener_pid: number | null }
        | undefined;
      if (!row?.listener_pid) return;
      try {
        process.kill(row.listener_pid, "SIGTERM");
      } catch {
        // It ended with its leader.
      }
    });
    await until(
      () =>
        (
          db.prepare("SELECT listener_pid FROM leaders").get() as {
            listener_pid: number | null;
          }
        ).listener_pid !== null,
      "the leader to listen",
    );
    return { heard: waiting };
  };

  return { fake, db, company, claude, leader, lead, addEmployee, ask, listen };
}
