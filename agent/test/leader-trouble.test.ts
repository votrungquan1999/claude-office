import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { LEADER_DEAF_MS } from "../../leader-cli/questions.mjs";
import { buildLeaderHookEntries } from "../setup/hook-entries";
import { leaderScriptPath } from "../setup/install-hooks";
import { makeConversation } from "./fake-conversation";
import {
  answerWithChangeBeforeWrite,
  choicePayload,
  FAST,
  leaderWorld,
  permissionPayload,
  settlesWithin,
  until,
} from "./leader-world";
import { useLiveProcesses } from "./live-process";
import { startHook } from "./run-hook";

type World = Awaited<ReturnType<typeof leaderWorld>>;

/** Runs the settings entry for permission prompts the way Claude Code does: through a shell, with node on the path unless the test says otherwise. */
function runEntry(
  world: World,
  callerPid: string | undefined,
  payload: object | string,
  options: {
    env?: Record<string, string>;
    holdStdin?: boolean;
    shell?: string;
    path?: string;
  } = {},
) {
  const { command } = buildLeaderHookEntries({
    script: leaderScriptPath(world.fake.home),
  }).PermissionRequest.hooks[0];
  return startHook(
    world.fake.home,
    payload,
    {
      ...(callerPid === undefined ? {} : { CLAUDE_PID: callerPid }),
      PATH: options.path ?? `${dirname(process.execPath)}:/usr/bin:/bin`,
      ...FAST,
      // A script that waits for a leader to start listening runs into the hang limit instead of ending a little later.
      OFFICE_WAIT_GAP_MS: "600000",
      ...options.env,
    },
    {
      command,
      shell: options.shell,
      holdStdin: options.holdStdin,
      // A script that was held would still run at this limit; one that let go is long gone.
      hangLimitMs: 60_000,
    },
  );
}

/** Everything the list holds, so that "nothing was written" can be compared. */
function snapshot(world: World): string {
  return JSON.stringify(
    ["questions", "news", "log", "employees", "leaders", "companies"].map(
      (table) => world.db.prepare(`SELECT * FROM ${table}`).all(),
    ),
  );
}

describe("a prompt the leader must never hold goes to the owner at once, with no output", () => {
  const processes = useLiveProcesses();

  /** Asserts the script ended by itself with 0, printed nothing and wrote nothing to the list. */
  async function expectReleased(
    world: World,
    hook: ReturnType<typeof runEntry>,
  ) {
    const before = snapshot(world);
    const result = await hook.finish();
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(snapshot(world)).toBe(before);
  }

  it.each([
    [
      "a permission mode that refuses instead of asking",
      (id: string, cwd: string) =>
        permissionPayload(id, cwd, "touch x", { permission_mode: "dontAsk" }),
    ],
    [
      "a plan to approve",
      (id: string, cwd: string) => ({
        hook_event_name: "PermissionRequest",
        session_id: id,
        cwd,
        tool_name: "ExitPlanMode",
        tool_input: { plan: "1. do it" },
      }),
    ],
    [
      "a multiple-choice prompt that asks the same question twice",
      (id: string, cwd: string) =>
        choicePayload(id, cwd, [
          { question: "Which one?", options: [{ label: "a" }, { label: "b" }] },
          { question: "Which one?", options: [{ label: "c" }, { label: "d" }] },
        ]),
    ],
    [
      "a form of an outside tool",
      (id: string, cwd: string) => ({
        hook_event_name: "Elicitation",
        session_id: id,
        cwd,
        tool_name: "mcp__form",
      }),
    ],
    [
      "an event the script does not know",
      (id: string, cwd: string) => ({
        hook_event_name: "SomethingNew",
        session_id: id,
        cwd,
        tool_name: "Bash",
      }),
    ],
    [
      "input without a session id",
      (_id: string, cwd: string) => ({
        hook_event_name: "PermissionRequest",
        cwd,
        tool_name: "Bash",
        tool_input: { command: "ls" },
      }),
    ],
    [
      "input without an event name",
      (id: string, cwd: string) => ({
        session_id: id,
        cwd,
        tool_name: "Bash",
        tool_input: { command: "ls" },
      }),
    ],
    [
      "input without a tool name",
      (id: string, cwd: string) => ({
        hook_event_name: "PermissionRequest",
        session_id: id,
        cwd,
        tool_input: { command: "ls" },
      }),
    ],
    ["input that is empty", () => ""],
    ["input that is not JSON", () => "{not json"],
    ["input that is JSON but not an object", () => "42"],
    [
      "input larger than 2 MB",
      (id: string, cwd: string) =>
        permissionPayload(id, cwd, "x".repeat(2 * 1024 * 1024 + 10)),
    ],
  ])("for %s", async (_name, makePayload) => {
    // Given a listening leader and its employee
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    await world.listen();

    // When the employee's prompt is one the script must not hold
    const hook = runEntry(
      world,
      String(anna.pid),
      makePayload(anna.sessionId, world.company),
    );

    // Then nothing is printed and nothing is written
    await expectReleased(world, hook);
  });

  it("when stdin is never closed", async () => {
    // Given a listening leader and its employee
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    await world.listen();

    // When the prompt's input is started but never closed
    const hook = runEntry(world, String(anna.pid), "", { holdStdin: true });

    // Then the script gives up after about three seconds, silently
    const result = await hook.finish();
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.wallMs).toBeGreaterThan(2500);
  });
});

describe("a prompt in any mode that still asks is held for the leader", () => {
  const processes = useLiveProcesses();

  it.each(["default", "acceptEdits", "plan", "bypassPermissions", "newMode"])(
    "in the mode %s",
    async (mode) => {
      // Given a listening leader and its employee
      const world = await leaderWorld(processes);
      const anna = await world.addEmployee("Anna");
      const listening = await world.listen();

      // When the employee's prompt comes in that mode
      const asked = world.ask(
        anna,
        permissionPayload(anna.sessionId, world.company, "make deploy", {
          permission_mode: mode,
        }),
      );

      // Then the leader hears it and the script keeps holding it
      expect((await listening.heard).stdout).toContain("make deploy");
      expect(await settlesWithin(asked.done, 300)).toBe(false);
    },
  );
});

describe("when the Mac cannot support a held prompt, the owner gets it at once, with no output", () => {
  const processes = useLiveProcesses();

  /** Asserts the script ended by itself with 0, printed nothing and wrote nothing to the list. */
  async function expectReleased(
    world: World,
    hook: ReturnType<typeof runEntry>,
  ) {
    const before = snapshot(world);
    const result = await hook.finish();
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(snapshot(world)).toBe(before);
  }

  /** A listening leader and its employee, ready to ask. */
  async function ready() {
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    await world.listen();
    const payload = permissionPayload(anna.sessionId, world.company);
    return { world, anna, payload };
  }

  it("without the process number of the session", async () => {
    const { world, payload } = await ready();
    await expectReleased(world, runEntry(world, undefined, payload));
  });

  it("with a process number that is not a number", async () => {
    const { world, payload } = await ready();
    await expectReleased(world, runEntry(world, "abc", payload));
  });

  it("when the session's own file is missing", async () => {
    const { world, anna, payload } = await ready();
    world.fake.removeSession(anna.sessionId);
    await expectReleased(world, runEntry(world, String(anna.pid), payload));
  });

  it("when the session's file names another process start", async () => {
    const { world, anna, payload } = await ready();
    world.fake.updateSession(anna.sessionId, {
      procStart: "Thu Jan  1 00:00:00 1970",
    });
    await expectReleased(world, runEntry(world, String(anna.pid), payload));
  });

  it("when the list is not a database", async () => {
    const { world, anna, payload } = await ready();
    const file = join(world.fake.home, ".claude-office", "leader", "leader.db");
    writeFileSync(file, "this is not a database");
    const result = await runEntry(world, String(anna.pid), payload).finish();
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  it("when the list is of a newer version than the script knows", async () => {
    const { world, anna, payload } = await ready();
    world.db.exec("PRAGMA user_version = 99");
    const result = await runEntry(world, String(anna.pid), payload).finish();
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  it("when another program keeps the list locked", async () => {
    const { world, anna, payload } = await ready();
    const file = join(world.fake.home, ".claude-office", "leader", "leader.db");
    const other = new DatabaseSync(file);
    other.exec("BEGIN EXCLUSIVE");
    try {
      const result = await runEntry(world, String(anna.pid), payload).finish();
      expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
    } finally {
      other.exec("ROLLBACK");
      other.close();
    }
    expect(
      world.db.prepare("SELECT COUNT(*) AS n FROM questions").get(),
    ).toEqual({ n: 0 });
  });

  it("when the leader sits at a prompt of its own", async () => {
    const { world, anna, payload } = await ready();
    world.fake.updateSession(world.leader.session_id, { status: "waiting" });
    await expectReleased(world, runEntry(world, String(anna.pid), payload));
  });

  it("when the leader runs but neither listens nor works", async () => {
    // Given a leader whose listening command has ended and whose session is idle
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.fake.updateSession(world.leader.session_id, { status: "idle" });
    const payload = permissionPayload(anna.sessionId, world.company);

    // When the employee asks, and the script waits only a moment for a listener
    const hook = runEntry(world, String(anna.pid), payload, {
      env: { OFFICE_WAIT_GAP_MS: "300" },
    });

    // Then the prompt is released
    await expectReleased(world, hook);
  });

  /** Puts 30 open questions into the list, all held by one script. */
  function hold30(
    world: World,
    anna: { sessionId: string; pid: number; procStart: string },
    script: { pid: number; procStart: string },
  ) {
    const insert = world.db.prepare(
      `INSERT INTO questions (id, seq, company_folder, leader_id, employee_session_id, employee_name, employee_pid, employee_proc_start, kind, tool_name, cwd, payload, hook_pid, hook_proc_start, state, parts, seen, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, 'Anna', ?, ?, 'permission', 'Bash', ?, '{}', ?, ?, 'open', '[]', 1, ?, ?)`,
    );
    for (let seq = 1; seq <= 30; seq++) {
      insert.run(
        `held-${seq}`,
        seq,
        world.company,
        world.leader.id,
        anna.sessionId,
        anna.pid,
        anna.procStart,
        world.company,
        script.pid,
        script.procStart,
        Date.now(),
        Date.now() + 1e9,
      );
    }
  }

  it("when 30 questions are already held on the Mac, so the 31st writes nothing", async () => {
    // Given 30 questions whose scripts are alive
    const { world, anna, payload } = await ready();
    hold30(world, anna, await processes.live());

    // When one more prompt comes
    const hook = runEntry(world, String(anna.pid), payload);

    // Then it is released and no 31st question is written
    const result = await hook.finish();
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(
      world.db.prepare("SELECT COUNT(*) AS n FROM questions").get(),
    ).toEqual({ n: 30 });
  });

  it("but not when the scripts of those 30 have ended: then the next prompt is held", async () => {
    // Given a busy leader without a listening command, which would clear the list, and 30 questions whose scripts are gone
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.fake.updateSession(world.leader.session_id, { status: "busy" });
    hold30(world, anna, await processes.dead());

    // When one more prompt comes
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company),
    );

    // Then it is held
    await until(
      () =>
        world.db.prepare("SELECT 1 FROM questions WHERE seq = 31").get() !==
        undefined,
      "the question to be stored",
    );
    expect(await settlesWithin(asked.done, 300)).toBe(false);
  });

  it("when node is not on the path", async () => {
    const { world, anna, payload } = await ready();
    const empty = join(world.fake.home, "no-node");
    mkdirSync(empty);
    await expectReleased(
      world,
      runEntry(world, String(anna.pid), payload, {
        path: empty,
        shell: "/bin/sh",
      }),
    );
  });

  it("when node has no built-in database", async () => {
    const { world, anna, payload } = await ready();
    await expectReleased(
      world,
      runEntry(world, String(anna.pid), payload, {
        env: { NODE_OPTIONS: "--no-experimental-sqlite" },
      }),
    );
  });
});

describe("a question the leader has not decided in time becomes the owner's and the leader is told", () => {
  const processes = useLiveProcesses();

  /** One row of the question, as the list holds it. */
  const rowOf = (world: World, seq: number) =>
    world.db.prepare("SELECT * FROM questions WHERE seq = ?").get(seq) as {
      state: string;
      owner_reason: string | null;
      closed_reason: string | null;
      level: string;
    };

  it("after 10 minutes: it stays held, the leader reads the news with a place for its guess, and an answer without the owner's words or a rule is refused", async () => {
    // Given a question the leader has heard and not answered
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make deploy"),
    );
    await listening.heard;

    // When its 10 minutes are over
    world.db
      .prepare("UPDATE questions SET think_until = ?")
      .run(Date.now() - 1000);
    await until(
      () => rowOf(world, 1).state === "with_owner",
      "the question to become the owner's",
    );

    // Then it is the owner's for the time reason, and its script keeps holding it
    expect(rowOf(world, 1)).toMatchObject({
      state: "with_owner",
      owner_reason: "ten_minutes",
    });
    expect(await settlesWithin(asked.done, 500)).toBe(false);
    expect(asked.hook.stdoutSoFar()).toBe("");

    // And the leader's next wait tells it which question it is, who asks, and how to add its guess
    const news = await world.lead(["wait"]);
    expect(news.code).toBe(0);
    expect(news.stdout).toContain("Question 1");
    expect(news.stdout).toContain("Anna");
    expect(news.stdout).toContain("the owner's now");
    expect(news.stdout).toContain("make deploy");
    expect(news.stdout).toContain("leave 1");
    expect(news.stdout).toContain("already allowed it there, ignore this");
    const again = await world.lead(["wait"], { OFFICE_WAIT_POLL_MS: "50" });
    expect(again.stdout).not.toContain("Question 1");

    // And a decision of the leader's own is refused, with the time
    const refused = await world.lead([
      "answer",
      "1",
      "yes",
      "--why",
      "looks fine",
      "--level",
      "not_severe",
      "--sure",
      "95",
    ]);
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain("the owner's since");
    expect(refused.stdout).toContain("words or a rule");
    expect(rowOf(world, 1).state).toBe("with_owner");

    // And the owner's words still get through
    const owned = await world.lead([
      "answer",
      "1",
      "yes",
      "--why",
      "the owner said so",
      "--level",
      "medium",
      "--sure",
      "90",
      "--owner",
      "yes, deploy it",
      "--where",
      "chat",
    ]);
    expect(owned.code).toBe(0);
    expect((await asked.done).stdout).toContain('"behavior":"allow"');
  });

  it("when the leader stops hearing for 30 seconds: the question is the owner's for that reason and the leader is told", async () => {
    // Given a question the leader has heard, after which its listening command ended and it does not work on
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make deploy"),
      { OFFICE_WAIT_DEAF_MS: "300", OFFICE_WAIT_READY_MS: "50" },
    );
    await listening.heard;

    // When the leader neither listens nor works for longer than the allowed time
    await until(
      () => rowOf(world, 1).state === "with_owner",
      "the question to become the owner's",
    );

    // Then it is the owner's for that reason, still held, and the leader reads why
    expect(rowOf(world, 1).owner_reason).toBe("leader_stopped");
    expect(await settlesWithin(asked.done, 300)).toBe(false);
    const news = await world.lead(["wait"]);
    expect(news.stdout).toContain("you were not listening");
  });

  it("does not tell the leader about it any more once the owner has answered at the employee", async () => {
    // Given a question that became the owner's while the leader did not hear, so the leader has not read that yet
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const conversation = makeConversation(join(world.fake.home, "anna.jsonl"));
    const listening = await world.listen();
    const call = conversation.call("Bash", { command: "make deploy" });
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make deploy", {
        transcript_path: conversation.path,
      }),
      { OFFICE_WAIT_DEAF_MS: "300", OFFICE_WAIT_READY_MS: "50" },
    );
    await listening.heard;
    await until(
      () => rowOf(world, 1).state === "with_owner",
      "the question to become the owner's",
    );

    // When the owner answers at the employee and the leader listens again
    conversation.result(call);
    await asked.done;
    const again = await world.listen();

    // Then the leader has nothing to tell the owner about that question
    expect(rowOf(world, 1).closed_reason).toBe("settled_at_employee");
    expect(await settlesWithin(again.heard, 600)).toBe(false);

    // And its next command says that the question is over
    const rights = await world.lead(["rights"]);
    expect(rights.stdout).toContain(
      "Question 1 from Anna was settled at the employee: no longer open",
    );
  });

  it("does not hand a question to the owner while the leader listens, however long it takes", async () => {
    // Given a leader that keeps listening and a question it has not decided
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make deploy"),
      { OFFICE_WAIT_DEAF_MS: "1000", OFFICE_WAIT_READY_MS: "50" },
    );
    // The leader is at work until its next listening command runs, however long a busy Mac takes to start that
    world.fake.updateSession(world.leader.session_id, { status: "busy" });
    await listening.heard;
    const second = await world.listen();
    world.fake.updateSession(world.leader.session_id, { status: "idle" });

    // When more than the allowed deaf time passes
    await new Promise((resolve) => setTimeout(resolve, 2500));

    // Then the question is still the leader's
    expect(rowOf(world, 1).state).toBe("open");
    expect(await settlesWithin(second.heard, 10)).toBe(false);
  });

  it.each([
    [
      "10 minutes",
      { OFFICE_WAIT_DEAF_MS: "999999" },
      true,
      "was not decided in 10 minutes",
    ],
    [
      "the leader not hearing",
      { OFFICE_WAIT_DEAF_MS: "300", OFFICE_WAIT_READY_MS: "50" },
      false,
      "came while you were not listening",
    ],
  ])(
    "a helper's question after %s goes to the employee's own prompt and the chat cannot answer it",
    async (_name, env, expires, wording) => {
      // Given a question of an employee's helper that the leader has heard and not decided
      const world = await leaderWorld(processes);
      const anna = await world.addEmployee("Anna");
      const listening = await world.listen();
      const asked = world.ask(
        anna,
        permissionPayload(anna.sessionId, world.company, "make deploy", {
          agent_id: "helper-1",
        }),
        env,
      );
      await listening.heard;

      // When its time is over, or the leader stops hearing
      if (expires) {
        world.db
          .prepare("UPDATE questions SET think_until = ?")
          .run(Date.now() - 1000);
      }

      // Then the script ends without output so the normal prompt shows
      const done = await asked.done;
      expect(done).toMatchObject({ code: 0, stdout: "", stderr: "" });
      expect(rowOf(world, 1)).toMatchObject({
        state: "closed",
        closed_reason: "let_go",
      });

      // And the news says to answer it there and offers no answer here
      const news = await world.lead(["wait"]);
      expect(news.stdout).toContain(wording);
      expect(news.stdout).toContain("so it now shows at the employee");
      expect(news.stdout).toContain("answer it there");
      expect(news.stdout).not.toContain("the owner's now");
      expect(news.stdout).not.toContain("leave 1");

      // And a late leave, answer or show-at-employee is refused with where it shows
      const leave = await world.lead([
        "leave",
        "1",
        "--level",
        "severe",
        "--guess",
        "fine",
      ]);
      const answer = await world.lead([
        "answer",
        "1",
        "yes",
        "--why",
        "ok",
        "--level",
        "not_severe",
        "--sure",
        "95",
      ]);
      const show = await world.lead(["show-at-employee", "1"]);
      for (const reply of [leave, answer, show]) {
        expect(reply.code).toBe(1);
        expect(reply.stdout).toContain("shows at the employee since");
      }
    },
  );

  it("keeps a helper's question that the leader left to the owner, also after the time is over", async () => {
    // Given a helper's question that the leader left to the owner
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make deploy", {
        agent_id: "helper-1",
      }),
    );
    await listening.heard;
    const left = await world.lead([
      "leave",
      "1",
      "--level",
      "severe",
      "--guess",
      "probably fine",
    ]);
    expect(left.code).toBe(0);

    // When its time is over
    world.db
      .prepare("UPDATE questions SET think_until = ?")
      .run(Date.now() - 1000);
    await new Promise((resolve) => setTimeout(resolve, 600));

    // Then it is still held, with the owner, for the reason it was left
    expect(rowOf(world, 1)).toMatchObject({
      state: "with_owner",
      owner_reason: "left",
    });
    expect(await settlesWithin(asked.done, 100)).toBe(false);
  });

  it("is found by the leader's commands when its script was killed", async () => {
    // Given a question the leader has heard
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make deploy"),
    );
    await listening.heard;

    // When its script is killed so nothing can close it
    asked.hook.kill("SIGKILL");
    await asked.done;
    expect(rowOf(world, 1).state).toBe("open");

    // Then the leader's next command closes it and says so
    const news = await world.lead(["wait"]);
    expect(rowOf(world, 1)).toMatchObject({
      state: "closed",
      closed_reason: "script_killed",
    });
    expect(news.stdout).toContain("Question 1");
    expect(news.stdout).toContain("closed");
  });
});

describe("a question ends quietly when its employee or its leader goes away", () => {
  const processes = useLiveProcesses();

  const rowOf = (world: World, seq: number) =>
    world.db.prepare("SELECT * FROM questions WHERE seq = ?").get(seq) as {
      state: string;
      closed_reason: string | null;
      call_ids: string | null;
    };

  /** A leader that has heard the employee's question, whose call is in the employee's conversation file. */
  async function heardQuestion(env: Record<string, string> = {}) {
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const conversation = makeConversation(join(world.fake.home, "anna.jsonl"));
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make deploy", {
        transcript_path: conversation.path,
      }),
      env,
    );
    const call = conversation.call("Bash", { command: "make deploy" });
    await listening.heard;
    return { world, anna, asked, conversation, call };
  }

  it("when the employee's process ends: the question is closed, the script prints nothing, the leader reads it once", async () => {
    const { world, anna, asked } = await heardQuestion();

    // When the employee goes away
    await anna.kill();

    // Then the script ends without output and the question says why
    expect(await asked.done).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(rowOf(world, 1)).toMatchObject({
      state: "closed",
      closed_reason: "employee_gone",
    });
    const news = await world.lead(["wait"]);
    expect(news.stdout).toContain("Anna");
    expect(news.stdout).toContain("the employee went away");
    // And a late answer is refused with that reason
    const late = await world.lead([
      "answer",
      "1",
      "yes",
      "--why",
      "ok",
      "--level",
      "not_severe",
      "--sure",
      "95",
    ]);
    expect(late.code).toBe(1);
    expect(late.stdout).toContain("the employee went away");
  });

  it("also tells a leader that only read that the question had become the owner's", async () => {
    // Given a question that came while the leader was at work and became the owner's before the leader listened
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.fake.updateSession(world.leader.session_id, { status: "busy" });
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make deploy"),
    );
    await until(
      () => rowOf(world, 1) !== undefined,
      "the question to be stored",
    );
    world.db
      .prepare("UPDATE questions SET think_until = ?")
      .run(Date.now() - 1000);
    await until(
      () => rowOf(world, 1).state === "with_owner",
      "the question to become the owner's",
    );
    const read = await world.lead(["wait"]);
    expect(read.stdout).toContain("the owner's now");

    // When the employee goes away
    await anna.kill();
    await asked.done;

    // Then the leader hears that what it told the owner about is over
    const next = world.lead(["wait"]);
    expect(await settlesWithin(next, 10_000)).toBe(true);
    expect((await next).stdout).toContain("the employee went away");
  });

  it("when the employee starts another conversation in the same window", async () => {
    const { world, anna, asked } = await heardQuestion();
    world.fake.updateSession(anna.sessionId, { sessionId: randomUUID() });

    expect(await asked.done).toMatchObject({ code: 0, stdout: "" });
    expect(rowOf(world, 1)).toMatchObject({
      state: "closed",
      closed_reason: "conversation_changed",
    });
  });

  it("when the time in the settings runs out and the employee is still there", async () => {
    const { world, asked } = await heardQuestion();
    asked.hook.kill("SIGTERM");

    expect(await asked.done).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(rowOf(world, 1)).toMatchObject({
      state: "closed",
      closed_reason: "time_ran_out",
    });

    // And the leader sends the owner to the employee, where the prompt may still be open
    const news = await world.lead(["wait"]);
    expect(news.stdout).toContain("The prompt may still be open");
    expect(news.stdout).not.toContain("say that it is gone");
    const late = await world.lead([
      "answer",
      "1",
      "yes",
      "--why",
      "ok",
      "--level",
      "not_severe",
      "--sure",
      "95",
    ]);
    expect(late.code).toBe(1);
    expect(late.stdout).toContain("The prompt may still be open");
  });

  it("when the owner presses Esc: the script is stopped and the result follows, so it was settled at the employee", async () => {
    // Given a question the leader has heard
    const { world, asked, conversation, call } = await heardQuestion();

    // When Claude Code stops the script and writes the result a moment later
    asked.hook.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 200));
    conversation.result(call);

    // Then the record says settled at the employee, and the leader hears nothing of an open prompt
    expect(await asked.done).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(rowOf(world, 1).closed_reason).toBe("settled_at_employee");
    const late = await world.lead([
      "leave",
      "1",
      "--level",
      "medium",
      "--guess",
      "probably fine",
    ]);
    expect(late.code).toBe(1);
    expect(late.stdout).toContain("pressed Esc");
    expect(late.stdout).not.toContain("still");
  });

  it("when its window closes: the signal comes, but the employee is gone", async () => {
    const { world, anna, asked } = await heardQuestion({
      OFFICE_WAIT_POLL_MS: "60000",
    });
    await anna.kill();
    asked.hook.kill("SIGHUP");

    expect(await asked.done).toMatchObject({ code: 0, stdout: "", stderr: "" });
    expect(rowOf(world, 1)).toMatchObject({
      state: "closed",
      closed_reason: "employee_gone",
    });
  });

  it("when its script was killed and the owner settled it there: the leader's next command records that", async () => {
    // Given a question the leader has heard, whose call the script has found
    const { world, asked, conversation, call } = await heardQuestion();
    await until(
      () => rowOf(world, 1).call_ids !== null,
      "the call to be found",
    );

    // When the script is killed and the result is written
    asked.hook.kill("SIGKILL");
    await asked.done;
    conversation.result(call);
    const late = await world.lead([
      "leave",
      "1",
      "--level",
      "medium",
      "--guess",
      "probably fine",
    ]);

    // Then the question was settled at the employee, not left open there
    expect(rowOf(world, 1).closed_reason).toBe("settled_at_employee");
    expect(late.code).toBe(1);
    expect(late.stdout).toContain("closed at the employee, not by you");
  });

  it("when the leader closes: every question of it is closed at once, also one the leader left to the owner", async () => {
    // Given two employees with one open question and one left to the owner
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const bob = await world.addEmployee("Bob");
    const first = await world.listen();
    const annaAsks = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "git push origin main"),
    );
    await first.heard;
    await world.lead([
      "leave",
      "1",
      "--level",
      "severe",
      "--guess",
      "probably fine",
    ]);
    const second = await world.listen();
    const bobAsks = world.ask(
      bob,
      permissionPayload(bob.sessionId, world.company, "make deploy"),
    );
    await second.heard;

    // When the leader's process ends
    await world.claude.kill();

    // Then both scripts end without output and both questions are closed
    for (const asked of [annaAsks, bobAsks]) {
      expect(await asked.done).toMatchObject({
        code: 0,
        stdout: "",
        stderr: "",
      });
    }
    expect(rowOf(world, 1).closed_reason).toBe("leader_gone");
    expect(rowOf(world, 2).closed_reason).toBe("leader_gone");
  });

  it("when the leader is woken in a new process, the question stays held", async () => {
    // Given a held question and the leader's conversation running in a second process
    const { world, asked } = await heardQuestion();
    const woken = await processes.live();
    world.fake.addSession({
      sessionId: world.leader.session_id,
      cwd: `${world.company}/leader`,
      pid: woken.pid,
      procStart: woken.procStart,
      name: "acme leader",
      status: "busy",
    });

    // When the old process ends
    await world.claude.kill();
    await until(
      () =>
        (
          world.db.prepare("SELECT pid FROM leaders").get() as {
            pid: number;
          }
        ).pid === woken.pid,
      "the leader's row to follow the new process",
    );

    // Then the question is still held for the leader in its new process
    expect(await settlesWithin(asked.done, 300)).toBe(false);
    expect(rowOf(world, 1).state).toBe("open");
  });

  it("when the list cannot be reached for many rounds: the script ends silently", async () => {
    // Given a held question
    const { world, asked } = await heardQuestion();

    // When the list stops answering (its table is gone for every round)
    world.db.exec("ALTER TABLE questions RENAME TO questions_away");

    // Then the script gives up without output
    expect(await asked.done).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });
});

describe("an answer that does not fit the question is refused and the question stays open", () => {
  const processes = useLiveProcesses();
  const rest = ["--why", "ok", "--level", "not_severe", "--sure", "95"];

  /** A prompt with two questions and a permission prompt, both heard by the leader. */
  async function twoQuestions() {
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const bob = await world.addEmployee("Bob");
    const listening = await world.listen();
    const choice = world.ask(
      anna,
      choicePayload(anna.sessionId, world.company, [
        {
          question: "Which color?",
          options: [{ label: "Red" }, { label: "Blue" }],
        },
        {
          question: "Which size?",
          options: [{ label: "Small" }, { label: "Large" }],
        },
      ]),
    );
    await listening.heard;
    const second = await world.listen();
    const permission = world.ask(
      bob,
      permissionPayload(bob.sessionId, world.company, "make test"),
    );
    await second.heard;
    return { world, choice, permission };
  }

  it.each([
    ["a yes to a multiple-choice question", 1, ["yes"], "asks for a choice"],
    ["a choice for a permission", 2, ["choose", "Red"], "is a permission"],
    ["too few picks", 1, ["choose", "Red"], "exactly one pick for each"],
    [
      "too many picks",
      1,
      ["choose", "Red", "Small", "Large"],
      "exactly one pick for each",
    ],
    ["an empty pick", 1, ["choose", "Red", ""], "empty"],
    ["a no without words for the employee", 2, ["no"], "A no needs"],
  ])("for %s", async (_name, seq, words, text) => {
    // Given a leader that has heard a two-question prompt and a permission prompt
    const { world, choice, permission } = await twoQuestions();

    // When it answers in a way that does not fit
    const reply = await world.lead(["answer", String(seq), ...words, ...rest]);

    // Then it is refused with the reason, nothing is stored and both scripts still wait
    expect(reply.code).toBe(1);
    expect(reply.stdout).toContain(text);
    expect(
      world.db
        .prepare("SELECT state, answer_json FROM questions ORDER BY seq")
        .all(),
    ).toEqual([
      { state: "open", answer_json: null },
      { state: "open", answer_json: null },
    ]);
    expect(await settlesWithin(choice.done, 300)).toBe(false);
    expect(await settlesWithin(permission.done, 10)).toBe(false);
  });

  it("takes a pick that is not an option as the leader's own text and says so", async () => {
    // Given a prompt of two questions
    const { world, choice } = await twoQuestions();

    // When one pick is an option and the other is the leader's own words
    const reply = await world.lead([
      "answer",
      "1",
      "choose",
      "Red",
      "Medium, please",
      ...rest,
    ]);

    // Then it is handed in and the reply names the pick taken as own text
    expect(reply.code).toBe(0);
    expect(reply.stdout).toContain("taken as your own text");
    expect((await choice.done).stdout).toContain("Medium, please");
  });
});

describe("the two limits that decide when a question becomes the owner's", () => {
  const processes = useLiveProcesses();

  it("gives a freshly stored question exactly ten minutes before it is the owner's", async () => {
    // Given a listening leader and its employee
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();

    // When the employee's prompt is stored
    world.ask(anna, permissionPayload(anna.sessionId, world.company, "make"));
    await listening.heard;

    // Then the leader may decide it for ten minutes from the moment it was stored
    const row = world.db
      .prepare("SELECT think_until, created_at FROM questions")
      .get() as { think_until: number; created_at: number };
    expect(row.think_until - row.created_at).toBe(600_000);
  });

  it("lets the leader be deaf for 30 seconds before its questions are the owner's", () => {
    // Given the one place the script reads the limit from
    // Then it is 30 seconds
    expect(LEADER_DEAF_MS).toBe(30_000);
  });
});

describe("a held question whose list file is taken away", () => {
  const processes = useLiveProcesses();

  it.each([
    [
      "deleted",
      (file: string) => {
        rmSync(file);
      },
    ],
    [
      "moved",
      (file: string) => {
        renameSync(file, `${file}.moved`);
      },
    ],
    [
      "replaced by another file",
      (file: string) => {
        copyFileSync(file, `${file}.copy`);
        renameSync(`${file}.copy`, file);
      },
    ],
  ])(
    "is let go to the employee's own prompt when the list is %s",
    async (_name, takeAway) => {
      // Given a question that the script holds
      const world = await leaderWorld(processes);
      const anna = await world.addEmployee("Anna");
      const listening = await world.listen();
      const asked = world.ask(
        anna,
        permissionPayload(anna.sessionId, world.company, "make"),
      );
      await listening.heard;
      expect(await settlesWithin(asked.done, 300)).toBe(false);

      // When the list file is taken away
      takeAway(join(world.fake.home, ".claude-office", "leader", "leader.db"));

      // Then the script lets go at its next look, with no output
      const result = await asked.done;
      expect(result).toMatchObject({ code: 0, stdout: "" });
    },
  );
});

describe("the leader's answer written just as its ten minutes end", () => {
  const processes = useLiveProcesses();

  it("is not stored when the time ran out between the reading and the writing", async () => {
    // Given a held question, and an answer of the leader whose ten minutes end just before it is written
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make"),
    );
    await listening.heard;

    // When the leader answers
    const reply = await answerWithChangeBeforeWrite(
      world,
      [
        "1",
        "yes",
        "--why",
        "it is safe",
        "--level",
        "not_severe",
        "--sure",
        "90",
      ],
      () =>
        world.db
          .prepare("UPDATE questions SET think_until = ?")
          .run(Date.now() - 60_000),
    );

    // Then the answer is refused and the question is not decided by the leader
    expect(reply.code).toBe(1);
    expect(reply.text).toContain("changed while you answered");
    expect(
      world.db.prepare("SELECT answer_json, decided_by FROM questions").get(),
    ).toEqual({ answer_json: null, decided_by: null });
    expect(await settlesWithin(asked.done, 300)).toBe(false);
  });
});
