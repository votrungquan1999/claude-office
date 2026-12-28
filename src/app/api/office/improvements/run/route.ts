import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/mongo";
import { askImprove } from "@/lib/owner-orders";
import { requireOwner } from "@/lib/require-owner";

/** The owner's request for a new run: which Mac's. */
const runRequestSchema = z.object({ machineId: z.string().min(1) });

/**
 * The owner asks a Mac for a new run that learns from their corrections; the Mac reads this at its next look.
 * @param request - The request carrying the Mac.
 * @returns An empty answer; 401 when not the owner, 400 for a malformed body, 404 for a Mac the office does not know.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = runRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  return (await askImprove(await getDb(), body.data.machineId))
    ? Response.json({})
    : Response.json({ error: "unknown Mac" }, { status: 404 });
}
