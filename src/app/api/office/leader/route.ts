import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { getDb } from "@/db/mongo";
import { insertOrder } from "@/lib/insert-order";
import { refuseUnlessMacOnline } from "@/lib/require-online-mac";
import { requireOwner } from "@/lib/require-owner";
import { startsLeader } from "@/office/offline";
import {
  CommandKind,
  type OrderResponse,
  startLeaderRequestSchema,
} from "@/shared/commands";
import { isWithin } from "@/shared/companies";

/**
 * The owner starts a company's leader: an order for its Mac's agent, whose own checks decide.
 * @param request - The request carrying the Mac and the company folder.
 * @returns The order id and the id the leader's conversation will have; 401 when not the owner, 400 for a bad body or a folder the Mac never showed, 409 for a Mac that cannot take the order.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = startLeaderRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  const { machineId, folder } = body.data;
  const refusal = await refuseUnlessMacOnline(machineId);
  if (refusal) return refusal;
  const db = await getDb();
  const machine = await db
    .collection<{ machineId: string; agentVersion?: string }>("machines")
    .findOne({ machineId });
  // An older agent never picks such an order up; saying why here is clearer.
  if (!startsLeader(machine?.agentVersion)) {
    return Response.json(
      { error: "Update this Mac's agent to start a leader." },
      { status: 409 },
    );
  }
  // A company folder may itself never have been a start folder, only folders inside it.
  const known = await db
    .collection<{ machineId: string; path: string }>("folders")
    .find({ machineId })
    .toArray();
  if (!known.some(({ path }) => isWithin(folder, path))) {
    return Response.json({ error: "unknown folder" }, { status: 400 });
  }
  const sessionId = randomUUID();
  const orderId = await insertOrder(db, {
    machineId,
    kind: CommandKind.StartLeader,
    sessionId,
    folder,
  });
  const answer: OrderResponse = { orderId, sessionId };
  return Response.json(answer);
}
