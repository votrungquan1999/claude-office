import { describe, expect, it } from "vitest";
import { useLiveProcesses } from "./live-process";
import { useMacHarness } from "./mac-harness";
import { runHook } from "./run-hook";

describe("a finished turn waits for the owner", () => {
  const { setUpMac, officeSessions } = useMacHarness();
  const processes = useLiveProcesses();

  /** One interactive session in the middle of a turn; `send` runs an event through the real hook. */
  async function startSession() {
    const { fake, agent } = await setUpMac("machine-air", "Air");
    fake.addSession({ sessionId: "s1", cwd: "/work/app" });
    /** Sends one event, applies it and returns the state the office shows. */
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
    await send({ hook_event_name: "UserPromptSubmit", prompt: "plan it" });
    return { send, agent, fake };
  }

  it("goes to Waiting for you when a turn ends on a result", async () => {
    // Given a session in the middle of a turn
    const { send } = await startSession();

    // When the turn ends on a result with no question
    const state = await send({
      hook_event_name: "Stop",
      last_assistant_message: "Done, all tests pass.",
    });

    // Then the desk waits for the owner
    expect(state).toBe("waitingForYou");
  }, 60_000);

  it("goes to Waiting for you when Claude Code's own status is the only sign the turn ended", async () => {
    // Given a running session in the middle of a turn whose transcript ends on a result
    const { fake, agent } = await setUpMac("machine-air", "Air");
    const live = await processes.live();
    fake.addSession({
      sessionId: "s1",
      cwd: "/work/app",
      pid: live.pid,
      procStart: live.procStart,
      status: "busy",
      statusUpdatedAt: Date.now() - 60_000,
    });
    const send = (event: Record<string, unknown>) =>
      runHook(fake.home, { session_id: "s1", cwd: "/work/app", ...event });
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "plan it" });
    await agent.flush();
    fake.addTranscript("s1", [
      { type: "user", message: { content: "plan it" } },
      {
        type: "assistant",
        message: { content: [{ type: "text", text: "Done, all tests pass." }] },
      },
    ]);

    // When no Stop arrives and Claude Code marks the session idle
    fake.updateSession("s1", { status: "idle", statusUpdatedAt: Date.now() });
    await agent.reconcile();
    await agent.flush();

    // Then the desk waits for the owner
    expect((await officeSessions())[0]?.state).toBe("waitingForYou");
  }, 60_000);

  it("goes to Waiting for you when the owner interrupts the turn", async () => {
    // Given a session running a tool
    const { send } = await startSession();
    await send({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_use_id: "t1",
    });

    // When the owner presses Esc and the tool reports the interrupt
    const state = await send({
      hook_event_name: "PostToolUseFailure",
      tool_name: "Bash",
      tool_use_id: "t1",
      is_interrupt: true,
    });

    // Then the desk waits for the owner
    expect(state).toBe("waitingForYou");
  }, 60_000);

  it("goes to Waiting for you when the turn fails on an API error", async () => {
    // Given a session in the middle of a turn
    const { send } = await startSession();

    // When the turn stops on a server error
    const state = await send({
      hook_event_name: "StopFailure",
      error: "server_error",
    });

    // Then the desk waits for the owner
    expect(state).toBe("waitingForYou");
  }, 60_000);

  it("goes to Waiting for you when a turn ends with no text", async () => {
    // Given a session in the middle of a turn
    const { send } = await startSession();

    // When the turn ends without any answer text
    const state = await send({ hook_event_name: "Stop" });

    // Then the desk waits for the owner
    expect(state).toBe("waitingForYou");
  }, 60_000);
});
