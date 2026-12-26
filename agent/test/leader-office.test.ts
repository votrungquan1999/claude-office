import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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

  it("is shown whole as the office kept it, with no invented start or count", async () => {
    // Given an employee whose kept message is the 1000-character end of a longer answer
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const kept = `${"word ".repeat(190)}THE END.`;
    writeOfficeStatus(world, {
      [anna.sessionId]: {
        state: "idle",
        stateSince: Date.now(),
        lastTurnEndedAt: Date.now(),
        lastMessage: kept,
      },
    });

    // When the leader asks for its state
    const status = await world.lead(["status"]);

    // Then the whole kept text is there and nothing is said to be left out
    expect(status.stdout).toContain(`"${kept}"`);
    expect(status.stdout).not.toContain("left out");
  });
});

describe("the leader hears that an employee finished a turn", () => {
  const processes = useLiveProcesses();

  it("reports a finished turn once, with what the employee said, and not one that is still running", async () => {
    // Given two employees taken over earlier; the office shows one idle after a new turn and the other working
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const ben = await world.addEmployee("Ben");
    const endedAt = Date.now() + 1000;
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
    });

    // When the leader listens
    const heard = await world.lead(["wait"]);

    // Then it hears about Anna's turn and her words, and not about Ben
    expect(heard.stdout).toContain("Anna finished a turn");
    expect(heard.stdout).toContain(
      "Pushed the branch. Shall I open the pull request?",
    );
    expect(heard.stdout).not.toContain("Ben finished");

    // And the turn is not told again
    const again = world.lead(["wait"]);
    expect(await settlesWithin(again, 1000)).toBe(false);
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

  /** An employee that asks one form, heard by the leader. */
  async function asked(world: World, name: string) {
    const employee = await world.addEmployee(name);
    const listening = await world.listen();
    const form = world.ask(
      employee,
      formPayload(employee.sessionId, world.company),
    );
    return { form, heard: await listening.heard };
  }

  it("is filled in with the fields the leader gives", async () => {
    // Given a form that is held
    const world = await leaderWorld(processes);
    const { form, heard } = await asked(world, "Anna");
    expect(heard.stdout).toContain("asks for a form to be filled in");
    expect(heard.stdout).toContain("Which word belongs to ticket 7?");

    // When the leader fills it in
    const reply = await world.lead(["answer", "1", "fill", '{"word":"kiwi"}']);

    // Then the employee's script prints the documented accept with the fields
    expect(reply.code).toBe(0);
    expect(JSON.parse((await form.done).stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "Elicitation",
        action: "accept",
        content: { word: "kiwi" },
      },
    });
  });

  it("is declined when the leader declines it", async () => {
    // Given a form that is held
    const world = await leaderWorld(processes);
    const { form } = await asked(world, "Anna");

    // When the leader declines it
    const reply = await world.lead(["answer", "1", "decline"]);

    // Then the employee's script prints the documented decline
    expect(reply.code).toBe(0);
    expect(JSON.parse((await form.done).stdout)).toEqual({
      hookSpecificOutput: { hookEventName: "Elicitation", action: "decline" },
    });
  });

  it("goes back to the owner at the employee when the leader hands it back", async () => {
    // Given a form that is held
    const world = await leaderWorld(processes);
    const { form } = await asked(world, "Anna");

    // When the leader hands it back
    const reply = await world.lead(["show-at-employee", "1"]);

    // Then the script ends without output, so the employee's own form shows
    expect(reply.code).toBe(0);
    expect(await form.done).toMatchObject({ code: 0, stdout: "" });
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
