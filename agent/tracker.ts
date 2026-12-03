import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { ObjectId } from "mongodb";
import {
  firstRealMessage,
  requestOf,
  resolveDeskName,
} from "../src/shared/desk-name";
import { type HookEvent, hookEventSchema } from "../src/shared/hook-events";
import type { SessionState } from "../src/shared/session-state";
import type { FolderRecorder } from "./folders";
import type { KanbanCards } from "./kanban-cards";
import type { KanbanCard } from "./kanban-watch";
import type { RestRoom, StoredKept, StoredSession } from "./kept";
import {
  findRegistryEntry,
  isRegistryReadable,
  isShownEntry,
  pickEntry,
  type RegistryEntry,
} from "./registry";
import {
  RepoLookupError,
  type RepoResolver,
  type ResolvedRepo,
} from "./repo-resolver";
import {
  applyRegistryStatus,
  initialStateMemory,
  reduceLate,
  reduceState,
  type StateMemory,
  setTurnResult,
} from "./session-state";
import {
  closeRunning,
  type FinishedStep,
  initialStepMemory,
  reduceSteps,
  type StepMemory,
} from "./steps";
import {
  readAwaySummary,
  readTranscriptSeed,
  transcriptPath,
} from "./transcript";
import type { TurnClassifier } from "./turn-classifier";
import { strongerResult, type TurnResult } from "./turn-result";
import type { SessionWriter, StepDoc } from "./writer";

/** What the registry and the transcript know about a session that was running before the agent started. */
export interface SeedSession {
  sessionId: string;
  cwd: string;
  /** The registry's folder for the session, which a later `cd` never changes. */
  startCwd?: string;
  startedAt?: number;
  registryName?: string;
  status?: "idle" | "busy" | "waiting";
  /** When the registry last changed `status`. */
  statusUpdatedAt?: number;
  /** The `stateSince` a previous run stored, used when the registry gives no status time. */
  storedStateSince?: number;
  /** The state a previous run stored: a finished one is kept on restart, and it says whether `storedStateSince` still applies. */
  storedState?: SessionState;
  /** The `stateSince` of the Review the owner moved to Idle, as stored. */
  storedReviewSeenAt?: number;
  /** When the owner moved that Review to Idle, as stored. */
  storedReviewClearedAt?: number;
  /** The `stateSince` of the Idle the owner moved to Review, as stored. */
  storedReviewRaisedAt?: number;
  firstMessage?: string;
  /** The original request: the typed first message, up to 2,000 characters. */
  request?: string;
  /** The description a previous run stored. */
  description?: string;
  descriptionFrom?: "summary" | "card";
  hadPrompt: boolean;
  bridgeSessionId?: string;
  /** What the newest turn, already ended, left for the owner. */
  result?: TurnResult;
  /** That turn's last answer, checked with Haiku when the owner set a key. */
  answer?: string;
  process?: { pid?: number; procStart?: string };
  /** Repos the session worked in, as stored on a previous run (never shrinks). */
  tags?: TagDoc[];
  /** The keep-at-desk mark a previous run stored. */
  kept?: "hired" | "woken";
  /** Folders its transcript says it worked in, resolved to repos before the session is published. */
  stepDirs?: string[];
}

/** A repo tag as stored and sent: a display name, an opaque key and the parent folder's name, never a path. */
export interface TagDoc {
  name: string;
  key: string;
  /** Absent on tags stored before it existed. */
  parent?: string;
}

export interface TrackerOptions {
  home: string;
  machineId: string;
  machineName: string;
  reorderMs: number;
  now: () => number;
  writer: SessionWriter;
  /** Records each start folder; absent in tests that do not need it. */
  folders?: FolderRecorder;
  /** Finds the repo of a step folder; absent in tests that do not need tags. */
  repos?: RepoResolver;
  /** Decides with Haiku whether a finished answer asks the owner to reply; absent when the owner set no Anthropic key. */
  turnClassifier?: TurnClassifier;
  /** Fetches a session's AI-Kanban card for its description; absent in tests that do not need it. */
  kanbanCards?: KanbanCards;
  /** Told when a kept window's mark moves to another conversation. */
  onKeptMoved?: (fromId: string, toId: string) => void;
  /** Receives one line for each session a reconcile pass ends; never a message or a folder. */
  log?: (message: string) => void;
}

interface Tracked {
  buffer: HookEvent[];
  timer?: NodeJS.Timeout;
  cwd?: string;
  /** Where the session started: the registry's folder, else the first main-thread event's. */
  startCwd?: string;
  cwdHookTs: number;
  bridgeSessionId?: string;
  bridgeHookTs: number;
  startedAt?: number;
  interactive: boolean;
  firstMessage?: string;
  /** The original request: the typed first message, up to 2,000 characters. */
  request?: string;
  /** What the session is about, for search: Claude Code's latest away summary, else its card's text. */
  description?: string;
  /** Where the description came from; an away summary is never replaced by card text. */
  descriptionFrom?: "summary" | "card";
  /** The card and pointer stamp last fetched, so each change of the card is fetched once. */
  cardKey?: string;
  /** Where its transcript is, once found, so each prompt's read skips the folder search. */
  transcriptPath?: string;
  /** Undefined while unknown: a conversation resumed from an earlier agent run keeps the stored value. */
  hadPrompt?: boolean;
  registryName?: string;
  memory: StateMemory;
  steps: StepMemory;
  /** Finished steps not yet handed to the writer. */
  unwritten: StepDoc[];
  endedAt?: number;
  endedHookTs?: number;
  /** What ended the session, set with `endedAt`: only an end made by a reconcile check is undone when its process turns out alive. */
  endedBy?: EndedBy;
  /** Wall-clock time of the newest event received, for evicting held sessions. */
  lastActivityAt: number;
  /** Counts every change to the turn state except an idle status after the turn already ended, so a late Haiku verdict can tell its turn is still the current one. */
  epoch: number;
  /** What the plain rule found for the turn's Stops, before the classifier downgrade; a follow-up Stop carries it. */
  plainResult: TurnResult;
  /** `hookTs` of the newest event applied, to tell stragglers. */
  lastHookTs: number;
  /** `hookTs` of the newest event that changed the state; a registry status only overrides hooks older than itself. */
  stateHookTs: number;
  /** `statusUpdatedAt` of the registry status applied since a hook last changed the state, so a check does not apply the same status again. */
  statusTs: number;
  /** The process behind the session, as the registry last recorded it; after a check ends the session, the process that check judged gone. */
  process?: { pid?: number; procStart?: string };
  /** The last process a check found alive, kept apart from `process` so one misread entry cannot erase it. */
  seenAlive?: { pid: number; procStart?: string };
  /** Repos worked in so far; only grows. */
  tags: TagDoc[];
  /** Set while the owner keeps the session at its desk. */
  kept?: "hired" | "woken";
  /** Set when the conversation closed without a dismiss: it waits at its desk for the owner to wake it. */
  asleep?: true;
  /** Set by a dismiss, so the conversation goes home when its process ends instead of sleeping. */
  dismissed?: true;
  /** Set from the moment the office opens the window until Claude Code registers: whether it waits at the trust question or is just starting. */
  launchWait?: "waiting" | "starting";
  /** Set from the moment the office opens a window until the owner's first prompt in it: the result the desk keeps when Claude Code starts there, which would otherwise reset it. */
  launchResult?: TurnResult;
  /** Set by a restart that could not read the registry: whether the window still runs is unknown until the registry can be read. */
  unverified?: boolean;
  /** When the office opened the window `launchWait` is waiting on, by the Mac's clock. */
  launchedAt?: number;
  /** The name a previous run stored, used until a better one is known. */
  storedDeskName?: string;
  /** The room last published (Working and Thinking are one), to tell when the session changes room. */
  publishedRoom?: string;
  /** When the session entered `publishedRoom`, by the Mac's clock. */
  stateSince?: number;
}

/**
 * What a seeded session's stored state says its finished turn left, when the stored state is a finished one.
 * @param seed - The session being seeded.
 * @returns The stored result, whatever the transcript tail says. Undefined when the stored state was a busy one or missing.
 */
function storedResult(seed: SeedSession): TurnResult | undefined {
  const stored: string | undefined = seed.storedState;
  if (stored === undefined) return undefined;
  if (stored === "review" || stored === "waitingForYou") {
    // The owner moved that very Review or question to Idle; a later one has another time and is not cleared.
    const cleared =
      seed.storedReviewSeenAt !== undefined &&
      seed.storedReviewSeenAt === seed.storedStateSince;
    if (cleared) return "nothing";
    return stored === "review" ? "reports" : "asks";
  }
  // "waiting" is the old name of Idle.
  return stored === "idle" || stored === "waiting" ? "nothing" : undefined;
}

/**
 * The room a published state puts a session in, for telling a room change from a wording change.
 * @param state - The published state.
 * @returns The state, with Thinking counted as Working.
 */
function roomOf(state: SessionState): string {
  return state === "thinking" ? "working" : state;
}

/**
 * The state a desk publishes.
 * @param tracked - The desk's state.
 * @param launching - What a window the office opened is waiting on, when it has not registered yet.
 * @param notRunning - Whether a kept or sleeping desk's process has ended.
 * @returns A window waiting at the Mac (Needs permission) or starting (Waiting for you), a desk that stopped without a dismiss (Waiting for you, until the owner wakes it), a went-home session, or the live state.
 */
function publishedState(
  tracked: Tracked,
  launching: Tracked["launchWait"],
  notRunning: boolean,
): SessionState {
  if (launching) {
    return launching === "waiting" ? "needsPermission" : "waitingForYou";
  }
  if (notRunning) return "waitingForYou";
  return tracked.endedAt === undefined ? tracked.memory.state : "wentHome";
}

/**
 * Whether a conversation that just closed sleeps at its desk; one that never got a prompt has nothing to wake into.
 * @param tracked - The conversation's state.
 * @returns True to keep it at its desk, undefined to send it home.
 */
function asleepOnClose(tracked: Tracked): true | undefined {
  return tracked.hadPrompt === true && !tracked.dismissed ? true : undefined;
}

/**
 * The turn result that puts a woken desk back in the room it closed from.
 * @param room - The stored room; absent on rows stored before rooms were kept.
 * @returns Asks for Waiting for you, reports for Review, else nothing (Idle).
 */
function resultOfRoom(room: RestRoom | undefined): TurnResult {
  if (room === "waitingForYou") return "asks";
  return room === "review" ? "reports" : "nothing";
}

/**
 * The real path of a folder, so it compares with the paths git reports.
 * @param path - A folder, which may be gone.
 * @returns The resolved path, or the input when it cannot be resolved.
 */
function realpathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Finished steps kept per session while nothing has been written; older ones are dropped. */
const MAX_UNWRITTEN_STEPS = 500;
/** How long a session that never became interactive is kept after its last event. */
const HELD_TTL_MS = 10 * 60_000;
/** How long a window the office opened may go without a registry entry or hook before its desk shows Not running. */
const LAUNCH_WAIT_LIMIT_MS = 30 * 60_000;

/** What ended a session: a reconcile check, its end hook, the agent finding it gone at start-up, a dismiss, or a launch that never registered. */
type EndedBy = "reconcile" | "endHook" | "restart" | "dismiss" | "launchGaveUp";

/** What a second look at a process found. */
interface Recheck {
  /** The process looked at. */
  process: { pid: number; procStart?: string };
  running: boolean;
  /** Its start time as its own `ps -p` read it; undefined when no such process exists. */
  started?: string;
}

/** Tells whether the process the registry recorded is still the one running. */
export type IsRunning = (process: {
  pid?: number;
  procStart?: string;
}) => boolean;

/** A second look at a process a reconcile pass calls gone, outside that pass's process table. */
export interface ProcessProbe {
  /** The start time the pass's process table lists for a pid. */
  tableStart(pid: number): string | undefined;
  /** Looks the process up again on its own: whether it is still the recorded one, and the start time read. */
  recheck(process: { pid?: number; procStart?: string }): {
    running: boolean;
    started?: string;
  };
}

/**
 * Turns hook events into session snapshots: applies them in `hookTs` order after a short reorder
 * window, ignores stragglers of an ended session, and publishes interactive sessions only.
 */
export class SessionTracker {
  private readonly sessions = new Map<string, Tracked>();
  private readonly cards = new Map<string, KanbanCard>();
  /** Repo lookups still running; `flush` waits for them and `stop` drops them. */
  private readonly pending = new Set<Promise<void>>();
  /** Turn-end checks still waiting for Haiku. */
  private readonly checking = new Set<Promise<void>>();
  private stopped = false;
  /** The liveness check of the latest reconcile pass, so lookups outside it also prefer a live entry. */
  private isRunning?: IsRunning;

  constructor(private readonly options: TrackerOptions) {}

  /**
   * Accepts one event from the hook; anything that is not a valid allowlisted event is dropped.
   * @param raw - The parsed JSON body.
   */
  ingest(raw: unknown): void {
    const parsed = hookEventSchema.safeParse(raw);
    if (!parsed.success) return;
    const event = parsed.data;
    const tracked = this.track(event.session_id);
    tracked.lastActivityAt = this.options.now();
    tracked.buffer.push(event);
    if (tracked.timer) return;
    tracked.timer = setTimeout(
      () => this.drain(event.session_id),
      this.options.reorderMs,
    );
    tracked.timer.unref();
  }

  /**
   * Records the AI-Kanban card of a session (or its removal) and republishes the session.
   * @param sessionId - The session the card belongs to.
   * @param card - The card, or undefined when its file is gone.
   */
  setCard(sessionId: string, card: KanbanCard | undefined): void {
    if (card) this.cards.set(sessionId, card);
    else this.cards.delete(sessionId);
    const tracked = this.sessions.get(sessionId);
    if (tracked) this.publish(sessionId, tracked);
  }

  /**
   * Publishes sessions that were already running, which no hook event announced.
   * @param seeds - Interactive sessions that are alive.
   * @returns Once their repo tags are resolved and the sessions are handed to the writer.
   */
  async seed(seeds: SeedSession[]): Promise<void> {
    for (const seed of seeds) {
      const tracked = this.track(seed.sessionId);
      tracked.interactive = true;
      tracked.process = seed.process;
      // Seeds are sessions found alive.
      tracked.seenAlive =
        seed.process?.pid === undefined
          ? undefined
          : { pid: seed.process.pid, procStart: seed.process.procStart };
      tracked.cwd = seed.cwd;
      tracked.startCwd = seed.startCwd;
      tracked.startedAt = seed.startedAt;
      tracked.registryName = seed.registryName;
      tracked.firstMessage = seed.firstMessage;
      tracked.request = seed.request;
      tracked.description = seed.description;
      tracked.descriptionFrom = seed.descriptionFrom;
      tracked.hadPrompt = seed.hadPrompt;
      tracked.bridgeSessionId = seed.bridgeSessionId;
      tracked.kept = seed.kept;
      // A result only counts for a session the registry calls idle; busy and waiting say the turn goes on.
      const idle = (seed.status ?? "idle") === "idle";
      // A turn that already ended before this run keeps its stored state; only a turn that was still going gets sorted now.
      const storedTurn = idle ? storedResult(seed) : undefined;
      tracked.memory = applyRegistryStatus(
        initialStateMemory(
          idle
            ? (storedTurn ?? this.firstResult(seed.result ?? "nothing"))
            : "nothing",
        ),
        seed.status ?? "idle",
      );
      tracked.tags = [...(seed.tags ?? [])];
      if (idle && storedTurn === undefined) {
        this.checkTurnEnd(
          seed.sessionId,
          tracked,
          seed.answer,
          seed.result ?? "nothing",
          "nothing",
        );
      }
      // A restart keeps the registry's own time in the status, so long-running sessions do not read 0s.
      tracked.publishedRoom = roomOf(tracked.memory.state);
      const sameRoom =
        seed.storedState !== undefined &&
        roomOf(seed.storedState) === tracked.publishedRoom;
      // A Review or Waiting for you the owner moved to Idle keeps counting Idle from the move, also after a second restart.
      const movedAt =
        storedTurn === "nothing" &&
        seed.storedReviewClearedAt !== undefined &&
        (seed.storedState === "review" ||
          seed.storedState === "waitingForYou" ||
          seed.storedStateSince === seed.storedReviewClearedAt)
          ? seed.storedReviewClearedAt
          : undefined;
      // A Review or Waiting for you keeps its stored time: Move to Idle names it by that time.
      const sameReview =
        (seed.storedState === "review" ||
          seed.storedState === "waitingForYou") &&
        tracked.memory.state === seed.storedState
          ? seed.storedStateSince
          : undefined;
      // So does an Idle the owner moved to Review, whose move is keyed to that time.
      const raisedIdle =
        seed.storedState === "idle" &&
        tracked.memory.state === "idle" &&
        seed.storedReviewRaisedAt !== undefined &&
        seed.storedReviewRaisedAt === seed.storedStateSince
          ? seed.storedStateSince
          : undefined;
      tracked.stateSince =
        movedAt ??
        sameReview ??
        raisedIdle ??
        seed.statusUpdatedAt ??
        (sameRoom ? seed.storedStateSince : undefined) ??
        this.options.now();
    }
    // Tags are resolved before anything is published, so a restart never publishes tag-less sessions.
    await Promise.all(
      seeds.flatMap((seed) =>
        (seed.stepDirs ?? []).map((dir) =>
          this.lookUp(seed.sessionId, this.track(seed.sessionId), dir, false),
        ),
      ),
    );
    for (const seed of seeds) {
      this.publish(seed.sessionId, this.track(seed.sessionId));
    }
  }

  /**
   * Restores desks that no live registry entry matches: closed windows as desks marked not running (a conversation started by hand sleeps), and windows that never registered as waiting or starting again.
   * @param desks - The stored desks that stay when their process is gone.
   * @param endedAt - When their processes are taken to have ended, for desks not already marked.
   */
  seedKept(desks: StoredKept[], endedAt: number): void {
    for (const desk of desks) {
      const tracked = this.track(desk.sessionId);
      // A window that never registered keeps waiting for its registry entry instead of showing as closed.
      tracked.interactive = desk.launchWait === undefined;
      tracked.launchWait = desk.launchWait;
      tracked.kept = desk.kept;
      tracked.asleep = desk.kept === undefined ? true : undefined;
      tracked.cwd = desk.cwd;
      tracked.startCwd = desk.startCwd;
      tracked.startedAt = desk.startedAt.getTime();
      tracked.hadPrompt = desk.hadPrompt;
      tracked.tags = [...desk.tags];
      tracked.storedDeskName = desk.deskName;
      tracked.description = desk.description;
      tracked.descriptionFrom = desk.descriptionFrom;
      this.seedFirstMessage(tracked, desk.sessionId);
      // The row's room time is when the window opened, since a launching desk's room never changes.
      if (desk.launchWait !== undefined) {
        tracked.launchedAt = (desk.stateSince ?? desk.startedAt).getTime();
        this.awaitPrompt(
          tracked,
          desk.kept === "woken" ? resultOfRoom(desk.restRoom) : "asks",
        );
        if (desk.stateSince) {
          tracked.publishedRoom =
            desk.launchWait === "waiting" ? "needsPermission" : "waitingForYou";
          tracked.stateSince = desk.stateSince.getTime();
        }
      }
      if (
        desk.launchWait === undefined &&
        isRegistryReadable(this.options.home)
      ) {
        tracked.endedAt = endedAt;
        tracked.endedHookTs = endedAt;
        tracked.endedBy = "restart";
      } else if (desk.launchWait === undefined) {
        // No entry can be called missing without a readable registry, so the desk keeps running until a pass can tell.
        tracked.unverified = true;
      }
      // A desk already marked keeps the time its window closed.
      if (desk.notRunning && desk.stateSince) {
        tracked.publishedRoom = "notRunning";
        tracked.stateSince = desk.stateSince.getTime();
      }
      this.publish(desk.sessionId, tracked);
    }
  }

  /**
   * Tracks a session the office just opened in a Terminal window and publishes its desk as waiting at the Mac or starting.
   * @param hire - The session, its start folder, when its window opened, its first message and whether the folder is trusted.
   */
  trackHired(hire: {
    sessionId: string;
    folder: string;
    launchedAt: number;
    /** The first message, used only to name the desk; absent for a blank hire. */
    message?: string;
    /** Whether Claude Code trusts the folder; undefined when the Mac cannot tell. */
    trusted: boolean | undefined;
  }): void {
    const tracked = this.track(hire.sessionId);
    tracked.cwd = hire.folder;
    tracked.startCwd = hire.folder;
    tracked.startedAt = hire.launchedAt;
    tracked.launchedAt = hire.launchedAt;
    tracked.kept = "hired";
    // An unknown trust is shown as waiting: a window stopped at the question is the one thing the owner must act on.
    tracked.launchWait = hire.trusted === true ? "starting" : "waiting";
    this.awaitPrompt(tracked, "asks");
    // A blank hire is named like any session: from its first typed prompt, else the folder.
    if (hire.message !== undefined) {
      tracked.firstMessage = firstRealMessage(hire.message);
      tracked.request = requestOf(hire.message);
    }
    this.publish(hire.sessionId, tracked);
  }

  /**
   * Brings a conversation back to its desk in a window the office just opened, waiting at the Mac or starting.
   * @param wake - The conversation, its start folder, when its window opened, whether the folder is trusted, and its stored row when this run has not tracked it.
   */
  trackWoken(wake: {
    sessionId: string;
    folder: string;
    launchedAt: number;
    trusted: boolean | undefined;
    stored?: StoredSession;
  }): void {
    const known = this.sessions.has(wake.sessionId);
    const tracked = this.track(wake.sessionId);
    if (known) {
      // The old process is gone; the window about to register is a new one.
      this.reopen(tracked);
      tracked.process = undefined;
      tracked.seenAlive = undefined;
      tracked.publishedRoom = undefined;
    } else {
      const { stored } = wake;
      tracked.cwd = stored?.cwd ?? wake.folder;
      tracked.startCwd = stored?.startCwd ?? wake.folder;
      tracked.startedAt = stored?.startedAt.getTime() ?? wake.launchedAt;
      tracked.hadPrompt = stored?.hadPrompt;
      tracked.tags = [...(stored?.tags ?? [])];
      tracked.storedDeskName = stored?.deskName;
      tracked.description = stored?.description;
      tracked.descriptionFrom = stored?.descriptionFrom;
      this.seedFirstMessage(tracked, wake.sessionId);
    }
    tracked.interactive = false;
    tracked.launchedAt = wake.launchedAt;
    tracked.kept = "woken";
    tracked.launchWait = wake.trusted === true ? "starting" : "waiting";
    this.awaitPrompt(tracked, resultOfRoom(wake.stored?.restRoom));
    this.publish(wake.sessionId, tracked);
  }

  /**
   * Holds a desk the office just opened a window for in a room until the owner's first prompt there.
   * @param tracked - The desk's state.
   * @param result - Asks (Waiting for you) for a hire; for a wake, the room the conversation closed from.
   */
  private awaitPrompt(tracked: Tracked, result: TurnResult): void {
    tracked.memory = initialStateMemory(result);
    tracked.launchResult = result;
    // A Haiku verdict still pending for the old window's last turn must not replace the wait.
    tracked.epoch += 1;
  }

  /**
   * Whether a window the office opened for the session has not registered yet.
   * @param sessionId - The session.
   * @returns True while its desk is waiting at the Mac or starting.
   */
  isLaunching(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.launchWait !== undefined;
  }

  /**
   * Whether the office keeps the session at its desk.
   * @param sessionId - The session.
   * @returns True while the kept mark is on.
   */
  isKept(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.kept !== undefined;
  }

  /**
   * Whether a closed conversation sleeps at its desk; an office-opened desk can be both asleep and kept, so check `isKept` before treating it as one the office did not open.
   * @param sessionId - The session.
   * @returns True while it waits to be woken.
   */
  isAsleep(sessionId: string): boolean {
    const tracked = this.sessions.get(sessionId);
    return tracked?.asleep === true && tracked.endedAt !== undefined;
  }

  /**
   * Stops keeping a session at its desk: a desk with nothing running behind it goes home now, a running one when its process ends.
   * @param sessionId - The kept or sleeping session.
   */
  clearKept(sessionId: string): void {
    const tracked = this.sessions.get(sessionId);
    if (!tracked?.kept && !tracked?.asleep) return;
    const wasWoken = tracked.kept === "woken";
    tracked.kept = undefined;
    tracked.asleep = undefined;
    tracked.dismissed = true;
    const entry =
      tracked.launchWait !== undefined ? this.entryOf(sessionId) : undefined;
    if (
      entry &&
      isShownEntry(entry) &&
      (!wasWoken || this.isRunning?.(entry) === true)
    ) {
      // The window started before the next registry pass saw it, so the desk is running and only loses its mark.
      this.adoptEntry(tracked, entry);
    } else if (tracked.launchWait !== undefined) {
      // No process registered, so nothing runs behind the desk; clearing the wait is what lets a later wake pass `isLaunching`.
      tracked.launchWait = undefined;
      tracked.interactive = true;
      tracked.endedAt = this.options.now();
      tracked.endedBy = "dismiss";
    } else if (tracked.endedAt !== undefined) {
      // The went-home time is the dismiss, not when the window closed.
      tracked.endedAt = this.options.now();
      tracked.endedHookTs = undefined;
      tracked.endedBy = "dismiss";
    }
    this.publish(sessionId, tracked);
  }

  /**
   * Corrects what hooks could not see: a session whose process is gone goes home, one a check wrongly ended comes back, and a fresher registry status replaces a stale state.
   * @param entries - The registry as it is now.
   * @param isRunning - Whether a recorded process is still the one running.
   * @param probe - Confirms a process the pass calls gone before its session ends; absent in tests whose processes all run.
   */
  reconcile(
    entries: RegistryEntry[],
    isRunning: IsRunning,
    probe?: ProcessProbe,
  ): void {
    this.isRunning = isRunning;
    for (const [sessionId, tracked] of this.sessions) {
      if (!tracked.interactive) {
        // A held session is re-checked here too: its registry entry may have appeared since its last event.
        this.publish(sessionId, tracked);
        this.giveUpLaunch(sessionId, tracked);
        if (this.shouldEvictHeld(sessionId, tracked)) {
          clearTimeout(tracked.timer);
          this.sessions.delete(sessionId);
        }
        continue;
      }
      if (tracked.endedAt !== undefined) {
        this.readopt(sessionId, tracked, entries, isRunning);
        continue;
      }
      // A hidden `claude -p` run of the same conversation must not lend its name, folder or link to the desk.
      const entry = pickEntry(
        entries.filter(
          (candidate) =>
            candidate.sessionId === sessionId && isShownEntry(candidate),
        ),
        (candidate) => isRunning(candidate),
      );
      const process = entry
        ? { pid: entry.pid, procStart: entry.procStart }
        : tracked.process;
      tracked.process = process;
      // The first readable registry settles a desk the restart could not judge.
      if (tracked.unverified && isRegistryReadable(this.options.home)) {
        tracked.unverified = undefined;
        if (!entry) {
          this.logEnd(
            sessionId,
            "no registry entry after the agent restarted",
            { process },
            probe,
          );
          tracked.endedAt = this.options.now();
          tracked.endedHookTs = this.options.now();
          tracked.endedBy = "reconcile";
          tracked.asleep = asleepOnClose(tracked);
          this.publish(sessionId, tracked);
          continue;
        }
      }
      // A `--resume` elsewhere gives the registry a new start folder.
      if (entry?.cwd && entry.cwd !== tracked.startCwd) {
        tracked.startCwd = entry.cwd;
        this.publish(sessionId, tracked);
      }
      // A /rename after the session appeared only reaches the registry file.
      if (entry && entry.name !== tracked.registryName) {
        tracked.registryName = entry.name;
        this.publish(sessionId, tracked);
      }
      // The registry is the source of truth for the Remote Control link.
      if (entry && entry.bridgeSessionId !== tracked.bridgeSessionId) {
        tracked.bridgeSessionId = entry.bridgeSessionId;
        this.publish(sessionId, tracked);
      }
      // /clear gives the same process a new session id without a SessionEnd for the old one; an entry read without a pid still leaves the process seen alive to compare.
      const known =
        tracked.process?.pid !== undefined
          ? tracked.process
          : tracked.seenAlive;
      const replaced =
        !entry &&
        known?.pid !== undefined &&
        known.procStart !== undefined &&
        entries.some(
          (other) =>
            other.pid === known.pid && other.procStart === known.procStart,
        );
      // A kept window that switches conversation keeps its desk; only the conversation it ran ends.
      if (replaced && tracked.kept && known) {
        const next = entries.find(
          (other) =>
            other.pid === known.pid && other.procStart === known.procStart,
        );
        if (next) this.moveKept(sessionId, tracked, next);
      }
      // A resumed session whose process is not listed yet cannot be judged; the next pass will.
      if (!process && !replaced) continue;
      const running = process !== undefined && isRunning(process);
      if (running && process.pid !== undefined) {
        tracked.seenAlive = { pid: process.pid, procStart: process.procStart };
      }
      const recheck =
        running || replaced ? undefined : this.recheck(tracked, process, probe);
      if (replaced || (!running && !recheck?.running)) {
        this.logEnd(
          sessionId,
          replaced ? "replaced by another session in its process" : undefined,
          recheck ?? { process },
          probe,
        );
        tracked.endedAt = this.options.now();
        tracked.endedHookTs = this.options.now();
        tracked.endedBy = "reconcile";
        // A /clear replaced the conversation while its window stayed open, so it goes home
        tracked.asleep = replaced ? undefined : asleepOnClose(tracked);
        // The process judged gone (the one seen alive when the entry gave no pid), so a later check can tell when that same process is listed alive again.
        tracked.process =
          process?.pid !== undefined ? process : (recheck?.process ?? process);
        // Nothing will report the tools that were mid-run when the process vanished.
        this.addSteps(tracked, sessionId, closeRunning(tracked.steps));
        this.publish(sessionId, tracked);
        continue;
      }
      // Claude Code's own status wins only when it is newer than anything the hooks said.
      if (
        entry?.status &&
        (entry.statusUpdatedAt ?? -Infinity) >
          Math.max(tracked.stateHookTs, tracked.statusTs)
      ) {
        // Idle after a turn the hooks never saw end: the transcript tail sorts how it ended.
        const turnEnded =
          entry.status === "idle" && tracked.memory.base === "thinking";
        const ended = turnEnded
          ? readTranscriptSeed(this.options.home, sessionId)
          : undefined;
        // Idle after a turn that already ended starts nothing new, so a pending Haiku answer for that turn still applies.
        if (entry.status !== "idle" || tracked.memory.base !== "waiting") {
          tracked.epoch += 1;
        }
        tracked.statusTs = entry.statusUpdatedAt ?? -Infinity;
        tracked.memory = ended
          ? initialStateMemory(this.firstResult(ended.result))
          : applyRegistryStatus(tracked.memory, entry.status);
        if (ended) {
          this.checkTurnEnd(
            sessionId,
            tracked,
            ended.answer,
            ended.result,
            "nothing",
          );
        }
        // The registry knows when the status changed; publish() would stamp the room with now.
        const room = roomOf(tracked.memory.state);
        if (tracked.endedAt === undefined && tracked.publishedRoom !== room) {
          tracked.publishedRoom = room;
          tracked.stateSince = entry.statusUpdatedAt ?? this.options.now();
        }
        this.publish(sessionId, tracked);
      }
    }
  }

  /**
   * Looks again at a process a pass called gone, since one bad registry read or table read must not end a live session.
   * @param tracked - The session's state.
   * @param process - The process the pass judged.
   * @param probe - The direct check; without one the pass's judgment stands.
   * @returns The first process found still running, else the last one seen alive (else the judged one) as found gone; undefined when there is nothing to look at.
   */
  private recheck(
    tracked: Tracked,
    process: Tracked["process"],
    probe: ProcessProbe | undefined,
  ): Recheck | undefined {
    if (!probe) return undefined;
    const seen = tracked.seenAlive;
    // A resume whose SessionStart never arrived runs in a new process, so the judged one is looked at too.
    const judged =
      process?.pid !== undefined &&
      (process.pid !== seen?.pid || process.procStart !== seen?.procStart)
        ? { pid: process.pid, procStart: process.procStart }
        : undefined;
    let first: Recheck | undefined;
    for (const looked of [seen, judged]) {
      if (!looked) continue;
      const result = { process: looked, ...probe.recheck(looked) };
      if (result.running) return result;
      first ??= result;
    }
    return first;
  }

  /**
   * Writes one line saying why a reconcile pass ended a session, so a wrong end can be traced; no message or folder is included.
   * @param sessionId - The session.
   * @param cause - Why the pass ended it, when not a process judged gone or reused.
   * @param judged - The process judged gone and, when it was looked at again, the start time its own `ps -p` read.
   * @param probe - Reads the start time the pass's table lists.
   */
  private logEnd(
    sessionId: string,
    cause: string | undefined,
    judged: { process: Tracked["process"]; started?: string },
    probe: ProcessProbe | undefined,
  ): void {
    const { log } = this.options;
    if (!log) return;
    const { process, started: psStart } = judged;
    const pid = process?.pid;
    const tableStart = pid === undefined ? undefined : probe?.tableStart(pid);
    const reason =
      cause ?? ((psStart ?? tableStart) === undefined ? "gone" : "pid reused");
    log(
      `claude-office agent: check ended session ${sessionId}: ${reason} (pid ${pid ?? "none"}, recorded start ${process?.procStart ?? "none"}, table start ${tableStart ?? "none"}, ps start ${psStart ?? "none"})`,
    );
  }

  /**
   * Restores the first message of a conversation this run never saw start, so the next prompt does not rename its desk.
   * @param tracked - The session's state.
   * @param sessionId - The session.
   */
  private seedFirstMessage(tracked: Tracked, sessionId: string): void {
    const transcript = readTranscriptSeed(this.options.home, sessionId);
    tracked.firstMessage = transcript.firstMessage;
    tracked.request = transcript.request;
  }

  /**
   * Takes the newest away summary from the end of the session's transcript as its description; none found keeps the old one.
   * @param tracked - The session's state.
   * @param sessionId - The session.
   */
  private readDescription(tracked: Tracked, sessionId: string): void {
    tracked.transcriptPath ??= transcriptPath(this.options.home, sessionId);
    if (!tracked.transcriptPath) return;
    const summary = readAwaySummary(tracked.transcriptPath);
    if (!summary) return;
    tracked.description = summary;
    tracked.descriptionFrom = "summary";
  }

  /**
   * Fetches the session's card text as its description when the card changed and no away summary set one.
   * @param sessionId - The session.
   * @param tracked - Its state.
   * @param card - Its card pointer, if any.
   */
  private refreshCardText(
    sessionId: string,
    tracked: Tracked,
    card: KanbanCard | undefined,
  ): void {
    const { kanbanCards } = this.options;
    // A session that lost its card loses the card's text
    if (!card?.cardId && tracked.descriptionFrom === "card") {
      tracked.description = undefined;
      tracked.descriptionFrom = undefined;
      tracked.cardKey = undefined;
    }
    if (!kanbanCards || !card?.cardId || tracked.descriptionFrom === "summary")
      return;
    // The tracking skill re-stamps the pointer after each progress note
    const key = `${card.cardId}:${card.lastMirroredAt ?? ""}`;
    if (tracked.cardKey === key) return;
    tracked.cardKey = key;
    const check: Promise<void> = kanbanCards
      .cardText(card.cardId)
      .then((result) => {
        // A failed fetch, a newer card change or an away summary keeps what the desk has
        if (
          this.stopped ||
          !result ||
          tracked.cardKey !== key ||
          tracked.descriptionFrom === "summary"
        )
          return;
        tracked.description = result.text;
        tracked.descriptionFrom = result.text ? "card" : undefined;
        this.publish(sessionId, tracked);
      })
      .finally(() => this.checking.delete(check));
    this.checking.add(check);
  }

  /**
   * Turns a window that never started Claude Code into a Not running desk once its wait is over.
   * @param sessionId - The session.
   * @param tracked - Its state.
   */
  private giveUpLaunch(sessionId: string, tracked: Tracked): void {
    if (
      tracked.interactive ||
      tracked.launchWait === undefined ||
      tracked.launchedAt === undefined ||
      this.options.now() - tracked.launchedAt <= LAUNCH_WAIT_LIMIT_MS
    ) {
      return;
    }
    tracked.launchWait = undefined;
    tracked.interactive = true;
    tracked.endedAt = this.options.now();
    tracked.endedBy = "launchGaveUp";
    // No end hook time, so any later SessionStart brings the desk back.
    tracked.endedHookTs = undefined;
    this.publish(sessionId, tracked);
  }

  /**
   * Brings an ended desk back when a live shown registry entry has its id: a kept or sleeping desk for another process (a resume, or an editor reopening it), and any desk a check ended for the very process it judged gone (a wrong end).
   * @param sessionId - The session.
   * @param tracked - Its state.
   * @param entries - The registry as it is now.
   * @param isRunning - Whether a recorded process is still the one running.
   */
  private readopt(
    sessionId: string,
    tracked: Tracked,
    entries: RegistryEntry[],
    isRunning: IsRunning,
  ): void {
    const endedByCheck = tracked.endedBy === "reconcile";
    const atDesk = tracked.kept !== undefined || tracked.asleep === true;
    if (!atDesk && !endedByCheck) return;
    const entry = pickEntry(
      entries.filter(
        (candidate) =>
          candidate.sessionId === sessionId &&
          isShownEntry(candidate) &&
          isRunning(candidate) &&
          // The process whose end hook just fired may still be listed for a moment, so for other ends only another process is a resume.
          (candidate.pid === tracked.process?.pid &&
          candidate.procStart === tracked.process?.procStart
            ? endedByCheck
            : atDesk),
      ),
    );
    if (!entry) return;
    const wrongEnd =
      entry.pid === tracked.process?.pid &&
      entry.procStart === tracked.process?.procStart;
    const { dismissed } = tracked;
    this.adoptEntry(tracked, entry);
    this.reopen(tracked, entry.status ?? "idle");
    // The same process never stopped, so the owner's dismiss still holds
    if (wrongEnd) tracked.dismissed = dismissed;
    this.publish(sessionId, tracked);
  }

  /**
   * Brings an ended desk back: no end time, a fresh state and no hook judged yet.
   * @param tracked - The desk's state.
   * @param status - The status a registry entry reports; absent when no entry speaks for the new process yet.
   */
  private reopen(tracked: Tracked, status?: RegistryEntry["status"]): void {
    tracked.endedAt = undefined;
    tracked.endedHookTs = undefined;
    tracked.endedBy = undefined;
    tracked.asleep = undefined;
    tracked.dismissed = undefined;
    tracked.memory = applyRegistryStatus(
      // A window the owner has not typed in yet keeps the room it was put in.
      initialStateMemory(tracked.launchResult ?? "nothing"),
      status ?? "idle",
    );
    tracked.stateHookTs = -Infinity;
    tracked.statusTs = -Infinity;
  }

  private entryOf(sessionId: string): RegistryEntry | undefined {
    const { isRunning } = this;
    return findRegistryEntry(
      this.options.home,
      sessionId,
      isRunning && ((entry) => isRunning(entry)),
    );
  }

  /**
   * Hands a kept window's mark to the conversation its process now runs.
   * @param fromId - The conversation the mark was on.
   * @param from - Its state.
   * @param entry - The registry entry the process now has.
   */
  private moveKept(fromId: string, from: Tracked, entry: RegistryEntry): void {
    const untracked = !this.sessions.has(entry.sessionId);
    const to = this.track(entry.sessionId);
    if (untracked) to.hadPrompt = undefined;
    to.interactive = true;
    to.kept = from.kept;
    to.process = { pid: entry.pid, procStart: entry.procStart };
    to.seenAlive = undefined;
    to.registryName = entry.name;
    to.bridgeSessionId = entry.bridgeSessionId;
    to.cwd ??= entry.cwd ?? from.cwd;
    to.startCwd ??= entry.cwd ?? from.startCwd;
    to.startedAt ??= entry.startedAt ?? this.options.now();
    // A resume into a session that had gone home brings its desk back, in the state the registry reports.
    if (to.endedAt !== undefined) this.reopen(to, entry.status ?? "idle");
    from.kept = undefined;
    this.options.onKeptMoved?.(fromId, entry.sessionId);
    this.publish(entry.sessionId, to);
  }

  /** A held session goes when the registry says it is not interactive, or it has been silent too long to still be waiting for its entry. */
  private shouldEvictHeld(sessionId: string, tracked: Tracked): boolean {
    if (tracked.interactive || tracked.timer || tracked.kept) return false;
    const entry = this.entryOf(sessionId);
    if (entry) return !isShownEntry(entry);
    // Without a registry the hooks alone show the session, so only an ended one can go.
    if (!isRegistryReadable(this.options.home) && tracked.endedAt === undefined)
      return false;
    return this.options.now() - tracked.lastActivityAt > HELD_TTL_MS;
  }

  /** Applies every buffered event now and waits for the writes to land. */
  async flush(): Promise<void> {
    for (const sessionId of this.sessions.keys()) this.drain(sessionId);
    // Events applied while waiting can add lookups, so wait until none is left; each republishes its session.
    while (this.pending.size > 0) await Promise.all([...this.pending]);
    await this.options.folders?.flush();
    await this.options.writer.flush();
  }

  /** Waits for every turn-end check, then publishes and writes what they decided. */
  async settleChecks(): Promise<void> {
    while (this.checking.size > 0) {
      await Promise.all([...this.checking]);
    }
    await this.flush();
  }

  stop(): void {
    this.stopped = true;
    this.options.turnClassifier?.stop();
    this.options.kanbanCards?.stop();
    this.pending.clear();
    this.checking.clear();
    for (const tracked of this.sessions.values()) clearTimeout(tracked.timer);
  }

  private track(sessionId: string): Tracked {
    let tracked = this.sessions.get(sessionId);
    if (!tracked) {
      tracked = {
        buffer: [],
        lastActivityAt: this.options.now(),
        epoch: 0,
        plainResult: "nothing",
        lastHookTs: -Infinity,
        stateHookTs: -Infinity,
        statusTs: -Infinity,
        cwdHookTs: -Infinity,
        bridgeHookTs: -Infinity,
        interactive: false,
        hadPrompt: false,
        memory: initialStateMemory(),
        steps: initialStepMemory(),
        unwritten: [],
        tags: [],
      };
      this.sessions.set(sessionId, tracked);
    }
    return tracked;
  }

  private drain(sessionId: string): void {
    const tracked = this.sessions.get(sessionId);
    if (!tracked) return;
    clearTimeout(tracked.timer);
    tracked.timer = undefined;
    const events = tracked.buffer.sort((a, b) => a.hookTs - b.hookTs);
    tracked.buffer = [];
    for (const event of events) this.apply(tracked, event);
    this.publish(sessionId, tracked);
  }

  private apply(tracked: Tracked, event: HookEvent): void {
    const starting = event.hook_event_name === "SessionStart";
    // A hidden run resuming a conversation must not bring its desk back or be counted as the employee.
    if (!tracked.interactive || tracked.endedAt !== undefined) {
      const entry = this.entryOf(event.session_id);
      if (entry && !isShownEntry(entry)) return;
    }
    if (tracked.endedAt !== undefined) {
      // Only a newer SessionStart (resume) reopens; anything else is a straggler from before the end. A dismiss leaves no end hook time, so any SessionStart reopens.
      if (
        !starting ||
        (tracked.endedHookTs !== undefined &&
          event.hookTs <= tracked.endedHookTs)
      ) {
        return;
      }
      tracked.endedAt = undefined;
      tracked.endedHookTs = undefined;
      tracked.endedBy = undefined;
      tracked.asleep = undefined;
      tracked.dismissed = undefined;
      // A resume may run in a new process; the old pid is dead, so the new one is learned from the registry.
      const entry = this.entryOf(event.session_id);
      tracked.process = entry
        ? { pid: entry.pid, procStart: entry.procStart }
        : undefined;
      tracked.seenAlive = undefined;
      // The old window's link is dead; the new process's own id arrives from the registry or a later hook.
      tracked.bridgeSessionId = entry?.bridgeSessionId;
      tracked.bridgeHookTs = -Infinity;
    }
    // With no readable registry the window's own hooks are the only proof it started; a woken desk ignores hooks older than its window, which belong to the old process.
    if (
      tracked.launchWait &&
      !tracked.interactive &&
      (starting || event.hook_event_name === "UserPromptSubmit") &&
      (tracked.kept !== "woken" ||
        event.hookTs > (tracked.launchedAt ?? Number.POSITIVE_INFINITY)) &&
      !isRegistryReadable(this.options.home)
    ) {
      tracked.launchWait = undefined;
      tracked.interactive = true;
    }
    tracked.startedAt ??= event.hookTs;
    // A straggler stamped before an event already applied must not move the state back.
    const late = event.hookTs < tracked.lastHookTs;
    tracked.lastHookTs = Math.max(tracked.lastHookTs, event.hookTs);
    // Only the main thread sets the folder (a subagent may run in its own worktree); a late event never moves it back past a newer one.
    if (!event.agent_id && event.cwd) tracked.startCwd ??= event.cwd;
    if (!event.agent_id && event.cwd && event.hookTs >= tracked.cwdHookTs) {
      tracked.cwd = event.cwd;
      tracked.cwdHookTs = event.hookTs;
    }
    // Claude Code often leaves the id out of the hook env, so an event without it says nothing; the registry clears it on reconcile.
    if (event.bridgeSessionId && event.hookTs >= tracked.bridgeHookTs) {
      tracked.bridgeSessionId = event.bridgeSessionId;
      tracked.bridgeHookTs = event.hookTs;
    }
    // Main thread and subagents both count: a subagent may work in its own worktree.
    const stepDir = event.tool_input?.file_dir ?? event.cwd;
    if (stepDir) this.lookUp(event.session_id, tracked, stepDir, true);
    if (event.hook_event_name === "UserPromptSubmit") tracked.hadPrompt = true;
    if (event.hook_event_name === "UserPromptSubmit" && !tracked.firstMessage) {
      tracked.firstMessage = firstRealMessage(event.prompt ?? "");
      tracked.request = requestOf(event.full_prompt ?? event.prompt ?? "");
    }
    // Claude Code writes an away summary when the owner comes back, just before their next prompt
    if (
      !late &&
      !event.agent_id &&
      event.hook_event_name === "UserPromptSubmit"
    ) {
      this.readDescription(tracked, event.session_id);
    }
    let next = late
      ? reduceLate(tracked.memory, event)
      : reduceState(tracked.memory, event);
    // Claude Code starting in a window the office opened keeps the room it was put in until the owner's first prompt.
    if (starting && tracked.launchResult) {
      next = setTurnResult(next, tracked.launchResult);
    }
    if (!late && !event.agent_id) tracked.epoch += 1;
    // A new prompt starts a new turn, so an earlier turn's result no longer carries, nor does a launch's wait.
    if (
      !late &&
      !event.agent_id &&
      event.hook_event_name === "UserPromptSubmit"
    ) {
      tracked.plainResult = "nothing";
      tracked.launchResult = undefined;
    }
    // An event that left the memory untouched (an idle prompt) must not outrank a newer registry status.
    if (next !== tracked.memory) {
      tracked.stateHookTs = Math.max(tracked.stateHookTs, event.hookTs);
      // A newer registry status than this hook applies again over the state the hook set.
      tracked.statusTs = -Infinity;
    }
    tracked.memory = next;
    if (!late && !event.agent_id && event.hook_event_name === "Stop") {
      // A follow-up Stop keeps an earlier result of the turn, outside the first-result downgrade.
      const carried: TurnResult =
        event.stop_hook_active === true ? tracked.plainResult : "nothing";
      tracked.plainResult = strongerResult(tracked.memory.result, carried);
      // With a classifier, Idle shows first and its REPORTS answer promotes the desk to Review.
      tracked.memory = setTurnResult(
        tracked.memory,
        strongerResult(this.firstResult(tracked.memory.result), carried),
      );
      this.checkTurnEnd(
        event.session_id,
        tracked,
        event.last_assistant_message,
        tracked.plainResult,
        carried,
      );
    }
    this.addSteps(tracked, event.session_id, reduceSteps(tracked.steps, event));
    if (event.hook_event_name === "SessionEnd") {
      tracked.endedAt = this.options.now();
      tracked.endedHookTs = event.hookTs;
      tracked.endedBy = "endHook";
      // A /clear replaced the conversation while its window stayed open, so it goes home
      tracked.asleep =
        event.reason === "clear" ? undefined : asleepOnClose(tracked);
    }
  }

  /**
   * The result a desk shows before Haiku has answered.
   * @param result - What the plain rule found.
   * @returns With a classifier, a plain result shows as nothing (Idle) and Haiku promotes it; without one it stands.
   */
  private firstResult(result: TurnResult): TurnResult {
    return this.options.turnClassifier && result === "reports"
      ? "nothing"
      : result;
  }

  /**
   * Asks Haiku what the ended turn left for the owner and corrects the desk when it answers.
   * The desk is already published with its first result (with a key, a plain answer shows as Idle); a failed call falls back to the plain rule's result, and no key or a newer event leaves it as it is.
   * @param sessionId - The session.
   * @param tracked - Its state, whose turn has just ended.
   * @param answer - The turn's last answer.
   * @param plain - What the plain rule found for the turn.
   * @param carried - The result of an earlier Stop of the same turn; a follow-up Stop keeps it when it is stronger.
   */
  private checkTurnEnd(
    sessionId: string,
    tracked: Tracked,
    answer: string | undefined,
    plain: TurnResult,
    carried: TurnResult,
  ): void {
    const { turnClassifier } = this.options;
    if (!turnClassifier || !answer?.trim()) return;
    const epoch = tracked.epoch;
    const check: Promise<void> = turnClassifier
      .classify(sessionId, answer)
      .then((verdict) => {
        if (
          this.stopped ||
          tracked.epoch !== epoch ||
          tracked.endedAt !== undefined
        ) {
          return;
        }
        // An outage or a bad answer must not hide finished work, so the plain rule stands in.
        const result = strongerResult(verdict ?? plain, carried);
        if (result === tracked.memory.result) return;
        tracked.memory = setTurnResult(tracked.memory, result);
        this.publish(sessionId, tracked);
      })
      .finally(() => this.checking.delete(check));
    this.checking.add(check);
  }

  /**
   * Finds the repo of a step folder and adds it to the session's tags unless it is, or wraps, the start folder's repo.
   * @param sessionId - The session.
   * @param tracked - Its state.
   * @param dir - The step folder.
   * @param republish - Whether a new tag publishes the session at once.
   */
  private lookUp(
    sessionId: string,
    tracked: Tracked,
    dir: string,
    republish: boolean,
  ): Promise<void> {
    const { repos } = this.options;
    const task = (async () => {
      if (!repos) return;
      const start = tracked.startCwd ?? tracked.cwd;
      let repo: ResolvedRepo | undefined;
      let startRepo: ResolvedRepo | undefined;
      const startReal = start ? realpathOrSelf(start) : undefined;
      try {
        repo = await repos.resolve(dir);
        if (repo && startReal) startRepo = await repos.resolve(startReal);
      } catch (error) {
        // Git could not answer; tagging now could name the main checkout of the start folder's own repo, so a later event retries.
        if (error instanceof RepoLookupError) return;
        throw error;
      }
      if (!repo || !startReal) return;
      if (startRepo?.path === repo.path) return;
      if (startReal === repo.path || startReal.startsWith(`${repo.path}/`)) {
        return;
      }
      const key = createHash("sha256")
        .update(repo.path)
        .digest("hex")
        .slice(0, 12);
      if (tracked.tags.some((tag) => tag.key === key)) return;
      tracked.tags.push({
        name: repo.name,
        key,
        parent: basename(dirname(repo.path)),
      });
      if (republish && !this.stopped) this.publish(sessionId, tracked);
    })().finally(() => this.pending.delete(task));
    this.pending.add(task);
    return task;
  }

  private addSteps(
    tracked: Tracked,
    sessionId: string,
    steps: FinishedStep[],
  ): void {
    for (const step of steps) {
      tracked.unwritten.push({
        _id: new ObjectId(),
        machineId: this.options.machineId,
        sessionId,
        ...step,
        startedAt: new Date(step.startedAt),
      });
    }
    // Bounded so a session that is never written cannot grow without limit.
    if (tracked.unwritten.length > MAX_UNWRITTEN_STEPS) {
      tracked.unwritten.splice(
        0,
        tracked.unwritten.length - MAX_UNWRITTEN_STEPS,
      );
    }
  }

  /**
   * Makes a desk follow a registry entry: its process, name, folder and Remote Control link.
   * @param tracked - The desk's state.
   * @param entry - The entry that speaks for the desk's process.
   */
  private adoptEntry(tracked: Tracked, entry: RegistryEntry): void {
    tracked.interactive = true;
    tracked.startedAt = entry.startedAt ?? tracked.startedAt;
    tracked.registryName = entry.name;
    if (entry.cwd) tracked.startCwd = entry.cwd;
    tracked.bridgeSessionId = entry.bridgeSessionId;
    tracked.process = { pid: entry.pid, procStart: entry.procStart };
    // A desk adopted from a live entry has been seen alive, before any pass runs its main check.
    tracked.seenAlive =
      entry.pid !== undefined && this.isRunning?.(entry) === true
        ? { pid: entry.pid, procStart: entry.procStart }
        : undefined;
    tracked.launchWait = undefined;
  }

  private publish(sessionId: string, tracked: Tracked): void {
    if (!tracked.interactive) {
      // A session with no registry entry yet is held and re-checked on its next event.
      const entry = this.entryOf(sessionId);
      // A woken conversation keeps the dead entry of its old process, so only a live one means the new window registered.
      const registered =
        entry &&
        isShownEntry(entry) &&
        (tracked.kept !== "woken" ||
          !tracked.launchWait ||
          this.isRunning?.(entry) === true);
      if (entry && registered) {
        this.adoptEntry(tracked, entry);
      } else if (
        !tracked.launchWait &&
        (entry || isRegistryReadable(this.options.home))
      ) {
        return;
      }
      // A launching desk shows from its launch record; with no readable registry the hooks alone decide that the session shows.
    }
    if (!tracked.cwd || tracked.startedAt === undefined) return;
    const { machineId, machineName, writer } = this.options;
    const card = this.cards.get(sessionId);
    this.refreshCardText(sessionId, tracked, card);
    const deskName = resolveDeskName({
      cardTitle: card?.title,
      registryName: tracked.registryName ?? tracked.storedDeskName,
      firstMessage: tracked.firstMessage,
    });
    this.options.folders?.record(tracked.startCwd ?? tracked.cwd);
    const steps = tracked.unwritten;
    tracked.unwritten = [];
    // A kept or sleeping employee whose process ended stays at its desk instead of going home.
    const notRunning =
      tracked.endedAt !== undefined &&
      (tracked.kept !== undefined || tracked.asleep === true);
    // A window the office opened is not a session yet: it waits at the trust question or is still starting.
    const launching = tracked.interactive ? undefined : tracked.launchWait;
    // Compared on the published state: a went-home session keeps its memory state.
    const state = publishedState(tracked, launching, notRunning);
    const room = notRunning ? "notRunning" : roomOf(state);
    if (tracked.publishedRoom !== room) {
      tracked.publishedRoom = room;
      tracked.stateSince = tracked.endedAt ?? this.options.now();
    }
    writer.submit(
      {
        machineId,
        machineName,
        sessionId,
        cwd: tracked.cwd,
        startCwd: tracked.startCwd ?? tracked.cwd,
        state,
        stateSince: new Date(tracked.stateSince ?? this.options.now()),
        startedAt: new Date(tracked.startedAt),
        ...(deskName ? { deskName } : {}),
        ...(tracked.request ? { request: tracked.request } : {}),
        ...(tracked.description ? { description: tracked.description } : {}),
        ...(tracked.descriptionFrom
          ? { descriptionFrom: tracked.descriptionFrom }
          : {}),
        ...(tracked.registryName?.trim()
          ? { tabName: tracked.registryName }
          : {}),
        ...(tracked.bridgeSessionId && !notRunning
          ? { bridgeSessionId: tracked.bridgeSessionId }
          : {}),
        ...(tracked.endedAt === undefined || notRunning
          ? {}
          : { endedAt: new Date(tracked.endedAt) }),
        runningSteps: notRunning
          ? []
          : [...tracked.steps.running.values()].map((step) => ({
              text: step.text,
              startedAt: new Date(step.startedAt),
            })),
        currentTodo: notRunning ? undefined : tracked.steps.todo,
        ...(tracked.tags.length ? { tags: tracked.tags } : {}),
        ...(tracked.hadPrompt === undefined
          ? {}
          : { hadPrompt: tracked.hadPrompt }),
        ...(tracked.kept ? { kept: tracked.kept } : {}),
        ...(notRunning ? { notRunning: true as const } : {}),
        ...(launching === "waiting" ? { waitingAtMac: true as const } : {}),
        ...(launching === "starting" ? { starting: true as const } : {}),
      },
      steps,
    );
  }
}
