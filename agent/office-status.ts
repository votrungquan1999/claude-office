import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { officeDir, writeFileAtomic } from "./config";

/** What the office knows about one conversation, as the leader reads it. */
export interface OfficeStatusEntry {
  name?: string;
  /** The room the office publishes: working, needsPermission, waitingForYou, review, idle, wentHome or asleep. */
  state: string;
  /** When the conversation entered that room, in epoch milliseconds. */
  stateSince: number;
  /** When its latest turn ended, by the hook's stamp. */
  lastTurnEndedAt?: number;
  /** Set while it is in Working only because background commands run on after its turn ended. */
  onlyCommandsRun?: true;
  /** The tail of its last answer, as the end-of-turn hook forwards it. */
  lastMessage?: string;
}

/** Writes a burst of changes as one file. */
const WRITE_DELAY_MS = 500;

/** The file is written again this often when nothing changed, so its time says the office program is still running. */
const HEARTBEAT_MS = 30_000;

/** Where the file stands; the leader's commands read it from here. */
export function officeStatusPath(home: string): string {
  return join(officeDir(home), "office-status.json");
}

/**
 * The file of the office's own states, kept for the leader: private to the user and always replaced whole, so a reader never sees half of it.
 */
export class OfficeStatusFile {
  private readonly entries = new Map<string, OfficeStatusEntry>();
  /** What the previous run wrote about each turn's end, so a restart does not forget it. */
  private readonly carried = new Map<
    string,
    Pick<OfficeStatusEntry, "lastTurnEndedAt" | "lastMessage">
  >();
  private timer?: NodeJS.Timeout;
  private readonly heartbeat: NodeJS.Timeout;

  constructor(
    private readonly home: string,
    private readonly now: () => number,
  ) {
    try {
      const old = JSON.parse(readFileSync(officeStatusPath(home), "utf8"));
      for (const [id, entry] of Object.entries<OfficeStatusEntry>(
        old.sessions ?? {},
      )) {
        if (entry.lastTurnEndedAt) this.carried.set(id, entry);
      }
    } catch {
      // No earlier file, or an unreadable one: nothing to carry.
    }
    this.heartbeat = setInterval(() => {
      if (this.entries.size > 0) this.save();
    }, HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  /** Records one conversation's state and schedules the write. */
  set(sessionId: string, entry: OfficeStatusEntry): void {
    const before = this.carried.get(sessionId);
    this.entries.set(
      sessionId,
      entry.lastTurnEndedAt || !before
        ? entry
        : {
            ...entry,
            lastTurnEndedAt: before.lastTurnEndedAt,
            lastMessage: before.lastMessage,
          },
    );
    if (this.timer) return;
    this.timer = setTimeout(() => this.save(), WRITE_DELAY_MS);
    this.timer.unref();
  }

  /** Writes, and lets a failure pass: the leader's view is a convenience, and a full disk must never stop the agent. */
  private save(): void {
    try {
      this.write();
    } catch {
      // Nothing to do: the next change writes again.
    }
  }

  /** Writes now and cancels a pending write. */
  write(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    mkdirSync(officeDir(this.home), { recursive: true, mode: 0o700 });
    writeFileAtomic(
      officeStatusPath(this.home),
      JSON.stringify({
        writtenAt: this.now(),
        sessions: Object.fromEntries(this.entries),
      }),
      0o600,
    );
  }

  stop(): void {
    clearTimeout(this.timer);
    clearInterval(this.heartbeat);
    this.timer = undefined;
  }
}
