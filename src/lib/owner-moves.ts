import type { AnyBulkWriteOperation, Db } from "mongodb";
import type {
  MoveToReviewRequest,
  OwnerNameRequest,
  RankRequest,
  ReviewSeenRequest,
} from "@/shared/session";

// Only types come through the "@" alias here: the Mac's agent runs these moves too, for the leader.

/**
 * Moves one or more Review, Waiting for you or Working employees to Idle; an Idle that was moved to Review goes back to that Idle.
 * @param db - The database.
 * @param items - The employees, each named by the times that were seen.
 * @returns How many were marked; fewer than given means those rows had already left that state.
 */
export async function moveToIdle(
  db: Db,
  items: ReviewSeenRequest["items"],
): Promise<number> {
  const result = await db.collection("sessions").bulkWrite(
    items.flatMap(
      ({
        machineId,
        sessionId,
        stateSince,
        activityAt,
      }): AnyBulkWriteOperation[] => [
        {
          updateOne: {
            // Only the Review or Waiting for you that was seen; a row that moved on keeps its state
            filter: {
              machineId,
              sessionId,
              state: { $in: ["review", "waitingForYou"] },
              stateSince: new Date(stateSince),
              // A sleeper waits to be woken or dismissed, not read
              notRunning: { $exists: false },
            },
            update: {
              $set: { reviewSeenAt: new Date(stateSince) },
              // The database clock times the move, so a Mac's clock never enters
              $currentDate: { reviewClearedAt: true, changedAt: true },
            },
          },
        },
        {
          updateOne: {
            // An Idle that was moved to Review goes back to that same Idle
            filter: {
              machineId,
              sessionId,
              state: "idle",
              stateSince: new Date(stateSince),
              reviewRaisedAt: new Date(stateSince),
            },
            update: {
              $unset: { reviewRaisedAt: "" },
              $currentDate: { changedAt: true },
            },
          },
        },
        // Only the Working that was seen: a newer turn or tool has another activity time
        ...(activityAt
          ? [
              {
                updateOne: {
                  filter: {
                    machineId,
                    sessionId,
                    state: "working",
                    activityAt: new Date(activityAt),
                    notRunning: { $exists: false },
                  },
                  update: {
                    $set: { idledActivityAt: new Date(activityAt) },
                    $currentDate: { reviewClearedAt: true, changedAt: true },
                  },
                },
              } satisfies AnyBulkWriteOperation,
            ]
          : []),
      ],
    ),
  );
  return result.modifiedCount;
}

/**
 * Moves one Idle employee to Review.
 * @param db - The database.
 * @param item - The Idle employee, named by the time that was seen.
 * @returns How many were marked; 0 when that Idle has already moved on.
 */
export async function moveToReview(
  db: Db,
  { machineId, sessionId, stateSince }: MoveToReviewRequest,
): Promise<number> {
  const seen = new Date(stateSince);
  const result = await db.collection("sessions").updateOne(
    {
      machineId,
      sessionId,
      // Only the Idle that was seen; a row that moved on keeps its state
      $or: [
        { state: "idle", stateSince: seen },
        // A Review or Waiting for you moved to Idle, named by its Idle time or, by a device that has not polled since, its own time
        {
          state: { $in: ["review", "waitingForYou"] },
          $or: [{ reviewClearedAt: seen }, { stateSince: seen }],
          $expr: { $eq: ["$reviewSeenAt", "$stateSince"] },
        },
      ],
    },
    [
      {
        $set: {
          reviewRaisedAt: {
            $cond: [{ $eq: ["$state", "idle"] }, "$stateSince", "$$REMOVE"],
          },
          changedAt: "$$NOW",
        },
      },
      // Taking the Idle mark away is what shows the cleared state again
      { $unset: ["reviewSeenAt", "reviewClearedAt"] },
    ],
  );
  return result.modifiedCount;
}

/**
 * Stores the places one move gives.
 * @param db - The database.
 * @param items - The conversations with their places.
 * @returns How many conversations were written.
 */
export async function placeInList(
  db: Db,
  items: RankRequest["items"],
): Promise<number> {
  // No upsert: a row made here would lack the fields the changes answer needs, and a row that expired must stay gone
  const result = await db.collection("sessions").bulkWrite(
    items.map(({ machineId, sessionId, rank }) => ({
      updateOne: {
        filter: { machineId, sessionId },
        // The database clock stamps the change, so a web server's clock never enters
        update: { $set: { rank }, $currentDate: { changedAt: true } },
      },
    })),
  );
  return result.matchedCount;
}

/**
 * Names one employee; an empty name takes the given name away.
 * @param db - The database.
 * @param request - The employee and its name.
 * @returns Whether the employee has a row.
 */
export async function nameEmployee(
  db: Db,
  { machineId, sessionId, name }: OwnerNameRequest,
): Promise<boolean> {
  // One line: the name is drawn as a one-line label
  const oneLine = name.replace(/\s+/g, " ").trim();
  // No upsert: a row made here would lack the fields the changes answer needs
  const result = await db.collection("sessions").updateOne(
    { machineId, sessionId },
    {
      ...(oneLine
        ? { $set: { ownerName: oneLine } }
        : { $unset: { ownerName: "" } }),
      // The database clock stamps the change, so a web server's clock never enters
      $currentDate: { changedAt: true },
    },
  );
  return result.matchedCount > 0;
}
