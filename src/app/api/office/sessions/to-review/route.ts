import type { NextRequest } from "next/server";
import { getDb } from "@/db/mongo";
import { moveToReview } from "@/lib/owner-moves";
import { requireOwner } from "@/lib/require-owner";
import { moveToReviewRequestSchema } from "@/shared/session";

/**
 * The owner moves one Idle employee to Review.
 * @param request - The request naming the Idle employee the owner saw.
 * @returns How many were marked (0 when that Idle has already moved on); 401 when not the owner, 400 for a malformed body.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = moveToReviewRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  const marked = await moveToReview(await getDb(), body.data);
  return Response.json({ marked });
}
