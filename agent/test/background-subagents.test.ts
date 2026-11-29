import { describe, expect, it } from "vitest";
import { useLiveProcesses } from "./live-process";
import { useMacHarness } from "./mac-harness";
import { pause, runHook, startHook } from "./run-hook";

describe("a background sub-agent keeps the desk working after the turn ended", () => {
  const { setUpMac, officeSessions } = useMacHarness();
  const processes = useLiveProcesses();

  /** One interactive session whose turn has ended with `lastMessage`; `send` runs an event through the real hook. */
  async function endedTurn(lastMessage: string) {
    const { fake, agent } = await setUpMac("machine-air", "Air");
    fake.addSession({ sessionId: "s1", cwd: "/work/app" });
    async function send(event: Record<string, unknown>) {
      await runHook(fake.home, {
        session_id: "s1",
        cwd: "/work/app",
        ...event,
      });
      await agent.flush();
      return (await officeSessions())[0]?.state;
    }
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    await send({
      hook_event_name: "Stop",
      last_assistant_message: lastMessage,
    });
    return { send, home: fake.home };
  }

  const sub = { agent_id: "sub1", agent_type: "general-purpose" };

  it("shows Working while the sub-agent runs and returns to the state the turn ended in when it stops", async () => {
    // Given a turn that ended with a result to look at
    const { send } = await endedTurn("Started it in the background.");

    // When a background sub-agent runs a tool
    const working = await send({
      ...sub,
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_use_id: "t1",
    });

    // Then the desk is working
    expect(working).toBe("working");

    // When the tool finishes the sub-agent is still alive
    const between = await send({
      ...sub,
      hook_event_name: "PostToolUse",
      tool_name: "Read",
      tool_use_id: "t1",
    });

    // Then the desk keeps working
    expect(between).toBe("working");

    // When the sub-agent stops
    const done = await send({ ...sub, hook_event_name: "SubagentStop" });

    // Then the desk is back in Review
    expect(done).toBe("review");
  });

  it("works again when a sub-agent that stopped to wait on its own background job wakes up, until it stops again", async () => {
    // Given a turn that ended in Review and a background sub-agent that stopped to wait on its own job
    const { send } = await endedTurn("Started it in the background.");
    await send({ ...sub, hook_event_name: "SubagentStart" });
    const paused = await send({ ...sub, hook_event_name: "SubagentStop" });

    // When its job finishes and it runs tools again
    const woke = await send({
      ...sub,
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_use_id: "t2",
    });
    const between = await send({
      ...sub,
      hook_event_name: "PostToolUse",
      tool_name: "Read",
      tool_use_id: "t2",
    });

    // Then the desk works from its first new event until it stops again
    const done = await send({ ...sub, hook_event_name: "SubagentStop" });
    expect([paused, woke, between, done]).toEqual([
      "review",
      "working",
      "working",
      "review",
    ]);
  });

  it("ignores an event of a sub-agent stamped before its stop but delivered after it", async () => {
    // Given a turn that ended in Review and a sub-agent running a tool
    const { send, home } = await endedTurn("Started it in the background.");
    await send({
      ...sub,
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_use_id: "t1",
    });

    // When a tool start stamped before the sub-agent's stop reaches the agent only after the stop
    const slowPre = startHook(home, {
      ...sub,
      session_id: "s1",
      cwd: "/work/app",
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_use_id: "t2",
    });
    await pause(250);
    await send({ ...sub, hook_event_name: "SubagentStop" });
    await slowPre.finish();
    const state = await send({ hook_event_name: "Notification" });

    // Then the desk stays in Review
    expect(state).toBe("review");
  });

  it("stays in Review when the hand-back tool's finish is stamped after the sub-agent's stop", async () => {
    // Given a turn that ended in Review and a sub-agent handing back its report
    const { send } = await endedTurn("Started it in the background.");
    await send({
      ...sub,
      hook_event_name: "PreToolUse",
      tool_name: "SubagentHandback",
      tool_use_id: "t1",
    });

    // When its stop reaches the agent stamped before the hand-back tool's finish
    await send({ ...sub, hook_event_name: "SubagentStop" });
    const state = await send({
      ...sub,
      hook_event_name: "PostToolUse",
      tool_name: "SubagentHandback",
      tool_use_id: "t1",
    });

    // Then the desk stays in Review
    expect(state).toBe("review");
  });

  it("stays in Review when Claude Code's hidden recap agent tries a tool after the turn ended", async () => {
    // Given a turn that ended in Review
    const { send } = await endedTurn("Started it in the background.");

    // When the hidden agent writing the away summary, which has no agent type, starts a tool it is then denied
    const state = await send({
      agent_id: "fork1",
      agent_type: "",
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_use_id: "t1",
    });

    // Then the desk stays in Review
    expect(state).toBe("review");
  });

  it("returns to Waiting for you when the turn asked the owner something", async () => {
    // Given a turn that ended with a question
    const { send } = await endedTurn("Want me to push?");

    // When a sub-agent starts and then stops
    const working = await send({ ...sub, hook_event_name: "SubagentStart" });
    const done = await send({ ...sub, hook_event_name: "SubagentStop" });

    // Then the desk worked, then waits for the owner again
    expect([working, done]).toEqual(["working", "waitingForYou"]);
  });

  it("keeps working after the turn ends for a sub-agent seen only through its tools", async () => {
    // Given a turn in which a sub-agent ran a tool without a SubagentStart
    const { send } = await endedTurn("Started it in the background.");
    await send({ hook_event_name: "UserPromptSubmit", prompt: "next" });
    await send({
      ...sub,
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_use_id: "t1",
    });
    await send({
      ...sub,
      hook_event_name: "PostToolUse",
      tool_name: "Read",
      tool_use_id: "t1",
    });

    // When the turn ends while the sub-agent runs on
    const ended = await send({
      hook_event_name: "Stop",
      last_assistant_message: "Done.",
    });

    // Then the desk keeps working until the sub-agent stops
    const done = await send({ ...sub, hook_event_name: "SubagentStop" });
    expect([ended, done]).toEqual(["working", "review"]);
  });

  it("stops working for a sub-agent that never reported its stop once the registry says idle", async () => {
    // Given a live session whose sub-agent runs on after the turn ended
    const { fake, agent } = await setUpMac("machine-air", "Air");
    const process_ = await processes.live();
    fake.addSession({
      sessionId: "s1",
      cwd: "/work/app",
      pid: process_.pid,
      procStart: process_.procStart,
    });
    const send = (event: Record<string, unknown>) =>
      runHook(fake.home, { session_id: "s1", cwd: "/work/app", ...event });
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    await send({ hook_event_name: "Stop", last_assistant_message: "Done." });
    await send({ ...sub, hook_event_name: "SubagentStart" });
    await agent.flush();
    expect((await officeSessions())[0]?.state).toBe("working");

    // When the registry reports the session idle after the last hook, with no SubagentStop
    fake.updateSession("s1", { status: "idle", statusUpdatedAt: Date.now() });
    await agent.reconcile();
    await agent.flush();

    // Then the desk shows the turn's result instead of Working
    expect((await officeSessions())[0]?.state).toBe("review");
  }, 60_000);

  it("stops working for a sub-agent that never reported its stop once the registry says only background shells run", async () => {
    // Given a live session whose sub-agent runs on after the turn ended
    const { fake, agent } = await setUpMac("machine-air", "Air");
    const process_ = await processes.live();
    fake.addSession({
      sessionId: "s1",
      cwd: "/work/app",
      pid: process_.pid,
      procStart: process_.procStart,
    });
    const send = (event: Record<string, unknown>) =>
      runHook(fake.home, { session_id: "s1", cwd: "/work/app", ...event });
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    await send({ hook_event_name: "Stop", last_assistant_message: "Done." });
    await send({ ...sub, hook_event_name: "SubagentStart" });
    await agent.flush();
    expect((await officeSessions())[0]?.state).toBe("working");

    // When the registry reports the turn over with background shells still open, with no SubagentStop
    fake.updateSession("s1", { status: "shell", statusUpdatedAt: Date.now() });
    await agent.reconcile();
    await agent.flush();

    // Then the desk shows the turn's result instead of Working
    expect((await officeSessions())[0]?.state).toBe("review");
  }, 60_000);

  it("keeps working through a new turn while the sub-agent still runs, and goes to Review when it stops", async () => {
    // Given a sub-agent running after the turn ended
    const { send } = await endedTurn("Started it in the background.");
    await send({ ...sub, hook_event_name: "SubagentStart" });

    // When a new prompt starts a turn and that turn ends while the sub-agent runs on
    const thinking = await send({
      hook_event_name: "UserPromptSubmit",
      prompt: "next",
    });
    const ended = await send({
      hook_event_name: "Stop",
      last_assistant_message: "Done.",
    });

    // Then the desk thinks during the turn and keeps working after it
    expect([thinking, ended]).toEqual(["thinking", "working"]);

    // When the sub-agent stops
    const done = await send({ ...sub, hook_event_name: "SubagentStop" });

    // Then the desk shows the new turn's result
    expect(done).toBe("review");
  });
});
