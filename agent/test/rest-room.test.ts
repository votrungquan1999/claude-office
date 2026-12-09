import { describe, expect, it } from "vitest";
import { getDb } from "@/db/mongo";
import { type SessionRow, toDto } from "@/lib/session-row";
import { useTestMongo } from "@/test/use-test-mongo";
import { REST_ROOM } from "../writer";

const SINCE = new Date("2026-12-01T10:00:00.000Z");
const EARLIER = new Date("2026-12-01T09:00:00.000Z");

/** Rows as stored just before the window closed, and the room the office showed each one in. */
const CASES: Array<[string, Partial<SessionRow>, string]> = [
  ["a question nobody answered", { state: "waitingForYou" }, "waitingForYou"],
  [
    "a question the owner moved to Idle",
    { state: "waitingForYou", reviewSeenAt: SINCE },
    "idle",
  ],
  [
    "a question with a Move to Idle left from an earlier turn",
    { state: "waitingForYou", reviewSeenAt: EARLIER },
    "waitingForYou",
  ],
  ["a result to review", { state: "review" }, "review"],
  [
    "a Review the owner moved to Idle",
    { state: "review", reviewSeenAt: SINCE },
    "idle",
  ],
  ["an Idle", { state: "idle" }, "idle"],
  [
    "an Idle the owner moved to Review",
    { state: "idle", reviewRaisedAt: SINCE },
    "review",
  ],
  [
    "an Idle with a Move to Review left from an earlier turn",
    { state: "idle", reviewRaisedAt: EARLIER },
    "idle",
  ],
  [
    "a Working the owner moved to Idle",
    { state: "working", activityAt: SINCE, idledActivityAt: SINCE },
    "idle",
  ],
  [
    "a Working with a Move to Idle left from an earlier step",
    { state: "working", activityAt: SINCE, idledActivityAt: EARLIER },
    "waitingForYou",
  ],
];

/** The room a shown state comes back to; work cut off mid-way waits for the owner. */
const WAITING_STATES = ["working", "thinking", "needsPermission"];

describe("the room a closed conversation is saved in", () => {
  useTestMongo();

  it.each(CASES)(
    "matches the room the office showed for %s",
    async (_name, fields, expected) => {
      // Given the row as stored when the window closed
      const row: SessionRow = {
        machineId: "m1",
        machineName: "Mac",
        sessionId: "s1",
        cwd: "/work",
        state: "idle",
        startedAt: EARLIER,
        stateSince: SINCE,
        changedAt: SINCE,
        ...fields,
      };
      const sessions = (await getDb()).collection<SessionRow>("rest-room-rows");
      await sessions.deleteMany({});
      await sessions.insertOne({ ...row });

      // When the agent's rule and the office's own reading both look at it
      const [saved] = await sessions
        .aggregate<{ room: string }>([
          { $project: { _id: 0, room: REST_ROOM } },
        ])
        .toArray();
      const shown = toDto(row).state;

      // Then both name the same room
      expect(saved?.room).toBe(expected);
      expect(WAITING_STATES.includes(shown) ? "waitingForYou" : shown).toBe(
        expected,
      );
    },
  );
});
