import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { leaderHireMessage } from "@/shared/leader-hire.mjs";
import { parsePermissionOutput } from "./claude-contract";
import { leaderWorld, permissionPayload, settlesWithin } from "./leader-world";
import { useLiveProcesses } from "./live-process";

type World = Awaited<ReturnType<typeof leaderWorld>>;

/** Writes the file the office program keeps for the leader, as it does. */
function writeOfficeStatus(
  world: World,
  sessions: Record<string, object>,
  writtenAt = Date.now(),
) {
  const dir = join(world.fake.home, ".claude-office");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "office-status.json"),
    JSON.stringify({ writtenAt, sessions }),
  );
}

/** A plan of the kind Claude Code sends to the hook. */
function planPayload(sessionId: string, cwd: string, plan: string) {
  return {
    hook_event_name: "PermissionRequest",
    session_id: sessionId,
    cwd,
    tool_name: "ExitPlanMode",
    tool_input: { plan },
  };
}

/** A form of a connected tool, as Claude Code sends it to the hook. */
function formPayload(sessionId: string, cwd: string) {
  return {
    hook_event_name: "Elicitation",
    session_id: sessionId,
    cwd,
    mcp_server_name: "formbox",
    message: "Which word belongs to ticket 7?",
    mode: "form",
    requested_schema: {
      type: "object",
      properties: { word: { type: "string", title: "Word" } },
      required: ["word"],
    },
  };
}

describe("the leader sees the office", () => {
  const processes = useLiveProcesses();

  it("shows each employee as the office does, with its address and the end of its last message", async () => {
    // Given an employee that the office shows in Review, with a socket to write to
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.fake.updateSession(anna.sessionId, {
      messagingSocketPath: "/tmp/anna.sock",
    });
    writeOfficeStatus(world, {
      [anna.sessionId]: {
        state: "review",
        stateSince: Date.now() - 5 * 60_000,
        lastTurnEndedAt: Date.now() - 5 * 60_000,
        lastMessage: "The migration is done and the tests pass.",
      },
    });

    // When the leader asks for its state
    const status = await world.lead(["status"]);

    // Then the office's room, the address and the message are there
    expect(status.code).toBe(0);
    expect(status.stdout).toContain("Office: Review since");
    expect(status.stdout).toContain("to: uds:/tmp/anna.sock");
    expect(status.stdout).toContain(
      '"The migration is done and the tests pass."',
    );
  });
});

describe("a long last message", () => {
  const processes = useLiveProcesses();

  it("is shown in the status by its last 1,000 characters, and whole by show", async () => {
    // Given an employee whose last message is longer than that
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const end = `${"word ".repeat(198)}THE END.`.padStart(1000, "-");
    writeOfficeStatus(world, {
      [anna.sessionId]: {
        state: "idle",
        stateSince: Date.now(),
        lastTurnEndedAt: Date.now(),
        lastMessage: `THE START. ${end}`,
      },
    });

    // When the leader asks for its state and then for that employee
    const status = await world.lead(["status"]);
    const show = await world.lead(["show", "Anna"]);

    // Then the status has the end and names the command that gives the whole
    expect(status.stdout).toContain(`"${end}"`);
    expect(status.stdout).toContain('"show Anna" gives the whole');
    expect(show.stdout).toContain(`THE START. ${end}`);
  });
});

describe("the leader hears that an employee finished a turn", () => {
  const processes = useLiveProcesses();

  it("reports a finished turn once, with what the employee said, also while a background command still runs, and not while a helper does", async () => {
    // Given three employees whose turn ended: one with nothing left running, one with a background command and one with a helper
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const ben = await world.addEmployee("Ben");
    const cara = await world.addEmployee("Cara");
    world.db.prepare("UPDATE employees SET reported_stop_at = 0").run();
    const endedAt = Date.now() - 20_000;
    writeOfficeStatus(world, {
      [anna.sessionId]: {
        state: "idle",
        stateSince: endedAt,
        lastTurnEndedAt: endedAt,
        lastMessage: "Pushed the branch. Shall I open the pull request?",
      },
      [ben.sessionId]: {
        state: "working",
        stateSince: endedAt,
        lastTurnEndedAt: endedAt,
        lastMessage: "Still going",
      },
      [cara.sessionId]: {
        state: "working",
        stateSince: endedAt,
        lastTurnEndedAt: endedAt,
        onlyCommandsRun: true,
        lastMessage: "Listening for the reply. Which port do you want?",
      },
    });

    // When the leader listens
    const heard = await world.lead(["wait"]);

    // Then it hears about Anna's and Cara's turns and their words, and that Cara's command still runs, and not about Ben
    expect(heard.stdout).toContain("Anna finished a turn");
    expect(heard.stdout).toContain(
      "Pushed the branch. Shall I open the pull request?",
    );
    expect(heard.stdout).toMatch(
      /Cara finished a turn at [\d:]+; a background command of it still runs, so the office shows it as Working/,
    );
    expect(heard.stdout).toContain("Which port do you want?");
    expect(heard.stdout.match(/background command/g)).toHaveLength(1);
    expect(heard.stdout).not.toContain("Ben finished");

    // And no turn is told again
    const again = world.lead(["wait"]);
    expect(await settlesWithin(again, 1000)).toBe(false);
  });
});

describe("a finished turn is reported late", () => {
  const processes = useLiveProcesses();

  it("only 10 seconds after it ended and once the owner has not typed there for 5 minutes, with every message of the turn", async () => {
    // Given an employee whose turn ended 3 seconds ago with two messages of one turn
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.db.prepare("UPDATE employees SET reported_stop_at = 0").run();
    const status = (endedAgoMs: number) =>
      writeOfficeStatus(world, {
        [anna.sessionId]: {
          state: "idle",
          stateSince: Date.now() - endedAgoMs,
          lastTurnEndedAt: Date.now() - endedAgoMs,
          lastMessage: "Pushed the branch.\n\nNothing is running.",
        },
      });
    const typedAgo = (ms: number) => {
      const file = join(world.fake.home, ".claude", "projects", "p");
      mkdirSync(file, { recursive: true });
      writeFileSync(
        join(file, `${anna.sessionId}.jsonl`),
        `${JSON.stringify({
          type: "user",
          origin: { kind: "human" },
          message: { content: "hello" },
          timestamp: new Date(Date.now() - ms).toISOString(),
        })}\n`,
      );
    };
    status(3000);
    const waiting = world.lead(["wait"]);

    // Then it is not reported yet
    expect(await settlesWithin(waiting, 500)).toBe(false);

    // And when 10 seconds are over but the owner typed there less than 5 minutes ago, it is still not reported
    typedAgo(5 * 60_000 - 4000);
    status(20_000);
    expect(await settlesWithin(waiting, 1000)).toBe(false);

    // And when the 5 minutes are over, it is reported once with both messages, each line quoted
    const heard = await waiting;
    expect(heard.stdout).toContain("Anna finished a turn");
    expect(heard.stdout).toContain(
      "  | Pushed the branch.\n  | \n  | Nothing is running.\n",
    );
    expect(await settlesWithin(world.lead(["wait"]), 500)).toBe(false);
  });

  it("but at once for an employee the leader hired, whose first message is not the owner's typing", async () => {
    // Given an employee hired a minute ago, whose first message Claude Code stored like typed words, and whose turn is over
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.db.prepare("UPDATE employees SET reported_stop_at = 0").run();
    world.fake.addTranscript(anna.sessionId, [
      {
        type: "user",
        origin: { kind: "human" },
        message: { content: leaderHireMessage("acme leader", "Fix the bug") },
        timestamp: new Date(Date.now() - 60_000).toISOString(),
      },
    ]);
    writeOfficeStatus(world, {
      [anna.sessionId]: {
        state: "waitingForYou",
        stateSince: Date.now() - 20_000,
        lastTurnEndedAt: Date.now() - 20_000,
        lastMessage: "Which bug?",
      },
    });

    // When the leader looks at it
    const shown = await world.lead(["show", "Anna"]);

    // Then nothing is said to be typed there by the owner
    expect(shown.stdout).toContain("The owner's last typing there: not in");

    // And the finished turn is told without waiting for the owner to be away
    const waiting = world.lead(["wait"]);
    expect(await settlesWithin(waiting, 3000)).toBe(true);
    expect((await waiting).stdout).toContain("Anna finished a turn");
  });
});

describe("a plan an employee presents", () => {
  const processes = useLiveProcesses();

  it("is sent back with what to change, and approved when the revised plan comes", async () => {
    // Given an employee that presents a plan
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const first = world.ask(
      anna,
      planPayload(anna.sessionId, world.company, "1. rewrite everything"),
    );
    const heard = await listening.heard;
    expect(heard.stdout).toContain("presents a plan for approval");
    expect(heard.stdout).toContain("1. rewrite everything");

    // When the leader sends it back with a change
    const no = await world.lead([
      "answer",
      "1",
      "no",
      "Only change the parser.",
    ]);

    // Then the employee reads exactly those words as the refusal
    expect(no.code).toBe(0);
    expect(parsePermissionOutput((await first.done).stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "deny", message: "Only change the parser." },
      },
    });

    // And the revised plan, whatever its text, is approved with a yes
    const second = await world.listen();
    const revised = world.ask(
      anna,
      planPayload(anna.sessionId, world.company, "1. change the parser"),
    );
    await second.heard;
    const yes = await world.lead(["answer", "2", "yes"]);
    expect(yes.code).toBe(0);
    expect(parsePermissionOutput((await revised.done).stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow" },
      },
    });
  });
});

describe("a form of a connected tool", () => {
  const processes = useLiveProcesses();

  it("is let go at once and the leader is told that it is on the employee's screen", async () => {
    // Given a leader that listens
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();

    // When an employee raises a form
    const form = world.ask(anna, formPayload(anna.sessionId, world.company));

    // Then the script ends at once without output and holds nothing
    expect(await form.done).toMatchObject({ code: 0, stdout: "" });
    expect(
      world.db.prepare("SELECT COUNT(*) AS n FROM questions").get(),
    ).toEqual({ n: 0 });

    // And the leader is told what it asks and that it cannot be answered from its chat
    const heard = await listening.heard;
    expect(heard.stdout).toContain("a form from a connected tool");
    expect(heard.stdout).toContain("Which word belongs to ticket 7?");
    expect(heard.stdout).toContain("cannot be answered from your chat");
  });

  it("is not told to the leader when the switch for forms is off", async () => {
    // Given a leader that listens and has no right to answer forms
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    await world.lead(["rights", "forms", "off", "--owner", "no forms"]);
    const listening = await world.listen();

    // When an employee raises a form
    const form = world.ask(anna, formPayload(anna.sessionId, world.company));

    // Then the script ends without output and the leader hears nothing
    expect(await form.done).toMatchObject({ code: 0, stdout: "" });
    expect(await settlesWithin(listening.heard, 800)).toBe(false);
    expect(world.db.prepare("SELECT COUNT(*) AS n FROM news").get()).toEqual({
      n: 0,
    });
  });
});

describe("an answer the leader gives when it is not sure", () => {
  const processes = useLiveProcesses();

  it("is not blocked, whatever level the leader names", async () => {
    // Given a permission question about a push
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "git push origin main"),
    );
    await listening.heard;

    // When the leader says yes and names the level severe
    const reply = await world.lead(["answer", "1", "yes", "--level", "severe"]);

    // Then the employee gets the yes
    expect(reply.code).toBe(0);
    expect(parsePermissionOutput((await asked.done).stdout)).toMatchObject({
      hookSpecificOutput: { decision: { behavior: "allow" } },
    });
  });
});

describe("a message from another session", () => {
  const processes = useLiveProcesses();

  it("comes with a note for the employee when its leader sent it, and with none when anybody else did", async () => {
    // Given an employee, its leader and another session, each with its own address
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const ben = await world.addEmployee("Ben");
    world.fake.updateSession(world.leader.session_id, {
      messagingSocketPath: "/tmp/leader.sock",
    });
    world.fake.updateSession(ben.sessionId, {
      messagingSocketPath: "/tmp/ben.sock",
    });
    const receives = (socket: string) =>
      world.ask(anna, {
        hook_event_name: "UserPromptSubmit",
        session_id: anna.sessionId,
        prompt: `<cross-session-message from="uds:${socket}" from-name="x">\ngo on\n</cross-session-message>`,
      }).done;

    // When each of them writes to the employee
    const fromLeader = await receives("/tmp/leader.sock");
    const fromBen = await receives("/tmp/ben.sock");

    // Then only the leader's message carries the note
    expect(fromLeader.stdout).toContain("acme leader");
    expect(fromLeader.stdout).toContain("your leader");
    expect(fromBen.stdout).toBe("");
  });
});
