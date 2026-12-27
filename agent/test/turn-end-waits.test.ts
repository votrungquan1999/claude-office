import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { POST as moveToIdle } from "@/app/api/office/sessions/review-seen/route";
import { sessionHeadersFor } from "@/test/owner-session";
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

  it("keeps the message that a Stop hook makes the employee write after the one before it", async () => {
    // Given a session whose turn ended with a message
    const { send, fake } = await startSession();
    await send({ hook_event_name: "Stop", last_assistant_message: "Pushed." });

    // When a Stop hook makes it write a second message in the same turn
    await send({
      hook_event_name: "Stop",
      stop_hook_active: true,
      last_assistant_message: "Nothing is running.",
    });

    // Then the office keeps both, the first one first
    await vi.waitFor(() => {
      const file = JSON.parse(
        readFileSync(
          join(fake.home, ".claude-office", "office-status.json"),
          "utf8",
        ),
      );
      expect(file.sessions.s1.lastMessage).toBe(
        "Pushed.\n\nNothing is running.",
      );
    });
  }, 60_000);

  it("tells the leader's file when only background commands run after a turn, and not while a helper runs or a new turn goes on", async () => {
    // Given a session in the middle of a turn, and what Claude Code lists as running at a turn's end
    const { send, fake } = await startSession();
    const shell = { id: "b1", type: "shell", status: "running" };
    const monitor = { id: "b2", type: "monitor", status: "running" };
    const helper = { id: "a1", type: "subagent", status: "running" };
    const endTurn = (message: string, background_tasks: object[]) =>
      send({
        hook_event_name: "Stop",
        last_assistant_message: message,
        background_tasks,
      });
    /** Waits until the file holds the session as expected. */
    const fileShows = (expected: object) =>
      vi.waitFor(() => {
        const file = JSON.parse(
          readFileSync(
            join(fake.home, ".claude-office", "office-status.json"),
            "utf8",
          ),
        );
        const { state, lastMessage, onlyCommandsRun } = file.sessions.s1;
        expect({ state, lastMessage, onlyCommandsRun }).toEqual(expected);
      });

    // When the turn ends with a helper beside a command, then the file does not say so
    await endTurn("Helper started.", [shell, helper]);
    await fileShows({ state: "working", lastMessage: "Helper started." });

    // When a turn ends with only commands left, then it does
    await endTurn("Listening.", [shell, monitor]);
    await fileShows({
      state: "working",
      lastMessage: "Listening.",
      onlyCommandsRun: true,
    });

    // When a new turn starts, then it no longer does
    await send({ hook_event_name: "UserPromptSubmit", prompt: "go on" });
    await fileShows({ state: "working", lastMessage: "Listening." });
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

describe("a /compact between turns", () => {
  const { setUpMac, officeSessions } = useMacHarness();
  let ownerHeaders: Headers;

  beforeAll(async () => {
    ownerHeaders =
      (await sessionHeadersFor("owner@example.com")) ?? new Headers();
  });

  it("puts a desk the owner moved to Idle back in Waiting for you, timed from the compaction", async () => {
    // Given a finished turn the owner moved to Idle
    const { fake, agent } = await setUpMac("machine-air", "Air");
    fake.addSession({ sessionId: "s1", cwd: "/work/app" });
    const send = async (event: Record<string, unknown>) => {
      await runHook(fake.home, {
        session_id: "s1",
        cwd: "/work/app",
        ...event,
      });
      await agent.flush();
      return (await officeSessions())[0];
    };
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "plan it" });
    const ended = await send({
      hook_event_name: "Stop",
      last_assistant_message: "Done.",
    });
    const headers = new Headers(ownerHeaders);
    headers.set("content-type", "application/json");
    await moveToIdle(
      new NextRequest("http://localhost:4710/api/office/sessions/review-seen", {
        method: "POST",
        headers,
        body: JSON.stringify({
          items: [
            {
              machineId: "machine-air",
              sessionId: "s1",
              stateSince: ended?.stateSince,
            },
          ],
        }),
      }),
    );
    expect((await officeSessions())[0]?.state).toBe("idle");

    // When the owner runs /compact in that conversation
    const compacted = await send({
      hook_event_name: "SessionStart",
      source: "compact",
    });

    // Then the desk waits for the owner again, with a new time in the room
    expect(compacted?.state).toBe("waitingForYou");
    expect(compacted?.stateSince).not.toBe(ended?.stateSince);
  }, 60_000);

  it("leaves a turn that Claude Code compacts on its own still working, with its time in the room", async () => {
    // Given a session running a tool
    const { fake, agent } = await setUpMac("machine-air", "Air");
    fake.addSession({ sessionId: "s1", cwd: "/work/app" });
    const send = async (event: Record<string, unknown>) => {
      await runHook(fake.home, {
        session_id: "s1",
        cwd: "/work/app",
        ...event,
      });
      await agent.flush();
      return (await officeSessions())[0];
    };
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "plan it" });
    const running = await send({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_use_id: "t1",
    });

    // When Claude Code compacts the conversation in the middle of the turn
    const compacted = await send({
      hook_event_name: "SessionStart",
      source: "compact",
    });

    // Then the turn goes on, timed as before
    expect(compacted?.state).toBe("working");
    expect(compacted?.stateSince).toBe(running?.stateSince);
  }, 60_000);
});
