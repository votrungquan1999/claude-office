import type { NextRequest } from "next/server";
import { getDb } from "@/db/mongo";
import { orderDismiss } from "@/lib/owner-orders";
import { refuseUnlessMacOnline } from "@/lib/require-online-mac";
import { requireOwner } from "@/lib/require-owner";
import { dismissRequestSchema } from "@/shared/commands";

/**
 * The owner dismisses a hired or woken employee, or one asleep at its desk: an order for its Mac's agent to stop keeping the desk, and to end its running conversation only when the request says `endRunning`.
 * @param request - The request carrying the Mac and the session.
 * @returns The order and session ids; 401 when not the owner, 400 for a bad body or a session neither kept nor asleep, 409 for a Mac that cannot take orders.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = dismissRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  const { machineId, sessionId, endRunning } = body.data;
  const refusal = await refuseUnlessMacOnline(machineId);
  if (refusal) return refusal;
  const order = await orderDismiss(await getDb(), {
    machineId,
    sessionId,
    endRunning,
  });
  return "error" in order
    ? Response.json({ error: order.error }, { status: order.status })
    : Response.json(order);
}
