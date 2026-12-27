import type { HookEvent } from "../src/shared/hook-events";
import type { SessionState } from "../src/shared/session-state";
import type { TurnResult } from "./turn-result";

/** What the reducer remembers about a session between events. */
export interface StateMemory {
  /** The room the session belongs in, derived from the rest. */
  state: SessionState;
  /** Between tools: thinking during a turn, waiting otherwise. */
  base: "thinking" | "waiting";
  /** What the turn that just ended left for the owner; kept until the next prompt. */
  result: TurnResult;
  /** `tool_use_id`s of tools that started and have not finished. */
  inFlight: string[];
  /** Recently finished ids, so a Pre delivered after its own Post is ignored. */
  closed: string[];
  /** One entry per open dialog waiting for the owner; it names the tool when the event did. */
  dialogs: Array<{ toolName?: string }>;
  /** Ids of sub-agents that started (by SubagentStart or a first tool event) and have not stopped. */
  subagents: string[];
  /** The background jobs (shells, Monitors, sub-agents) Claude Code listed as running at the last turn end; `command` marks a shell or Monitor. */
  jobs: Array<{ id: string; command: boolean }>;
}

/** Notification types that mean a dialog is waiting for the owner. */
const OWNER_DIALOGS = new Set([
  "permission_prompt",
  "elicitation_dialog",
  "elicitation_url_dialog",
  "agent_needs_input",
]);

function derive(memory: Omit<StateMemory, "state">): StateMemory {
  const state: SessionState =
    memory.dialogs.length > 0
      ? "needsPermission"
      : memory.inFlight.length > 0 ||
          (memory.base === "waiting" &&
            (memory.subagents.length > 0 || memory.jobs.length > 0))
        ? "working"
        : memory.base === "waiting"
          ? memory.result === "asks"
            ? "waitingForYou"
            : memory.result === "reports"
              ? "review"
              : "idle"
          : "working";
  return { ...memory, state };
}

/**
 * The memory of a session whose turn has ended.
 * @param result - What that turn left for the owner.
 * @returns The memory, in Waiting for you, Review or Idle.
 */
export function initialStateMemory(
  result: TurnResult = "nothing",
): StateMemory {
  return derive({
    base: "waiting",
    result,
    inFlight: [],
    closed: [],
    dialogs: [],
    subagents: [],
    jobs: [],
  });
}

/**
 * Replaces what the ended turn left for the owner.
 * @param memory - The memory of a session whose turn has ended.
 * @param result - The new result.
 * @returns The memory in Waiting for you, Review or Idle; a session still in a turn is returned as it was.
 */
export function setTurnResult(
  memory: StateMemory,
  result: TurnResult,
): StateMemory {
  return memory.base === "waiting" ? derive({ ...memory, result }) : memory;
}

/**
 * Applies one event to a session's state memory.
 * @param memory - The memory so far.
 * @param event - The next event, in `hookTs` order.
 * @returns The new memory.
 */
export function reduceState(
  memory: StateMemory,
  event: HookEvent,
): StateMemory {
  const id = event.tool_use_id;
  // Claude Code's hidden helpers (the away summary, prompt suggestions) carry no agent type and may end without a SubagentStop
  if (event.agent_id && !event.agent_type) return memory;
  if (event.agent_id) return reduceSubagent(memory, event);
  switch (event.hook_event_name) {
    case "SessionStart":
      // Auto-compaction happens mid-turn; the turn carries on as it was.
      return event.source === "compact" ? memory : initialStateMemory();
    // Every finished turn waits for the owner, whatever its answer said or however it failed
    case "Stop":
    case "StopFailure":
      return derive({
        ...endedTurn(memory),
        // Only a list that came with the event replaces the known one.
        jobs: listedJobs(event) ?? memory.jobs,
        result: "asks",
      });
    case "UserPromptSubmit":
      // A background sub-agent runs on into the new turn; only its own stop ends it.
      return derive({
        base: "thinking",
        result: "nothing",
        inFlight: [],
        closed: [],
        dialogs: [],
        subagents: memory.subagents,
        jobs: memory.jobs,
      });
    case "PreToolUse":
      return derive({
        base: "thinking",
        result: memory.result,
        closed: memory.closed,
        subagents: memory.subagents,
        jobs: memory.jobs,
        inFlight: startTool(memory, id),
        // A tool starting does not answer a dialog that names another tool; AskUserQuestion is itself a dialog.
        dialogs:
          event.tool_name === "AskUserQuestion"
            ? [...memory.dialogs, { toolName: event.tool_name }]
            : memory.dialogs.filter(({ toolName }) => toolName !== undefined),
      });
    case "PermissionRequest":
    case "Elicitation":
    case "Notification":
      return reduceDialogOpen(memory, event);
    case "PermissionDenied":
    case "ElicitationResult":
      return derive({
        ...memory,
        dialogs: closeDialog(memory.dialogs, event.tool_name, true),
      });
    case "PostToolUseFailure":
      // An interrupt ends the turn with no Stop event, so nothing else will say it is over; background work runs on.
      if (event.is_interrupt)
        return derive({ ...endedTurn(memory), result: "asks" });
      return reduceFinished(memory, event);
    case "PostToolUse":
      return reduceFinished(memory, event);
    default:
      return memory;
  }
}

/** The running jobs an event lists; undefined when it came without a list. */
function listedJobs(event: HookEvent): StateMemory["jobs"] | undefined {
  return event.background_task_ids?.map((id) => ({
    id,
    command: event.background_command_ids?.includes(id) ?? false,
  }));
}

/**
 * Whether the turn is over and background commands are all that keeps the session in Working.
 * @param memory - The session's memory.
 * @returns False during a turn, with nothing left running, and while a sub-agent or a job of another or unknown kind runs.
 */
export function onlyCommandsRun(memory: StateMemory): boolean {
  return (
    memory.state === "working" &&
    memory.base === "waiting" &&
    memory.inFlight.length === 0 &&
    memory.subagents.length === 0 &&
    memory.jobs.every(({ command }) => command)
  );
}

/** A memory in the ended-turn state that keeps the running sub-agents and jobs: they may run on in the background until their own stop. */
function endedTurn(memory: StateMemory): StateMemory {
  return {
    ...initialStateMemory(),
    subagents: memory.subagents,
    jobs: memory.jobs,
  };
}

/**
 * A turn that only Claude Code's idle status says ended: it waits for the owner.
 * @param memory - The memory of the turn the hooks never saw end.
 * @returns Waiting for you, or Working while a job listed at the last turn end may still run; an idle status means no sub-agent runs.
 */
export function endTurnUnseen(memory: StateMemory): StateMemory {
  return derive({ ...initialStateMemory("asks"), jobs: memory.jobs });
}

/** Opens a dialog for an event that asks the owner something; other notifications change nothing. */
function reduceDialogOpen(memory: StateMemory, event: HookEvent): StateMemory {
  if (event.hook_event_name !== "Notification") {
    return derive({
      ...memory,
      dialogs: [...memory.dialogs, { toolName: event.tool_name }],
    });
  }
  if (OWNER_DIALOGS.has(event.notification_type ?? "")) {
    // The notification of a dialog the request already named must not replace its tool name.
    return memory.dialogs.length > 0
      ? memory
      : derive({ ...memory, dialogs: [{}] });
  }
  return event.notification_type === "elicitation_complete"
    ? derive({
        ...memory,
        dialogs: closeDialog(memory.dialogs, undefined, true),
      })
    : memory;
}

const CLOSED_KEPT = 50;

/** Events that end something a sub-agent started; they never mean it runs. */
const CLOSING_EVENTS = new Set([
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionDenied",
]);

/** Removes one dialog: the one naming `toolName`, else (when `orUnnamed`) one that names no tool. */
function closeDialog(
  dialogs: StateMemory["dialogs"],
  toolName: string | undefined,
  orUnnamed: boolean,
): StateMemory["dialogs"] {
  let at = dialogs.findIndex((dialog) => dialog.toolName === toolName);
  if (at < 0 && orUnnamed) at = dialogs.findIndex((d) => !d.toolName);
  return at < 0 ? dialogs : dialogs.filter((_, index) => index !== at);
}

function startTool(memory: StateMemory, id: string | undefined): string[] {
  return id && !memory.closed.includes(id)
    ? [...memory.inFlight, id]
    : memory.inFlight;
}

function finishTool(
  memory: StateMemory,
  id: string | undefined,
): Pick<StateMemory, "inFlight" | "closed"> {
  return {
    inFlight: memory.inFlight.filter((open) => open !== id),
    closed: id ? [...memory.closed, id].slice(-CLOSED_KEPT) : memory.closed,
  };
}

/** A tool ended (success or failure): it leaves the in-flight set and closes its own dialog. */
function reduceFinished(memory: StateMemory, event: HookEvent): StateMemory {
  return derive({
    base: "thinking",
    result: memory.result,
    subagents: memory.subagents,
    jobs: memory.jobs,
    ...finishTool(memory, event.tool_use_id),
    dialogs: closeDialog(memory.dialogs, event.tool_name, false),
  });
}

/** Records a sub-agent as running. */
function trackAgent(memory: StateMemory, agentId: string): StateMemory {
  if (memory.subagents.includes(agentId)) return memory;
  return { ...memory, subagents: [...memory.subagents, agentId] };
}

/** Takes a sub-agent off the running list; a newer event of it puts it back. */
function stopAgent(memory: StateMemory, agentId: string): StateMemory {
  return derive({
    ...memory,
    subagents: memory.subagents.filter((id) => id !== agentId),
  });
}

/**
 * Subagent tools keep the parent working and a subagent's dialog blocks the parent; after the turn ended, a running
 * sub-agent alone keeps the desk working, and its tools and dialogs change nothing.
 */
function reduceSubagent(memory: StateMemory, event: HookEvent): StateMemory {
  const agentId = event.agent_id;
  if (!agentId) return memory;
  if (event.hook_event_name === "SubagentStop") {
    const stopped = stopAgent(memory, agentId);
    // Its own list names the stopping sub-agent as running.
    const listed = listedJobs(event)?.filter(({ id }) => id !== agentId);
    return listed ? derive({ ...stopped, jobs: listed }) : stopped;
  }
  // A hook's stamp is taken after node starts, so a tool's finish can land after the stop that follows it; only a start wakes a sub-agent
  if (
    CLOSING_EVENTS.has(event.hook_event_name) &&
    !memory.subagents.includes(agentId)
  ) {
    return memory.base === "waiting"
      ? memory
      : reduceSubagentTool(memory, event);
  }
  // A sub-agent stops to wait on its own background job and wakes when it ends, so a newer event means it runs again
  const tracked = trackAgent(memory, agentId);
  if (tracked.base === "waiting") return derive(tracked);
  return reduceSubagentTool(tracked, event);
}

/** A sub-agent's tool and dialog events during a turn. */
function reduceSubagentTool(
  memory: StateMemory,
  event: HookEvent,
): StateMemory {
  const id = event.tool_use_id;
  switch (event.hook_event_name) {
    case "PermissionRequest":
    case "Notification":
      return reduceDialogOpen(memory, event);
    case "PreToolUse":
      return id
        ? derive({ ...memory, inFlight: startTool(memory, id) })
        : memory;
    case "PostToolUse":
    case "PostToolUseFailure":
      return id
        ? derive({
            ...memory,
            ...finishTool(memory, id),
            dialogs: closeDialog(memory.dialogs, event.tool_name, false),
          })
        : memory;
    case "PermissionDenied":
      return derive({
        ...memory,
        dialogs: closeDialog(memory.dialogs, event.tool_name, true),
      });
    default:
      return memory;
  }
}

/**
 * Applies an event stamped before one already applied: only a close changes anything, so a straggler never moves the room back.
 * @param memory - The memory so far.
 * @param event - The late event.
 * @returns The memory with the event's own tool or dialog closed; the base and every other open tool are kept.
 */
export function reduceLate(memory: StateMemory, event: HookEvent): StateMemory {
  switch (event.hook_event_name) {
    case "SubagentStop":
      return event.agent_id ? stopAgent(memory, event.agent_id) : memory;
    case "PostToolUse":
    case "PostToolUseFailure":
      return derive({
        ...memory,
        ...finishTool(memory, event.tool_use_id),
        dialogs: closeDialog(memory.dialogs, event.tool_name, false),
      });
    case "PermissionDenied":
      return derive({
        ...memory,
        dialogs: closeDialog(memory.dialogs, event.tool_name, true),
      });
    default:
      return memory;
  }
}

/**
 * Brings a session's state in line with the registry's status.
 * @param memory - What the hooks established so far.
 * @param status - Claude Code's own status for the session.
 * @returns The new memory; `busy` never demotes a state the hooks know better.
 */
export function applyRegistryStatus(
  memory: StateMemory,
  status: "idle" | "busy" | "waiting",
): StateMemory {
  switch (status) {
    case "idle":
      // After a turn ended, idle closes any dialog but keeps what the turn left for the owner.
      return memory.base === "waiting"
        ? derive({ ...memory, dialogs: [], subagents: [] })
        : initialStateMemory();
    case "waiting":
      return derive({
        ...memory,
        dialogs: memory.dialogs.length > 0 ? memory.dialogs : [{}],
      });
    case "busy":
      // Busy after a dialog opened means the owner answered it.
      return memory.base === "waiting" || memory.dialogs.length > 0
        ? derive({ ...memory, base: "thinking", dialogs: [] })
        : memory;
  }
}
