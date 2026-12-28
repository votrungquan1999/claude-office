import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import { AgentRestartBlock, agentRestartBlock } from "../office/offline";
import { CommandKind, type OrderResponse } from "../shared/commands";
import { insertOrder } from "./insert-order";
import { checkWake } from "./wake-check";

// Relative imports only: the Mac's agent gives these orders too, for the leader.

/** Why the office does not give an order, with the status the page's route answers. */
interface OrderRefusal {
  error: string;
  status: 400 | 409;
}

interface FolderRow {
  machineId: string;
  path: string;
  existsOnMac?: boolean;
}

interface SessionRow {
  kept?: "hired" | "woken";
  notRunning?: true;
  cwd: string;
  startCwd?: string;
}

interface MachineRow {
  machineId: string;
  machineName: string;
  lastSeenAt: Date;
  agentVersion?: string;
  startedByHand?: boolean;
  /** The owner asked for a new run of the improving agent. */
  improveRequested?: boolean;
}

/**
 * Orders a new employee in one of a Mac's known folders.
 * @param db - The database.
 * @param hire - The Mac, the folder, the first message (absent for a blank hire) and whether the company's leader hires.
 * @returns The order and session ids, or the refusal of a folder the Mac has not shown the office or that is gone.
 */
export async function orderHire(
  db: Db,
  hire: {
    machineId: string;
    folder: string;
    firstMessage?: string;
    byLeader?: boolean;
  },
): Promise<OrderResponse | OrderRefusal> {
  const known = await db
    .collection<FolderRow>("folders")
    .findOne({ machineId: hire.machineId, path: hire.folder });
  if (!known || known.existsOnMac === false) {
    return { error: "unknown folder", status: 400 };
  }
  const sessionId = randomUUID();
  const orderId = await insertOrder(db, {
    ...hire,
    kind: CommandKind.Hire,
    sessionId,
  });
  return { orderId, sessionId };
}

/**
 * Orders a conversation that went home or is asleep to be resumed.
 * @param db - The database.
 * @param wake - The Mac, the conversation and whether the company's leader wakes it.
 * @returns The order and session ids, or the refusal.
 */
export async function orderWake(
  db: Db,
  wake: { machineId: string; sessionId: string; byLeader?: boolean },
): Promise<OrderResponse | OrderRefusal> {
  const check = await checkWake(db, wake.machineId, wake.sessionId);
  if ("error" in check) return check;
  const orderId = await insertOrder(db, {
    ...wake,
    kind: CommandKind.Wake,
    folder: check.folder,
  });
  return { orderId, sessionId: wake.sessionId };
}

/**
 * Orders a kept or sleeping employee home.
 * @param db - The database.
 * @param dismiss - The Mac, the conversation and whether a running conversation is ended too.
 * @returns The order and session ids, or the refusal of a session neither kept nor asleep, which has nothing to dismiss.
 */
export async function orderDismiss(
  db: Db,
  dismiss: { machineId: string; sessionId: string; endRunning?: boolean },
): Promise<OrderResponse | OrderRefusal> {
  const { machineId, sessionId } = dismiss;
  const row = await db
    .collection<SessionRow>("sessions")
    .findOne({ machineId, sessionId });
  if (!row?.kept && !row?.notRunning) {
    return { error: "that employee cannot be dismissed", status: 400 };
  }
  const orderId = await insertOrder(db, {
    ...dismiss,
    kind: CommandKind.Dismiss,
    folder: row.startCwd ?? row.cwd,
  });
  return { orderId, sessionId };
}

const RESTART_REFUSALS: Record<AgentRestartBlock, string> = {
  [AgentRestartBlock.Offline]: "That Mac is offline.",
  [AgentRestartBlock.Outdated]:
    "That Mac's agent is older than 0.5.0; restart it on the Mac.",
  [AgentRestartBlock.StartedByHand]:
    "Started by hand on the Mac; restart it there.",
};

/**
 * Asks a Mac's agent to restart: it sets the Mac's restart signal, which the agent reads between orders.
 * @param db - The database.
 * @param machineId - The Mac.
 * @returns Why it cannot be restarted this way, or undefined once the signal is set.
 */
export async function askRestart(
  db: Db,
  machineId: string,
): Promise<string | undefined> {
  const machines = db.collection<MachineRow>("machines");
  const row = await machines.findOne({ machineId });
  const block = agentRestartBlock(
    row
      ? {
          machineId: row.machineId,
          machineName: row.machineName,
          lastSeenAt: row.lastSeenAt.toISOString(),
          ...(row.agentVersion ? { agentVersion: row.agentVersion } : {}),
          ...(row.startedByHand ? { startedByHand: true as const } : {}),
        }
      : undefined,
    new Date().toISOString(),
  );
  if (block) return RESTART_REFUSALS[block];
  await machines.updateOne({ machineId }, { $set: { restartRequested: true } });
  return undefined;
}

/**
 * Asks a Mac for a new run of the improving agent: the Mac reads this at its next look, also when it is offline now.
 * @param db - The database.
 * @param machineId - The Mac.
 * @returns False when the office does not know that Mac.
 */
export async function askImprove(db: Db, machineId: string): Promise<boolean> {
  const { matchedCount } = await db
    .collection<MachineRow>("machines")
    .updateOne({ machineId }, { $set: { improveRequested: true } });
  return matchedCount > 0;
}
