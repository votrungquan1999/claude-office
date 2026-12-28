import { ObjectId } from "mongodb";
import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/mongo";
import {
  type ImprovementDocument,
  ImprovementKind,
  ImprovementState,
} from "@/shared/improvements";
import { sessionHeadersFor, signedCookie } from "@/test/owner-session";
import { useTestAuth } from "@/test/use-test-auth";
import { useTestMongo } from "@/test/use-test-mongo";
import { POST } from "./route";

const OWNER = "owner@example.com";

function post(body: unknown, headers?: Headers): NextRequest {
  const merged = new Headers(headers);
  merged.set("content-type", "application/json");
  return new NextRequest(
    "http://localhost:4710/api/office/improvements/answer",
    { method: "POST", headers: merged, body: JSON.stringify(body) },
  );
}

describe("answering an item of the improvements page", () => {
  useTestMongo();
  useTestAuth(OWNER);

  let ownerHeaders: Headers;
  beforeAll(async () => {
    ownerHeaders = (await sessionHeadersFor(OWNER)) ?? new Headers();
  });

  const improvements = async () =>
    (await getDb()).collection<ImprovementDocument>("improvements");
  const itemOf = async (machineId: string, itemId = "item-1") =>
    (await improvements()).findOne({ machineId, itemId });

  beforeEach(async () => {
    const item = {
      itemId: "item-1",
      kind: ImprovementKind.Proposal,
      state: ImprovementState.Open,
      title: "Clearer rule",
      cause: "It was read in two ways.",
      note: null,
      createdAt: new Date("2026-11-01T00:00:00Z"),
    };
    await (await improvements()).deleteMany({});
    await (await improvements()).insertMany([
      { ...item, machineId: "mac-a" },
      { ...item, machineId: "mac-b" },
      {
        ...item,
        machineId: "mac-a",
        itemId: "item-made",
        state: ImprovementState.Made,
      },
    ]);
  });

  it("stores a yes with its comment on one Mac's item, and a later comment keeps the yes and is newer", async () => {
    const item = { machineId: "mac-a", itemId: "item-1" };

    // When the owner says yes with a comment
    const response = await POST(
      post(
        { ...item, decision: "yes", comment: " keep it short " },
        ownerHeaders,
      ),
    );

    // Then only that item has the answer, and nothing else of it changed
    expect(response.status).toBe(200);
    const first = await itemOf("mac-a");
    expect(first).toMatchObject({
      decision: "yes",
      comment: "keep it short",
      state: "open",
      title: "Clearer rule",
    });
    expect(await itemOf("mac-b")).not.toHaveProperty("answeredAt");

    // When the owner takes the comment away a little later
    await new Promise((resolve) => setTimeout(resolve, 5));
    await POST(post({ ...item, comment: "" }, ownerHeaders));

    // Then the yes stays and the answer counts as a new one
    const second = await itemOf("mac-a");
    expect(second?.decision).toBe("yes");
    expect(second).not.toHaveProperty("comment");
    expect(Number(second?.answeredAt)).toBeGreaterThan(
      Number(first?.answeredAt),
    );
  });

  it("answers 404 for an unknown item and for one whose change is already made, and stores nothing", async () => {
    const statuses = await Promise.all(
      ["item-gone", "item-made"].map(
        async (itemId) =>
          (
            await POST(
              post(
                { machineId: "mac-a", itemId, decision: "no" },
                ownerHeaders,
              ),
            )
          ).status,
      ),
    );

    expect(statuses).toEqual([404, 404]);
    expect(await itemOf("mac-a", "item-gone")).toBeNull();
    expect(await itemOf("mac-a", "item-made")).not.toHaveProperty("decision");
  });

  it("refuses a signed-out caller, a stranger, and a body that is not an answer", async () => {
    const body = { machineId: "mac-a", itemId: "item-1", decision: "yes" };

    // When nobody is signed in, and when a stranger is
    const signedOut = await POST(post(body));
    const db = await getDb();
    const userId = new ObjectId();
    await db.collection("user").insertOne({
      _id: userId,
      email: "stranger@example.com",
      emailVerified: true,
      name: "Stranger",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.collection("session").insertOne({
      _id: new ObjectId(),
      token: "stranger-token",
      userId,
      expiresAt: new Date(Date.now() + 3_600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const stranger = await POST(
      post(body, new Headers({ cookie: await signedCookie("stranger-token") })),
    );
    expect([signedOut.status, stranger.status]).toEqual([401, 401]);

    // And when the owner sends no item, or another word than yes or no
    const noItem = await POST(
      post({ machineId: "mac-a", decision: "yes" }, ownerHeaders),
    );
    const maybe = await POST(
      post({ ...body, decision: "maybe" }, ownerHeaders),
    );
    expect([noItem.status, maybe.status]).toEqual([400, 400]);

    // Then nothing is stored
    expect(await itemOf("mac-a")).not.toHaveProperty("answeredAt");
  });
});
