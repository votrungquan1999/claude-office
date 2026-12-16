import { describe, expect, it } from "vitest";
import { SessionTracker } from "../tracker";
import type { SessionDoc, SessionWriter } from "../writer";
import { makeFakeHome } from "./fake-home";

describe("the time a desk last started or finished a turn or started a tool", () => {
  it("moves on with each prompt, tool start and finished turn of the conversation or a sub-agent, and not for a tool's finish, the owner's interrupt, a hidden helper or a late event", async () => {
    // Given one interactive session and a tracker that records what it writes
    const fake = makeFakeHome("m-activity");
    const submitted: SessionDoc[] = [];
    const writer = {
      submit: (doc: SessionDoc) => {
        submitted.push(doc);
      },
      flush: async () => {},
    } as unknown as SessionWriter;
    const tracker = new SessionTracker({
      home: fake.home,
      machineId: "m-activity",
      machineName: "Activity Mac",
      reorderMs: 1,
      now: () => 1_000,
      writer,
    });
    fake.addSession({ sessionId: "s1", cwd: "/work" });
    /** Sends one event stamped `hookTs` and returns the activity time last written. */
    const sendAt = async (hookTs: number, event: Record<string, unknown>) => {
      tracker.ingest({ session_id: "s1", cwd: "/work", hookTs, ...event });
      await tracker.flush();
      return submitted.at(-1)?.activityAt?.getTime();
    };
    const tool = { tool_name: "Read", tool_use_id: "t1" };
    const sub = { agent_id: "sub1", agent_type: "general-purpose" };
    await sendAt(1000, { hook_event_name: "SessionStart", source: "startup" });

    // When the conversation and its sub-agent work, a tool finishes, a hidden helper runs a tool and an event arrives late
    const times = [
      await sendAt(2000, { hook_event_name: "UserPromptSubmit", prompt: "go" }),
      await sendAt(3000, { hook_event_name: "PreToolUse", ...tool }),
      await sendAt(4000, { hook_event_name: "PostToolUse", ...tool }),
      await sendAt(5000, {
        ...sub,
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_use_id: "t2",
      }),
      await sendAt(6000, {
        agent_id: "helper",
        hook_event_name: "PreToolUse",
        tool_name: "Read",
        tool_use_id: "t3",
      }),
      await sendAt(4500, {
        hook_event_name: "PreToolUse",
        tool_name: "Grep",
        tool_use_id: "t4",
      }),
      await sendAt(7000, { hook_event_name: "Stop" }),
      await sendAt(8000, { ...sub, hook_event_name: "SubagentStop" }),
      await sendAt(9000, { hook_event_name: "StopFailure" }),
      await sendAt(9500, {
        agent_id: "helper",
        hook_event_name: "SubagentStop",
      }),
      await sendAt(8500, { hook_event_name: "Stop" }),
      await sendAt(9800, {
        hook_event_name: "PostToolUseFailure",
        tool_name: "Read",
        tool_use_id: "t5",
        is_interrupt: true,
      }),
    ];

    // Then only prompts, tool starts and finished turns of the conversation and its sub-agent move it on, never backwards
    expect(times).toEqual([
      2000, 3000, 3000, 5000, 5000, 5000, 7000, 8000, 9000, 9000, 9000, 9000,
    ]);
    tracker.stop();
    fake.remove();
  });
});
