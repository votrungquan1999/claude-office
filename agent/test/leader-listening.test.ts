import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLeaderHookEntries } from "../setup/hook-entries";
import { leaderScriptPath } from "../setup/install-hooks";
import { derivedFrom } from "./fake-home";
import {
  FAST,
  leaderWorld,
  permissionPayload,
  settlesWithin,
} from "./leader-world";
import { useLiveProcesses } from "./live-process";
import { startHook } from "./run-hook";

type World = Awaited<ReturnType<typeof leaderWorld>>;

/** What a leader's end of turn sends to the hook. */
function stopPayload(world: World, extra: Record<string, unknown> = {}) {
  return {
    hook_event_name: "Stop",
    session_id: world.leader.session_id,
    cwd: world.company,
    stop_hook_active: false,
    ...extra,
  };
}

/** Runs the settings entry for the end of a turn the way Claude Code does: through a shell, with node on the path. */
async function endTurn(
  world: World,
  payload: object | string,
  options: { callerPid?: number; env?: Record<string, string> } = {},
) {
  const { command } = buildLeaderHookEntries({
    script: leaderScriptPath(world.fake.home),
  }).Stop.hooks[0];
  return startHook(
    world.fake.home,
    payload,
    {
      CLAUDE_PID: String(options.callerPid ?? world.claude.pid),
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      ...FAST,
      OFFICE_STOP_WAIT_MS: "300",
      ...options.env,
    },
    { command, hangLimitMs: 60_000 },
  ).finish();
}

describe("a leader cannot end its turn while nobody listens", () => {
  const processes = useLiveProcesses();

  it("is told to start the listening command, in one line with the exact command", async () => {
    // Given a leader whose listening command is not running
    const world = await leaderWorld(processes);

    // When its turn ends
    const result = await endTurn(world, stopPayload(world));

    // Then Claude Code is told to continue, and the reason names the command to run in the background
    expect(result.code).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer.decision).toBe("block");
    expect(answer.reason).toContain("leader-cli/lead.mjs wait");
    expect(answer.reason).toContain("background");
    expect(answer.reason).not.toContain("\n");
  });

  it("is let through while the listening command runs and no question is open", async () => {
    // Given a leader that listens
    const world = await leaderWorld(processes);
    await world.listen();

    // When its turn ends
    const result = await endTurn(world, stopPayload(world));

    // Then nothing is printed and the turn ends
    expect(result).toMatchObject({ code: 0, stdout: "" });
  });

  it("waits for a listening command that starts a second late", async () => {
    // Given a leader whose listening command starts only after the turn has ended
    const world = await leaderWorld(processes);
    const ending = endTurn(world, stopPayload(world), {
      env: { OFFICE_STOP_WAIT_MS: "30000" },
    });
    expect(await settlesWithin(ending, 1000)).toBe(false);

    // When it starts
    await world.listen();

    // Then the turn is let through
    expect(await ending).toMatchObject({ code: 0, stdout: "" });
  });

  it("is told to decide a question that is still open, also after a restart of the listening command showed it", async () => {
    // Given a listening leader with a question it has seen and not decided
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    world.ask(anna, permissionPayload(anna.sessionId, world.company, "make"));
    await listening.heard;
    await world.listen();

    // When its turn ends
    const result = await endTurn(world, stopPayload(world));

    // Then it is refused, with the question's number
    const answer = JSON.parse(result.stdout);
    expect(answer.decision).toBe("block");
    expect(answer.reason).toContain("question 1");
  });

  it.each([
    [
      "a helper that still checks",
      { background_tasks: [{ type: "subagent", status: "running" }] },
      "",
    ],
    [
      "only a command in the background",
      {
        background_tasks: [
          { type: "shell", status: "running", command: "sleep 100" },
        ],
      },
      "block",
    ],
    [
      "a helper that has finished",
      { background_tasks: [{ type: "subagent", status: "completed" }] },
      "block",
    ],
    ["no list of background tasks at all", {}, "block"],
  ])("with an open question and %s", async (_name, extra, decision) => {
    // Given a listening leader with a question it has not decided
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    world.ask(anna, permissionPayload(anna.sessionId, world.company, "make"));
    await listening.heard;
    await world.listen();

    // When its turn ends
    const result = await endTurn(world, stopPayload(world, extra));

    // Then only a running helper lets it wait for its answer
    expect(result.stdout === "" ? "" : JSON.parse(result.stdout).decision).toBe(
      decision,
    );
  });
});

describe("a leader that cannot listen stops trying after three refusals and says so", () => {
  const processes = useLiveProcesses();

  /** The leader's row counters. */
  const counters = (world: World) =>
    world.db
      .prepare(
        "SELECT stop_refusals, stop_problem, last_refusal_at FROM leaders",
      )
      .get() as {
      stop_refusals: number;
      stop_problem: string | null;
      last_refusal_at: number | null;
    };

  it("lets the turn end the third time with a message, and the undecided questions become the owner's without a guess", async () => {
    // Given a leader that never listens and a question of an employee it has not decided
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    world.ask(anna, permissionPayload(anna.sessionId, world.company, "make"));
    await listening.heard;

    // When its turn ends three times in a row
    const first = JSON.parse((await endTurn(world, stopPayload(world))).stdout);
    const second = JSON.parse(
      (await endTurn(world, stopPayload(world))).stdout,
    );
    const third = await endTurn(world, stopPayload(world));

    // Then the first two are refused and the third carries only a message for the chat
    expect([first.decision, second.decision]).toEqual(["block", "block"]);
    const message = JSON.parse(third.stdout);
    expect(message.decision).toBeUndefined();
    expect(message.systemMessage).toContain("stopped trying to listen");
    expect(message.systemMessage).toContain("owner");

    // And the question is the owner's, for the leader's stop, and the next wait says that no guess was given
    const row = world.db.prepare("SELECT * FROM questions").get() as {
      state: string;
      owner_reason: string;
      parts: string;
    };
    expect(row).toMatchObject({
      state: "with_owner",
      owner_reason: "leader_stopped",
    });
    const news = await world.lead(["wait"]);
    expect(news.stdout).toContain("stopped trying to listen");
    expect(news.stdout).toContain("You gave no guess for it");
    expect(news.stdout).not.toContain("Your guess:");
  });

  it("lets a helper's question go to the employee and says so", async () => {
    // Given a leader that heard a helper's question and does not listen any more
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make", {
        agent_id: "helper-1",
      }),
    );
    await listening.heard;

    // When the leader is let go after three refusals
    for (let turn = 0; turn < 3; turn++) {
      await endTurn(world, stopPayload(world));
    }

    // Then the question closes as let go, the employee's own prompt shows, and the leader reads that it shows there
    await asked.done;
    expect(
      world.db.prepare("SELECT closed_reason FROM questions").get(),
    ).toEqual({ closed_reason: "let_go" });
    const news = await world.lead(["wait"]);
    expect(news.stdout).toContain("shows at the employee");
  });

  it("starts counting again when the problem is solved", async () => {
    // Given a leader refused twice
    const world = await leaderWorld(processes);
    await endTurn(world, stopPayload(world));
    await endTurn(world, stopPayload(world));
    expect(counters(world).stop_refusals).toBe(2);

    // When it listens and its turn ends
    await world.listen();
    await endTurn(world, stopPayload(world));

    // Then the count is zero and a later problem gets three new tries
    expect(counters(world)).toMatchObject({
      stop_refusals: 0,
      stop_problem: null,
    });
  });

  it("forgets refusals older than 30 minutes", async () => {
    // Given a leader refused twice, the last time 31 minutes ago
    const world = await leaderWorld(processes);
    world.db
      .prepare(
        "UPDATE leaders SET stop_refusals = 2, last_refusal_at = ?, stop_problem = 'nobody is listening'",
      )
      .run(Date.now() - 31 * 60 * 1000);

    // When its turn ends without a listener
    const result = await endTurn(world, stopPayload(world));

    // Then it is refused again, as the first time
    expect(JSON.parse(result.stdout).decision).toBe("block");
    expect(counters(world).stop_refusals).toBe(1);
  });

  it("gives a leader that was let go three new tries at its next turn", async () => {
    // Given a leader that was let go
    const world = await leaderWorld(processes);
    for (let turn = 0; turn < 3; turn++) {
      await endTurn(world, stopPayload(world));
    }

    // When the owner writes to it and its next turn ends without a listener
    const result = await endTurn(world, stopPayload(world));

    // Then it is refused once more
    expect(JSON.parse(result.stdout).decision).toBe("block");
  });

  it("still guards the leader after /clear gave its chat a new conversation", async () => {
    // Given the same process with another conversation id
    const world = await leaderWorld(processes);
    world.fake.updateSession(world.leader.session_id, {
      sessionId: "cleared-conversation",
    });

    // When its turn ends in the new conversation
    const result = await endTurn(
      world,
      stopPayload(world, { session_id: "cleared-conversation" }),
    );

    // Then it is refused as before
    expect(JSON.parse(result.stdout).decision).toBe("block");
  });

  it.each([
    ["its process was never recorded", true],
    ["it was woken in a new process", false],
  ])(
    "guards the leader from its first turn on when %s",
    async (_name, unrecorded) => {
      // Given a leader whose list entry does not hold the process it runs in
      const world = await leaderWorld(processes);
      let pid = world.claude.pid;
      if (unrecorded) {
        world.db
          .prepare("UPDATE leaders SET pid = NULL, proc_start = ''")
          .run();
      } else {
        const woken = await processes.live();
        await world.claude.kill();
        world.fake.removeSession(world.leader.session_id);
        world.fake.addSession({
          sessionId: world.leader.session_id,
          cwd: `${world.company}/leader`,
          pid: woken.pid,
          procStart: woken.procStart,
          name: "acme leader",
        });
        pid = woken.pid;
      }

      // When a turn ends before the leader ran any command
      const result = await endTurn(world, stopPayload(world), {
        callerPid: pid,
      });

      // Then it is sent back to listen
      expect(result.stdout).toContain('"decision":"block"');
    },
  );

  it("guards it also on the first nine days of a month, when Claude Code writes the start time with two spaces", async () => {
    // Given a leader without a recorded process, and its session file with such a start time
    const world = await leaderWorld(processes);
    world.db.prepare("UPDATE leaders SET pid = NULL, proc_start = ''").run();
    world.fake.updateSession(world.leader.session_id, {
      procStart: world.claude.procStart.replace(" ", "  "),
    });

    // When its first turn ends
    const result = await endTurn(world, stopPayload(world));

    // Then it is sent back to listen
    expect(result.stdout).toContain('"decision":"block"');
  });

  it("says nothing to a session that is not a leader", async () => {
    // Given an employee's session
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");

    // When its turn ends
    const result = await endTurn(
      world,
      stopPayload(world, { session_id: anna.sessionId }),
      { callerPid: anna.pid },
    );

    // Then nothing is printed
    expect(result).toMatchObject({ code: 0, stdout: "" });
  });

  it.each([
    ["the list is not a database", "not a database"],
    ["the input is not JSON", undefined],
  ])("lets the turn end with no output when %s", async (_name, junk) => {
    // Given a leader that does not listen, and a list or an input that cannot be read
    const world = await leaderWorld(processes);
    if (junk === undefined) {
      expect(await endTurn(world, "{{")).toMatchObject({
        code: 0,
        stdout: "",
      });
      return;
    }
    world.db.close();
    writeFileSync(
      join(world.fake.home, ".claude-office", "leader", "leader.db"),
      junk,
    );

    // When its turn ends
    const result = await endTurn(world, stopPayload(world));

    // Then it is let through, without output and with exit 0
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });
});

describe("what the leader was shown comes again when it did not finish with it", () => {
  const processes = useLiveProcesses();

  /** The state of the first question. */
  const seenOf = (world: World) =>
    world.db.prepare("SELECT seen FROM questions WHERE seq = 1").get() as {
      seen: number;
    };

  it("shows a question that is still undecided when the listening command starts again, once", async () => {
    // Given a leader that was shown a question and did not decide it
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const first = await world.listen();
    world.ask(anna, permissionPayload(anna.sessionId, world.company, "make"));
    expect((await first.heard).stdout).toContain("Question 1");

    // When the listening command starts again
    const second = await world.lead(["wait"]);

    // Then the question is printed again, as still undecided, and the third start has nothing new to say
    expect(second.stdout).toContain("Question 1");
    expect(second.stdout).toMatch(/still undecided/i);
    expect(seenOf(world).seen).toBe(2);
    const third = await world.listen();
    expect(await settlesWithin(third.heard, 600)).toBe(false);
  });

  /** Gives the leader a question and a piece of news that its listening command printed, then ends that command. */
  async function shownSomething(world: World) {
    const anna = await world.addEmployee("Anna");
    const first = await world.listen();
    world.ask(anna, permissionPayload(anna.sessionId, world.company, "make"));
    expect((await first.heard).stdout).toContain("Question 1");
    return anna;
  }

  it("shows everything once more, as seen before, to the same process in a new conversation after /clear", async () => {
    // Given a leader that was shown a question and then typed /clear
    const world = await leaderWorld(processes);
    await shownSomething(world);
    world.fake.addTranscript("after-clear", [
      derivedFrom("after-clear", world.leader.session_id),
    ]);
    world.fake.updateSession(world.leader.session_id, {
      sessionId: "after-clear",
    });

    // When it starts listening again in the new conversation
    const again = await world.lead(["wait"], {
      CLAUDE_CODE_SESSION_ID: "after-clear",
    });

    // Then the question comes again, marked as seen before, and stays unfinished for the next restart
    expect(again.stdout).toMatch(/seen before and still undecided/i);
    expect(again.stdout).toContain("Question 1");
    expect(seenOf(world).seen).toBe(1);
  });

  it("shows a question that is still undecided to a new conversation, also when the earlier one was shown it twice", async () => {
    // Given a leader that was shown a question twice, did not decide it and then typed /clear
    const world = await leaderWorld(processes);
    await shownSomething(world);
    await world.lead(["wait"]);
    world.fake.addTranscript("after-clear", [
      derivedFrom("after-clear", world.leader.session_id),
    ]);
    world.fake.updateSession(world.leader.session_id, {
      sessionId: "after-clear",
    });

    // When it starts listening again in the new conversation
    const again = await world.lead(["wait"]);

    // Then the question comes again with its text
    expect(again.stdout).toMatch(/seen before and still undecided/i);
    expect(again.stdout).toContain("| make");
  });

  it("shows everything once more to a leader that was woken in a new process", async () => {
    // Given a leader that was shown a question and whose process then ended
    const world = await leaderWorld(processes);
    await shownSomething(world);
    const woken = await processes.live();
    world.fake.addSession({
      sessionId: world.leader.session_id,
      cwd: `${world.company}/leader`,
      pid: woken.pid,
      procStart: woken.procStart,
      name: "acme leader",
    });
    await world.claude.kill();

    // When the woken leader starts listening
    const again = await world.lead(["wait"], { CLAUDE_PID: String(woken.pid) });

    // Then the question comes again, marked as seen before
    expect(again.stdout).toMatch(/seen before and still undecided/i);
    expect(again.stdout).toContain("Question 1");
  });

  it("tells a leader that a question it was shown is already decided, in one line", async () => {
    // Given a question that was shown to the leader's earlier process and decided since by the owner at the employee
    const world = await leaderWorld(processes);
    await shownSomething(world);
    world.db
      .prepare(
        "UPDATE questions SET state = 'closed', closed_reason = 'settled_at_employee', seen_by_session = 'older'",
      )
      .run();

    // When the leader starts listening
    const again = await world.lead(["wait"]);

    // Then one line says that it is decided, with no need to answer it
    expect(again.stdout).toMatch(
      /Question 1 from Anna, seen before, is already decided/,
    );
    expect(again.stdout).not.toContain("make");
    expect(seenOf(world).seen).toBe(2);
  });

  it("brings news that was shown and not finished with again, after a restart in a new conversation, and only once after that", async () => {
    // Given news that the leader's earlier conversation was shown
    const world = await leaderWorld(processes);
    world.db
      .prepare(
        "INSERT INTO news (id, company_folder, leader_id, kind, text, seen, seen_by_pid, seen_by_proc_start, seen_by_session, created_at) VALUES ('n1', ?, ?, 'closed', 'Question 9 is closed.', 1, ?, '', 'older', 1)",
      )
      .run(world.company, world.leader.id, world.claude.pid);

    // When the leader listens in its present conversation, twice
    const again = await world.lead(["wait"]);
    const newsOf = () =>
      world.db.prepare("SELECT seen FROM news WHERE id = 'n1'").get();
    const afterFirst = newsOf();
    const third = await world.listen();

    // Then the first start shows it again as seen before and keeps it unfinished, and the second start settles it
    expect(again.stdout).toContain("Seen before: Question 9 is closed.");
    expect(afterFirst).toEqual({ seen: 1 });
    expect(await settlesWithin(third.heard, 600)).toBe(false);
    expect(newsOf()).toEqual({ seen: 2 });
  });
});

describe("the leader gets the owner's rules at every wake and can ask for its state at any time", () => {
  const processes = useLiveProcesses();

  /** The file the owner's rules stand in. */
  const rulesFile = (world: World) => join(world.company, "leader", "rules.md");

  it("prints all rules after the news, also a line that was added while the command listened", async () => {
    // Given a listening leader and a rule the owner adds while it listens
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    appendFileSync(
      rulesFile(world),
      "Never push on Fridays.\nTests may run.\n",
    );

    // When a question comes
    world.ask(anna, permissionPayload(anna.sessionId, world.company, "make"));
    const heard = (await listening.heard).stdout;

    // Then every rule is printed after the question
    expect(heard).toContain("- Never push on Fridays.");
    expect(heard).toContain("- Tests may run.");
    expect(heard.indexOf("Question 1")).toBeLessThan(
      heard.indexOf("Never push on Fridays."),
    );
  });

  it("says in one line that there are no rules, and that the file is missing, and still prints the news", async () => {
    // Given a question and first a file without rules, then no file
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    world.ask(anna, permissionPayload(anna.sessionId, world.company, "make"));
    expect((await listening.heard).stdout).toContain(
      "The owner has given no rules yet.",
    );
    rmSync(rulesFile(world));
    world.db.prepare("UPDATE questions SET seen = 0").run();

    // When the leader listens again
    const again = await world.lead(["wait"]);

    // Then it is told the file is missing and still gets the question
    expect(again.stdout).toContain("rules.md is missing");
    expect(again.stdout).toContain("Question 1");
  });

  it("says in one line that rules.md cannot be read, and still prints the news", async () => {
    // Given a question and a rules.md that is a folder, so reading it fails
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    world.ask(anna, permissionPayload(anna.sessionId, world.company, "make"));
    await listening.heard;
    rmSync(rulesFile(world));
    mkdirSync(rulesFile(world));
    world.db.prepare("UPDATE questions SET seen = 0").run();

    // When the leader listens again
    const again = await world.lead(["wait"]);

    // Then it is told the file cannot be read and still gets the question
    expect(again.stdout).toContain("rules.md cannot be read");
    expect(again.stdout).toContain("Question 1");
  });

  it("shows employees, rights, open questions and rules on `lead status`", async () => {
    // Given an employee with an open question, one right off, and a rule
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.db.prepare("UPDATE companies SET right_plans = 0").run();
    appendFileSync(rulesFile(world), "Never push on Fridays.\n");
    const listening = await world.listen();
    world.ask(anna, permissionPayload(anna.sessionId, world.company, "make"));
    await listening.heard;

    // When the leader asks for its state
    const status = await world.lead(["status"]);

    // Then everything it needs is there
    expect(status.code).toBe(0);
    expect(status.stdout).toContain("Anna");
    expect(status.stdout).toMatch(/- plans: off.*not built yet/);
    expect(status.stdout).toContain("- permissions: on");
    expect(status.stdout).toContain("Question 1 from Anna: yours to decide");
    expect(status.stdout).toContain("| make");
    expect(status.stdout).toContain("- Never push on Fridays.");
  });

  it("shows on `lead status` the name an employee has now, which is the one that gives it back", async () => {
    // Given an employee that was renamed after the hand-over
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.fake.updateSession(anna.sessionId, { name: "Invoices" });

    // When the leader asks for its state
    const status = await world.lead(["status"]);

    // Then the present name stands there
    expect(status.stdout).toContain(`- Invoices (${world.company})`);
    expect(status.stdout).not.toContain("Anna");
  });

  it("marks on `lead status` an employee whose window is closed and lists the running ones first", async () => {
    // Given an employee whose window is closed, taken over before one that runs
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    await world.addEmployee("Ben");
    await anna.kill();

    // When the leader asks for its state
    const status = await world.lead(["status"]);

    // Then the running one comes first and the closed one carries the mark
    const lines = status.stdout.split("\n");
    const ben = lines.findIndex((line) => line.includes("- Ben ("));
    const closed = lines.findIndex((line) => line.includes("- Anna ("));
    expect(ben).toBeGreaterThan(-1);
    expect(closed).toBeGreaterThan(ben);
    expect(lines[ben]).not.toContain("not running now");
    expect(lines[closed]).toContain("(not running now)");
  });

  it("counts on `lead status` the employees that do not run in one line when there are more than five", async () => {
    // Given six employees whose windows are closed and one that runs
    const world = await leaderWorld(processes);
    for (const name of ["A1", "A2", "A3", "A4", "A5", "A6"]) {
      const employee = await world.addEmployee(name);
      await employee.kill();
    }
    await world.addEmployee("Ben");

    // When the leader asks for its state
    const status = await world.lead(["status"]);

    // Then only the running one is listed by name and the others are counted
    expect(status.stdout).toContain("- Ben (");
    expect(status.stdout).not.toContain("- A1 (");
    expect(status.stdout).toContain("6 more employees are not running now");
  });

  it("still lists on `lead status` five employees that do not run, each with its mark", async () => {
    // Given five employees whose windows are closed
    const world = await leaderWorld(processes);
    for (const name of ["A1", "A2", "A3", "A4", "A5"]) {
      const employee = await world.addEmployee(name);
      await employee.kill();
    }

    // When the leader asks for its state
    const status = await world.lead(["status"]);

    // Then each one is named with the mark and none is only counted
    for (const name of ["A1", "A2", "A3", "A4", "A5"]) {
      expect(status.stdout).toMatch(
        new RegExp(`- ${name} \\(.*\\) \\(not running now\\)`),
      );
    }
    expect(status.stdout).not.toContain("more employees are not running now");
  });
});
