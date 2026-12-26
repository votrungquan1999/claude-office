import type { NextRequest } from "next/server";
import { getDb } from "@/db/mongo";
import { moveToIdle } from "@/lib/owner-moves";
import { requireOwner } from "@/lib/require-owner";
import { reviewSeenRequestSchema } from "@/shared/session";

/**
 * The owner moves one or more Review, Waiting for you or Working employees to Idle; an Idle the owner moved to Review goes back to that Idle.
 * @param request - The request carrying the employees the owner saw.
 * @returns How many were marked (fewer than sent is normal: those rows had already left that state); 401 when not the owner, 400 for a malformed body.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = reviewSeenRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  const marked = await moveToIdle(await getDb(), body.data.items);
  return Response.json({ marked });
}
