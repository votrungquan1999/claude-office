import type { Db } from "mongodb";
import {
  type CommandDocument,
  CommandKind,
  CommandStatus,
  NOT_SENT_AFTER_MS,
} from "../shared/commands";

interface SessionRow {
  machineId: string;
  sessionId: string;
  state: string;
  cwd: string;
  startCwd?: string;
  notRunning?: true;
  waitingAtMac?: true;
  starting?: true;
}

/** A wake the office may send, or why not. */
type WakeCheck = { folder: string } | { error: string; status: 400 | 409 };

/**
 * Checks one conversation can be woken; the wake and Wake all routes both ask this.
 * The agent's own check is the real gate; this one keeps orders off sessions that plainly run.
 * @param db - The database.
 * @param machineId - The conversation's Mac.
 * @param sessionId - The conversation.
 * @returns The folder to resume it in, or the refusal and its status.
 */
export async function checkWake(
  db: Db,
  machineId: string,
  sessionId: string,
): Promise<WakeCheck> {
  const row = await db
    .collection<SessionRow>("sessions")
    .findOne({ machineId, sessionId });
  const wakeable =
    row &&
    !row.waitingAtMac &&
    !row.starting &&
    (row.state === "wentHome" || row.notRunning === true);
  if (!wakeable) {
    return { error: "that employee cannot be woken", status: 400 };
  }
  if (await isWakeOnItsWay(db, { machineId, sessionId })) {
    return {
      error: "a wake for this employee is already on its way",
      status: 409,
    };
  }
  // `--resume` finds the transcript under the folder the session started in.
  return { folder: row.startCwd ?? row.cwd };
}

/**
 * Whether a wake was ordered and has not ended yet; a pending order older than the pickup window never runs, so it does not count.
 * @param db - The database.
 * @param of - The Mac, and the conversation when only its own wake matters.
 * @returns True while such an order waits or runs.
 */
export async function isWakeOnItsWay(
  db: Db,
  of: { machineId: string; sessionId?: string },
): Promise<boolean> {
  const count = await db
    .collection<CommandDocument>("commands")
    .countDocuments({
      ...of,
      kind: CommandKind.Wake,
      $or: [
        { status: CommandStatus.Claimed },
        {
          status: CommandStatus.Pending,
          $expr: {
            $gte: ["$createdAt", { $subtract: ["$$NOW", NOT_SENT_AFTER_MS] }],
          },
        },
      ],
    });
  return count > 0;
}
