import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/mongo";
import { askRestart } from "@/lib/owner-orders";
import { requireOwner } from "@/lib/require-owner";

/** The owner's restart request: which Mac's agent. */
const restartAgentRequestSchema = z.object({ machineId: z.string().min(1) });

/**
 * The owner asks a Mac's agent to restart: it sets the Mac's restart signal, which the agent reads between orders.
 * @param request - The request carrying the Mac.
 * @returns An empty answer; 401 when not the owner, 400 for a bad body, 409 for an offline Mac, an agent older than 0.5.0 or one started by hand.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = restartAgentRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  const refusal = await askRestart(await getDb(), body.data.machineId);
  return refusal
    ? Response.json({ error: refusal }, { status: 409 })
    : Response.json({});
}
