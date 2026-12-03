import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/mongo";
import { sessionHeadersFor } from "@/test/owner-session";
import { useTestAuth } from "@/test/use-test-auth";
import { useTestMongo } from "@/test/use-test-mongo";
import { POST } from "./route";

const OWNER = "owner@example.com";

// A database error while writing one order cannot be caused for real, so one conversation's write fails on purpose
vi.mock("@/lib/insert-order", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/insert-order")>();
  return {
    insertOrder: (...args: Parameters<typeof original.insertOrder>) =>
      args[1].sessionId === "broken"
        ? Promise.reject(new Error("write failed"))
        : original.insertOrder(...args),
  };
});

function post(body: unknown, headers?: Headers): NextRequest {
  const merged = new Headers(headers);
  merged.set("content-type", "application/json");
  return new NextRequest("http://localhost:4710/api/office/wake-all", {
    method: "POST",
    headers: merged,
    body: JSON.stringify(body),
  });
}

/** A stored conversation of the Mac `m1`; asleep unless told otherwise. */
function row(sessionId: string, extra: Record<string, unknown> = {}) {
  return {
    machineId: "m1",
    machineName: "Mac",
    sessionId,
    cwd: `/work/${sessionId}`,
    startCwd: `/work/${sessionId}`,
    state: "waitingForYou",
    notRunning: true,
    hadPrompt: true,
    startedAt: new Date(),
    changedAt: new Date(),
    ...extra,
  };
}

describe("waking every sleeper with one request", () => {
  useTestMongo();
  useTestAuth(OWNER);

  let ownerHeaders: Headers;
  beforeAll(async () => {
    ownerHeaders = (await sessionHeadersFor(OWNER)) ?? new Headers();
  });
  beforeEach(async () => {
    const db = await getDb();
    await db.collection("sessions").deleteMany({});
    await db.collection("commands").deleteMany({});
    await db.collection("machines").deleteMany({});
    await db.collection("machines").insertOne({
      machineId: "m1",
      machineName: "Mac",
      lastSeenAt: new Date(),
      agentVersion: "0.5.0",
    });
  });

  it("writes one wake order per sleeper in its start folder and refuses a conversation that is running", async () => {
    // Given two sleepers and a running conversation on an online Mac
    await (await getDb())
      .collection("sessions")
      .insertMany([
        row("a"),
        row("b"),
        row("busy", { state: "working", notRunning: undefined }),
      ]);
    const item = (sessionId: string) => ({ machineId: "m1", sessionId });

    // When the owner wakes all three in one request
    const response = await POST(
      post({ items: [item("a"), item("b"), item("busy")] }, ownerHeaders),
    );

    // Then one order went out for each sleeper and the running one was refused
    expect(response.status).toBe(200);
    const answer = await response.json();
    expect(
      answer.sent.map((s: { sessionId: string }) => s.sessionId).sort(),
    ).toEqual(["a", "b"]);
    expect(answer.refused).toEqual([
      {
        machineId: "m1",
        sessionId: "busy",
        error: "that employee cannot be woken",
      },
    ]);
    const orders = await (await getDb())
      .collection("commands")
      .find({}, { projection: { _id: 0, kind: 1, sessionId: 1, folder: 1 } })
      .sort({ sessionId: 1 })
      .toArray();
    expect(orders).toEqual([
      { kind: "wake", sessionId: "a", folder: "/work/a" },
      { kind: "wake", sessionId: "b", folder: "/work/b" },
    ]);
  });

  it("refuses a sleeper whose Mac is offline, with the reason, and still wakes the others", async () => {
    // Given a sleeper on the online Mac and one on a Mac quiet for ten minutes
    const db = await getDb();
    await db.collection("machines").insertOne({
      machineId: "m2",
      machineName: "Quiet Mac",
      lastSeenAt: new Date(Date.now() - 600_000),
      agentVersion: "0.5.0",
    });
    await db
      .collection("sessions")
      .insertMany([row("a"), { ...row("q"), machineId: "m2" }]);

    // When the owner wakes both in one request
    const response = await POST(
      post(
        {
          items: [
            { machineId: "m1", sessionId: "a" },
            { machineId: "m2", sessionId: "q" },
          ],
        },
        ownerHeaders,
      ),
    );

    // Then the online one was woken and the offline one refused as offline
    const answer = await response.json();
    expect(answer.sent).toEqual([
      { machineId: "m1", sessionId: "a", orderId: expect.any(String) },
    ]);
    expect(answer.refused).toEqual([
      { machineId: "m2", sessionId: "q", error: "That Mac is offline." },
    ]);
    expect(await db.collection("commands").countDocuments()).toBe(1);
  });

  it("lists a conversation whose order could not be written as refused, and still wakes the others", async () => {
    // Given two sleepers, the second of which the database will fail to write an order for
    const db = await getDb();
    await db.collection("sessions").insertMany([row("a"), row("broken")]);

    // When the owner wakes both in one request
    const response = await POST(
      post(
        {
          items: [
            { machineId: "m1", sessionId: "broken" },
            { machineId: "m1", sessionId: "a" },
          ],
        },
        ownerHeaders,
      ),
    );

    // Then the other one was woken and the failed one is listed as refused
    expect(response.status).toBe(200);
    const answer = await response.json();
    expect(answer.sent).toEqual([
      { machineId: "m1", sessionId: "a", orderId: expect.any(String) },
    ]);
    expect(answer.refused).toEqual([
      { machineId: "m1", sessionId: "broken", error: "Could not wake." },
    ]);
  });

  it("refuses a caller that is not the owner and a body that names nothing, writing no order", async () => {
    // Given a sleeper
    await (await getDb()).collection("sessions").insertOne(row("a"));

    // When a stranger asks, and the owner sends an empty list
    const stranger = await POST(
      post({ items: [{ machineId: "m1", sessionId: "a" }] }),
    );
    const empty = await POST(post({ items: [] }, ownerHeaders));

    // Then both are refused and nothing was written
    expect(stranger.status).toBe(401);
    expect(empty.status).toBe(400);
    expect(await (await getDb()).collection("commands").countDocuments()).toBe(
      0,
    );
  });
});
