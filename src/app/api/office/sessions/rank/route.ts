import type { NextRequest } from "next/server";
import { getDb } from "@/db/mongo";
import { placeInList } from "@/lib/owner-moves";
import { requireOwner } from "@/lib/require-owner";
import { rankRequestSchema } from "@/shared/session";

/**
 * The owner gives conversations their places in the list.
 * @param request - The request carrying the places.
 * @returns 200 with how many conversations were written; 401 when not the owner, 400 for a malformed body.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = rankRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  const written = await placeInList(await getDb(), body.data.items);
  return Response.json({ written });
}
