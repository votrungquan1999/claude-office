import type { NextRequest } from "next/server";
import { getDb } from "@/db/mongo";
import { insertOrder } from "@/lib/insert-order";
import { refuseUnlessMacOnline } from "@/lib/require-online-mac";
import { requireOwner } from "@/lib/require-owner";
import { checkWake } from "@/lib/wake-check";
import {
  CommandKind,
  type OrderResponse,
  wakeRequestSchema,
} from "@/shared/commands";

/**
 * The owner wakes an employee that went home or is not running: an order for its Mac's agent to resume the conversation.
 * @param request - The request carrying the Mac and the session.
 * @returns The order and session ids; 401 when not the owner, 400 for a bad body or a session that is not went home or not running, 409 for a Mac that cannot take orders or a wake for this employee already on its way.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = wakeRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  const { machineId, sessionId } = body.data;
  const refusal = await refuseUnlessMacOnline(machineId);
  if (refusal) return refusal;
  const db = await getDb();
  const check = await checkWake(db, machineId, sessionId);
  if ("error" in check) {
    return Response.json({ error: check.error }, { status: check.status });
  }
  const orderId = await insertOrder(db, {
    machineId,
    kind: CommandKind.Wake,
    sessionId,
    folder: check.folder,
  });
  const answer: OrderResponse = { orderId, sessionId };
  return Response.json(answer);
}
