import type { Collection } from "mongodb";
import type { SessionState } from "../src/shared/session-state";
import { removeLaunchFiles } from "./terminal-launch";
import type { TagDoc } from "./tracker";

/** A window the office opened: the session it will run, where, and when. */
export interface LaunchRecord {
  sessionId: string;
  /** The session the launch files are named after; `sessionId` moves when the window switches conversation. */
  launchId: string;
  folder: string;
  kind: "hired" | "woken";
  launchedAt: number;
  /** Whether the script and message files are still on disk. */
  filesPresent: boolean;
}

/** The sessions this agent opened, kept at their desks; held in memory for this run. */
export class KeptDesks {
  private readonly records = new Map<string, LaunchRecord>();

  /**
   * Remembers a launch.
   * @param record - The launch.
   */
  add(record: LaunchRecord): void {
    this.records.set(record.sessionId, record);
  }

  /**
   * Moves a launch to the conversation its window switched to.
   * @param fromId - The session the launch was recorded for.
   * @param toId - The session now running in that window.
   */
  moveKept(fromId: string, toId: string): void {
    const record = this.records.get(fromId);
    if (!record) return;
    this.records.delete(fromId);
    this.records.set(toId, { ...record, sessionId: toId });
  }

  /**
   * Forgets a launch.
   * @param sessionId - The launch's session.
   * @returns The launch, or undefined when none was recorded.
   */
  remove(sessionId: string): LaunchRecord | undefined {
    const record = this.records.get(sessionId);
    this.records.delete(sessionId);
    return record;
  }

  /** Launches whose files are still on disk. */
  withFiles(): LaunchRecord[] {
    return [...this.records.values()].filter((record) => record.filesPresent);
  }

  /**
   * Notes that a launch's files were deleted.
   * @param sessionId - The launch's session.
   */
  filesRemoved(sessionId: string): void {
    const record = this.records.get(sessionId);
    if (record) record.filesPresent = false;
  }
}

/**
 * Deletes the launch files of every kept window whose session has a live registry entry.
 * @param kept - The kept desks.
 * @param home - The user's home folder.
 * @param registered - Session ids whose registry entry has a live process.
 */
export function cleanLaunchFiles(
  kept: KeptDesks,
  home: string,
  registered: Set<string>,
): void {
  for (const launch of kept.withFiles()) {
    if (!registered.has(launch.sessionId)) continue;
    removeLaunchFiles(home, launch.launchId);
    kept.filesRemoved(launch.sessionId);
  }
}

/** A room a closed conversation comes back to when woken. */
export type RestRoom = Extract<
  SessionState,
  "waitingForYou" | "review" | "idle"
>;

/** The fields of a stored session row that the kept-desk reads use. */
interface SessionRowDocument {
  sessionId: string;
  kept?: "hired" | "woken";
  cwd: string;
  startCwd?: string;
  startedAt: Date;
  hadPrompt?: boolean;
  deskName?: string | null;
  description?: string;
  descriptionFrom?: "summary" | "card";
  tags?: TagDoc[];
  notRunning?: boolean;
  stateSince?: Date;
  waitingAtMac?: boolean;
  starting?: boolean;
  restRoom?: RestRoom;
}

/** A desk of this Mac that stays when its process is gone, as stored on the previous run. */
export interface StoredKept {
  sessionId: string;
  /** Absent for a conversation started by hand, which sleeps at its desk instead. */
  kept?: "hired" | "woken";
  cwd: string;
  startCwd?: string;
  startedAt: Date;
  hadPrompt: boolean;
  deskName?: string;
  /** What the session is about, for search, and where that came from. */
  description?: string;
  descriptionFrom?: "summary" | "card";
  tags: TagDoc[];
  /** Set when the desk was already showing "not running". */
  notRunning: boolean;
  stateSince?: Date;
  /** Set while Claude Code had not registered yet: what the desk showed. */
  launchWait?: "waiting" | "starting";
  /** The room the conversation was in when it last closed; absent when it never closed, or was stored before rooms were kept. */
  restRoom?: RestRoom;
}

/**
 * Reads this Mac's desks that stay when their process is gone and have not gone home: kept desks, and conversations that had a prompt.
 * @param sessions - The sessions collection.
 * @param machineId - This Mac.
 * @returns One entry per desk.
 */
export async function loadKept(
  sessions: Collection,
  machineId: string,
): Promise<StoredKept[]> {
  const rows = await sessions
    .find<SessionRowDocument>({
      machineId,
      $or: [{ kept: { $exists: true } }, { hadPrompt: true }],
      endedAt: { $exists: false },
    })
    .toArray();
  return rows.map((row) => ({
    sessionId: row.sessionId,
    ...(row.kept ? { kept: row.kept } : {}),
    cwd: row.cwd,
    startCwd: row.startCwd,
    startedAt: row.startedAt,
    hadPrompt: row.hadPrompt === true,
    deskName: row.deskName ?? undefined,
    description: row.description,
    descriptionFrom: row.descriptionFrom,
    tags: (row.tags ?? []).map(({ name, key, parent }) => ({
      name,
      key,
      ...(parent !== undefined ? { parent } : {}),
    })),
    notRunning: row.notRunning === true,
    stateSince: row.stateSince,
    ...(row.waitingAtMac ? { launchWait: "waiting" as const } : {}),
    ...(row.starting ? { launchWait: "starting" as const } : {}),
    ...(row.restRoom ? { restRoom: row.restRoom } : {}),
  }));
}

/** What a stored session row holds that a woken desk keeps. */
export interface StoredSession {
  cwd: string;
  startCwd?: string;
  startedAt: Date;
  hadPrompt: boolean;
  deskName?: string;
  /** What the session is about, for search, and where that came from. */
  description?: string;
  descriptionFrom?: "summary" | "card";
  tags: TagDoc[];
  /** The room the conversation was in when it last closed; absent on rows stored before rooms were kept. */
  restRoom?: RestRoom;
}

/**
 * Reads one stored session of this Mac, so a conversation the agent no longer tracks can come back with its name and history.
 * @param sessions - The sessions collection.
 * @param machineId - This Mac.
 * @param sessionId - The conversation.
 * @returns The stored values, or undefined when no row exists.
 */
export async function loadSession(
  sessions: Collection,
  machineId: string,
  sessionId: string,
): Promise<StoredSession | undefined> {
  const row = await sessions.findOne<SessionRowDocument>({
    machineId,
    sessionId,
  });
  if (!row) return undefined;
  return {
    cwd: row.cwd,
    startCwd: row.startCwd,
    startedAt: row.startedAt,
    hadPrompt: row.hadPrompt === true,
    deskName: row.deskName ?? undefined,
    description: row.description,
    descriptionFrom: row.descriptionFrom,
    tags: (row.tags ?? []).map(({ name, key, parent }) => ({
      name,
      key,
      ...(parent !== undefined ? { parent } : {}),
    })),
    ...(row.restRoom ? { restRoom: row.restRoom } : {}),
  };
}
