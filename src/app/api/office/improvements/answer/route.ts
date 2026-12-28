import type { NextRequest } from "next/server";
import { getDb } from "@/db/mongo";
import { requireOwner } from "@/lib/require-owner";
import {
  answerImprovementRequestSchema,
  type ImprovementDocument,
  ImprovementState,
} from "@/shared/improvements";

/**
 * The owner answers or comments on an item of the improvements page.
 * @param request - The request carrying the item and the answer.
 * @returns An empty answer once stored; 401 when not the owner, 400 for a malformed body, 404 for an item the office does not know or whose change is already made.
 */
export async function POST(request: NextRequest) {
  if (!(await requireOwner(request.headers))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = answerImprovementRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) {
    return Response.json({ error: "invalid request" }, { status: 400 });
  }
  const { machineId, itemId, decision, comment } = body.data;
  // The Mac reads back only answers with this date, so each change gets a new one.
  const $set: Partial<ImprovementDocument> = { answeredAt: new Date() };
  if (decision) $set.decision = decision;
  if (comment) $set.comment = comment;
  const { matchedCount } = await (await getDb())
    .collection<ImprovementDocument>("improvements")
    .updateOne(
      { machineId, itemId, state: ImprovementState.Open },
      { $set, ...(comment === "" ? { $unset: { comment: "" } } : {}) },
    );
  return matchedCount > 0
    ? Response.json({})
    : Response.json({ error: "unknown item" }, { status: 404 });
}
