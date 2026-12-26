import type { NextRequest } from "next/server";
import { getDb } from "@/db/mongo";
import { nameEmployee } from "@/lib/owner-moves";
import { requireOwner } from "@/lib/require-owner";
import { ownerNameRequestSchema } from "@/shared/session";

/**
 * The owner names one employee; an empty name takes the owner's name away.
 * @param request - The request carrying the employee and its new name.
 * @returns 200 once stored; 401 when not the owner, 400 for a malformed body, 404 when the employee has no row.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = ownerNameRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  if (!(await nameEmployee(await getDb(), body.data))) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  return Response.json({});
}
