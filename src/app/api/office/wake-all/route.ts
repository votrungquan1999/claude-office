import type { NextRequest } from "next/server";
import { getDb } from "@/db/mongo";
import { insertOrder } from "@/lib/insert-order";
import { macRefusal } from "@/lib/require-online-mac";
import { requireOwner } from "@/lib/require-owner";
import { checkWake } from "@/lib/wake-check";
import {
  CommandKind,
  type WakeAllResponse,
  wakeAllRequestSchema,
} from "@/shared/commands";

/**
 * The owner wakes several sleepers with one request: one wake order per conversation that can be woken, by the single wake's checks.
 * @param request - The request carrying the conversations.
 * @returns The orders written and the conversations refused with the reason; 401 when not the owner, 400 for a bad body.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = wakeAllRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  const db = await getDb();
  const answer: WakeAllResponse = { sent: [], refused: [] };
  for (const { machineId, sessionId } of body.data.items) {
    // Each conversation stands alone: one failed write must not hide the orders already written
    try {
      const macError = await macRefusal(machineId);
      const check = macError
        ? { error: macError }
        : await checkWake(db, machineId, sessionId);
      if ("error" in check) {
        answer.refused.push({ machineId, sessionId, error: check.error });
        continue;
      }
      const orderId = await insertOrder(db, {
        machineId,
        kind: CommandKind.Wake,
        sessionId,
        folder: check.folder,
      });
      answer.sent.push({ machineId, sessionId, orderId });
    } catch {
      answer.refused.push({ machineId, sessionId, error: "Could not wake." });
    }
  }
  return Response.json(answer);
}
