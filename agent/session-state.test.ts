import { describe, expect, it } from "vitest";
import type { HookEvent } from "../src/shared/hook-events";
import type { SessionState } from "../src/shared/session-state";
import {
  applyRegistryStatus,
  endTurnUnseen,
  initialStateMemory,
  reduceLate,
  reduceState,
  type StateMemory,
} from "./session-state";

/** Feeds events in order and returns the state after each one. */
function states(events: Array<Partial<HookEvent>>): SessionState[] {
  let memory = initialStateMemory();
  return events.map((event, index) => {
    memory = reduceState(memory, {
      hook_event_name: "Stop",
      session_id: "s1",
      hookTs: index,
      ...event,
    });
    return memory.state;
  });
}

const pre = (
  id: string,
  extra: Partial<HookEvent> = {},
): Partial<HookEvent> => ({
  hook_event_name: "PreToolUse",
  tool_name: "Read",
  tool_use_id: id,
  ...extra,
});
const post = (
  id: string,
  extra: Partial<HookEvent> = {},
): Partial<HookEvent> => ({
  hook_event_name: "PostToolUse",
  tool_name: "Read",
  tool_use_id: id,
  ...extra,
});

describe("session state rules", () => {
  it("ends a turn whose last message is only whitespace in Waiting for you, whether or not it is a Stop-hook follow-up", () => {
    // Given a turn, then a Stop with a blank message, then another turn ended by a follow-up Stop with a blank message
    const blank = "  \n\t ";
    const turn = { hook_event_name: "UserPromptSubmit" };

    // When each turn ends
    const plain = states([turn, { last_assistant_message: blank }]);
    const followUp = states([
      turn,
      { last_assistant_message: blank, stop_hook_active: true },
    ]);

    // Then both wait for the owner
    expect(plain).toEqual(["working", "waitingForYou"]);
    expect(followUp).toEqual(["working", "waitingForYou"]);
  });

  it("stays working until the last of several parallel tools finishes", () => {
    expect(
      states([
        { hook_event_name: "UserPromptSubmit" },
        pre("a"),
        pre("b"),
        post("a"),
        post("b"),
      ]),
    ).toEqual(["working", "working", "working", "working", "working"]);
  });

  it("lets subagent tools keep the parent working, and a sub-agent still running when the turn ends keep it working", () => {
    const sub = { agent_id: "sub1", agent_type: "general-purpose" };
    expect(
      states([
        { hook_event_name: "UserPromptSubmit" },
        pre("p", { tool_name: "Agent" }),
        pre("x", sub),
        post("x", sub),
        { hook_event_name: "Stop" },
        pre("y", sub),
        post("y", sub),
      ]),
    ).toEqual([
      "working",
      "working",
      "working",
      "working",
      "working",
      "working",
      "working",
    ]);
  });

  it("shows needs permission for every dialog that waits for the owner, and returns when it closes", () => {
    const turn = { hook_event_name: "UserPromptSubmit" };
    const dialogs: Array<Partial<HookEvent>> = [
      {
        hook_event_name: "Notification",
        notification_type: "permission_prompt",
      },
      {
        hook_event_name: "Notification",
        notification_type: "elicitation_dialog",
      },
      {
        hook_event_name: "Notification",
        notification_type: "elicitation_url_dialog",
      },
      {
        hook_event_name: "Notification",
        notification_type: "agent_needs_input",
      },
      { hook_event_name: "Elicitation" },
      pre("q", { tool_name: "AskUserQuestion" }),
    ];
    for (const dialog of dialogs) {
      expect(states([turn, dialog]), JSON.stringify(dialog)).toEqual([
        "working",
        "needsPermission",
      ]);
    }

    // And each way a dialog closes puts the employee back to work
    const closers: Array<[Partial<HookEvent>, string]> = [
      [{ hook_event_name: "PermissionDenied", tool_name: "Bash" }, "working"],
      [{ hook_event_name: "ElicitationResult" }, "working"],
      [
        {
          hook_event_name: "Notification",
          notification_type: "elicitation_complete",
        },
        "working",
      ],
      [pre("next"), "working"],
      [{ hook_event_name: "UserPromptSubmit" }, "working"],
    ];
    const open: Partial<HookEvent> = {
      hook_event_name: "Notification",
      notification_type: "permission_prompt",
    };
    for (const [closer, expected] of closers) {
      expect(states([turn, open, closer]).at(-1), JSON.stringify(closer)).toBe(
        expected,
      );
    }
    // The AskUserQuestion tool's own Post closes its dialog
    expect(
      states([
        turn,
        pre("q", { tool_name: "AskUserQuestion" }),
        post("q", { tool_name: "AskUserQuestion" }),
      ]),
    ).toEqual(["working", "needsPermission", "working"]);
  });

  it("keeps working after a failed tool, and to Waiting for you after an interrupt or a failed turn", () => {
    const turn = { hook_event_name: "UserPromptSubmit" };
    const failure = (id: string, extra: Partial<HookEvent> = {}) =>
      post(id, { hook_event_name: "PostToolUseFailure", ...extra });
    expect(states([turn, pre("a"), failure("a")])).toEqual([
      "working",
      "working",
      "working",
    ]);
    expect(
      states([turn, pre("a"), pre("b"), failure("a", { is_interrupt: true })]),
    ).toEqual(["working", "working", "working", "waitingForYou"]);
    expect(
      states([turn, pre("a"), { hook_event_name: "StopFailure" }]),
    ).toEqual(["working", "working", "waitingForYou"]);
  });

  it("ignores a Pre that arrives after its Post, and a late idle prompt once a new turn started", () => {
    const turn = { hook_event_name: "UserPromptSubmit" };
    const idle = {
      hook_event_name: "Notification",
      notification_type: "idle_prompt",
    };
    expect(states([turn, pre("a"), post("a"), pre("a")])).toEqual([
      "working",
      "working",
      "working",
      "working",
    ]);
    expect(states([{ hook_event_name: "Stop" }, idle, turn, idle])).toEqual([
      "waitingForYou",
      "waitingForYou",
      "working",
      "working",
    ]);
  });

  it("still ignores a late Pre for a tool after many later tools have closed", () => {
    const turn = { hook_event_name: "UserPromptSubmit" };
    const later = ["b", "c", "d", "e", "f"].flatMap((id) => [
      pre(id),
      post(id),
    ]);
    const all = states([turn, pre("a"), post("a"), ...later, pre("a")]);
    expect(all.at(-1)).toBe("working");
  });

  it("keeps the tool a permission dialog names when the dialog's notification arrives, so the tool finishing closes it", () => {
    const permission = {
      hook_event_name: "PermissionRequest",
      tool_name: "Bash",
    };
    const notification = {
      hook_event_name: "Notification",
      notification_type: "permission_prompt",
    };
    expect(
      states([
        { hook_event_name: "UserPromptSubmit" },
        pre("b1", { tool_name: "Bash" }),
        permission,
        notification,
        post("b1", { tool_name: "Bash" }),
      ]),
    ).toEqual([
      "working",
      "working",
      "needsPermission",
      "needsPermission",
      "working",
    ]);
  });

  it("stays needs permission until the last of several open dialogs is answered, even while other tools start and finish", () => {
    expect(
      states([
        { hook_event_name: "UserPromptSubmit" },
        pre("a", { tool_name: "Read" }),
        { hook_event_name: "PermissionRequest", tool_name: "Read" },
        pre("b", { tool_name: "Bash" }),
        { hook_event_name: "PermissionRequest", tool_name: "Bash" },
        post("a", { tool_name: "Read" }),
        post("b", { tool_name: "Bash" }),
      ]),
    ).toEqual([
      "working",
      "working",
      "needsPermission",
      "needsPermission",
      "needsPermission",
      "needsPermission",
      "working",
    ]);
  });

  it("answers one of two open dialogs at a time", () => {
    const open = { hook_event_name: "PermissionRequest", tool_name: "Bash" };
    expect(
      states([
        { hook_event_name: "UserPromptSubmit" },
        open,
        open,
        { hook_event_name: "PermissionDenied", tool_name: "Bash" },
        { hook_event_name: "PermissionDenied", tool_name: "Bash" },
      ]),
    ).toEqual([
      "working",
      "needsPermission",
      "needsPermission",
      "needsPermission",
      "working",
    ]);
  });

  it("moves the parent to needs permission when a subagent asks, and back when its tool finishes", () => {
    const sub = { agent_id: "sub1", agent_type: "general-purpose" };
    expect(
      states([
        { hook_event_name: "UserPromptSubmit" },
        pre("p", { tool_name: "Agent" }),
        pre("x", { ...sub, tool_name: "Bash" }),
        { hook_event_name: "PermissionRequest", tool_name: "Bash", ...sub },
        {
          hook_event_name: "Notification",
          notification_type: "permission_prompt",
          ...sub,
        },
        post("x", { ...sub, tool_name: "Bash" }),
      ]),
    ).toEqual([
      "working",
      "working",
      "working",
      "needsPermission",
      "needsPermission",
      "working",
    ]);
  });

  it("closes the dialog a subagent opened when its tool is denied or fails", () => {
    const sub = { agent_id: "sub1", agent_type: "general-purpose" };
    const open = [
      { hook_event_name: "UserPromptSubmit" },
      pre("p", { tool_name: "Agent" }),
      pre("x", { ...sub, tool_name: "Bash" }),
      { hook_event_name: "PermissionRequest", tool_name: "Bash", ...sub },
    ] as Array<Partial<HookEvent>>;
    const denied = states([
      ...open,
      { hook_event_name: "PermissionDenied", tool_name: "Bash", ...sub },
    ]);
    const failed = states([
      ...open,
      {
        hook_event_name: "PostToolUseFailure",
        tool_name: "Bash",
        tool_use_id: "x",
        ...sub,
      },
    ]);
    expect(denied.at(-1)).toBe("working");
    expect(failed.at(-1)).toBe("working");
  });

  it("keeps the state a compaction interrupts instead of resetting it", () => {
    expect(
      states([
        { hook_event_name: "UserPromptSubmit" },
        pre("a", { tool_name: "Bash" }),
        { hook_event_name: "SessionStart", source: "compact" },
        post("a", { tool_name: "Bash" }),
        { hook_event_name: "SessionStart", source: "resume" },
      ]),
    ).toEqual(["working", "working", "working", "working", "idle"]);
  });

  it("treats a busy registry status after a permission request as the dialog being approved", () => {
    let memory = initialStateMemory();
    for (const event of [
      { hook_event_name: "UserPromptSubmit" },
      pre("a", { tool_name: "Bash" }),
      { hook_event_name: "PermissionRequest", tool_name: "Bash" },
    ]) {
      memory = reduceState(memory, {
        session_id: "s1",
        hookTs: 1,
        ...event,
      } as HookEvent);
    }
    expect(memory.state).toBe("needsPermission");
    expect(applyRegistryStatus(memory, "busy").state).toBe("working");
  });

  it("ends a turn the hooks saw start when the registry says idle", () => {
    // Given a session the hooks left mid-turn
    const memory = reduceState(initialStateMemory(), {
      hook_event_name: "UserPromptSubmit",
      session_id: "s1",
      prompt: "go",
      hookTs: 1,
    } as HookEvent);
    expect(memory.state).toBe("working");

    // Then the registry's idle puts it in Idle
    expect(applyRegistryStatus(memory, "idle").state).toBe("idle");
  });

  it("keeps Working through an Esc, a turn end with no job list and Claude Code's idle status while a job listed at the last turn end may still run", () => {
    // Given a turn that ended with a background shell listed as running, then a new turn
    const ended = [
      { hook_event_name: "UserPromptSubmit" },
      { hook_event_name: "Stop", background_task_ids: ["shell1"] },
      { hook_event_name: "UserPromptSubmit" },
      pre("t1"),
    ];

    // When that turn is cut off by Esc, or ends in an API error that sends no list, and Claude Code then says idle
    const afterEsc = states([
      ...ended,
      {
        ...post("t1"),
        hook_event_name: "PostToolUseFailure",
        is_interrupt: true,
      },
    ]);
    let memory = initialStateMemory();
    for (const [index, event] of [
      ...ended,
      post("t1"),
      { hook_event_name: "StopFailure" },
    ].entries()) {
      memory = reduceState(memory, {
        hook_event_name: "Stop",
        session_id: "s1",
        hookTs: index,
        ...event,
      } as HookEvent);
    }

    // Then the desk keeps working until a turn end lists no running job
    expect(afterEsc.at(-1)).toBe("working");
    expect(memory.state).toBe("working");
    expect(applyRegistryStatus(memory, "idle").state).toBe("working");
    expect(
      reduceState(memory, {
        hook_event_name: "Stop",
        session_id: "s1",
        hookTs: 99,
        background_task_ids: [],
      }).state,
    ).toBe("waitingForYou");
  });
});

describe("the running list", () => {
  const sub = { agent_id: "sub1", agent_type: "general-purpose" };

  /** Feeds events in order and returns the memory after the last one. */
  function memoryAfter(events: Array<Partial<HookEvent>>): StateMemory {
    let memory = initialStateMemory();
    for (const [index, event] of events.entries()) {
      memory = reduceState(memory, {
        hook_event_name: "Stop",
        session_id: "s1",
        hookTs: index,
        ...event,
      });
    }
    return memory;
  }

  it("leaves out the stopping sub-agent itself, so the last sub-agent to stop ends in Waiting for you", () => {
    // Given a turn that ended with nothing else running while a sub-agent runs
    const events = [
      { hook_event_name: "UserPromptSubmit" },
      { ...sub, hook_event_name: "SubagentStart" },
      { hook_event_name: "Stop", background_task_ids: [] },
    ];

    // When the sub-agent stops with a list that names only itself
    const after = states([
      ...events,
      {
        ...sub,
        hook_event_name: "SubagentStop",
        background_task_ids: ["sub1"],
      },
    ]);

    // Then the desk waits for the owner
    expect(after.slice(-2)).toEqual(["working", "waitingForYou"]);
  });

  it("keeps the listed jobs when Claude Code's idle status ends a turn the hooks never saw end", () => {
    // Given a turn that ended with a shell running, then a new turn with no Stop
    const memory = memoryAfter([
      { hook_event_name: "UserPromptSubmit" },
      { hook_event_name: "Stop", background_task_ids: ["shell1"] },
      { hook_event_name: "UserPromptSubmit" },
    ]);

    // When Claude Code's idle status ends that turn
    const ended = endTurnUnseen(memory);

    // Then the shell still keeps the desk working
    expect(ended.state).toBe("working");
  });

  it("ignores the list of a SubagentStop that arrives late", () => {
    // Given a turn that ended with a shell running
    const memory = memoryAfter([
      { hook_event_name: "UserPromptSubmit" },
      { ...sub, hook_event_name: "SubagentStart" },
      { hook_event_name: "Stop", background_task_ids: ["shell1"] },
    ]);

    // When a SubagentStop stamped before that Stop arrives with an older list
    const late = reduceLate(memory, {
      ...sub,
      hook_event_name: "SubagentStop",
      session_id: "s1",
      hookTs: 1,
      background_task_ids: ["sub1", "old-shell"],
    });

    // Then the newer list stands
    expect(late.jobs.map(({ id }) => id)).toEqual(["shell1"]);
  });

  it("starts empty for a new or resumed conversation", () => {
    // When a conversation with a listed shell is cleared or resumed, and its next turn ends with no list
    const after = states([
      { hook_event_name: "UserPromptSubmit" },
      { hook_event_name: "Stop", background_task_ids: ["shell1"] },
      { hook_event_name: "SessionStart", source: "resume" },
      { hook_event_name: "UserPromptSubmit" },
      { hook_event_name: "Stop" },
    ]);

    // Then the old shell no longer keeps it working
    expect(after.at(-1)).toBe("waitingForYou");
  });

  it("keeps a sub-agent through an Esc until its own stop, and waits for the owner once the list is empty", () => {
    // When a turn with a sub-agent is cut off by Esc, the sub-agent stops, and the next turn ends with nothing listed
    const after = states([
      { hook_event_name: "UserPromptSubmit" },
      { ...sub, hook_event_name: "SubagentStart" },
      pre("t1"),
      {
        ...post("t1"),
        hook_event_name: "PostToolUseFailure",
        is_interrupt: true,
      },
      {
        ...sub,
        hook_event_name: "SubagentStop",
        background_task_ids: ["sub1"],
      },
      { hook_event_name: "UserPromptSubmit" },
      { hook_event_name: "Stop", background_task_ids: [] },
    ]);

    // Then it works until the sub-agent stops and waits for the owner after the turn
    expect(after.slice(3)).toEqual([
      "working",
      "waitingForYou",
      "working",
      "waitingForYou",
    ]);
  });
});
