import { ObjectId } from "mongodb";
import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/mongo";
import { sessionHeadersFor, signedCookie } from "@/test/owner-session";
import { useTestAuth } from "@/test/use-test-auth";
import { useTestMongo } from "@/test/use-test-mongo";
import { POST } from "./route";

const OWNER = "owner@example.com";

function post(body: unknown, headers?: Headers): NextRequest {
  const merged = new Headers(headers);
  merged.set("content-type", "application/json");
  return new NextRequest("http://localhost:4710/api/office/improvements/run", {
    method: "POST",
    headers: merged,
    body: JSON.stringify(body),
  });
}

describe("asking a Mac for a run that learns from corrections", () => {
  useTestMongo();
  useTestAuth(OWNER);

  let ownerHeaders: Headers;
  beforeAll(async () => {
    ownerHeaders = (await sessionHeadersFor(OWNER)) ?? new Headers();
  });
  beforeEach(async () => {
    const machines = (await getDb()).collection("machines");
    await machines.deleteMany({});
    await machines.insertMany([
      { machineId: "mac-a", machineName: "Air", lastSeenAt: new Date() },
      { machineId: "mac-b", machineName: "Mini", lastSeenAt: new Date() },
    ]);
  });

  const askedOf = async (machineId: string) =>
    (await (await getDb()).collection("machines").findOne({ machineId }))
      ?.improveRequested;

  it("asks the one Mac, and answers 404 for a Mac the office does not know", async () => {
    // When the owner asks a known Mac and an unknown one
    const known = await POST(post({ machineId: "mac-a" }, ownerHeaders));
    const unknown = await POST(post({ machineId: "mac-gone" }, ownerHeaders));

    // Then only the known one is asked, and no record is made for the other
    expect([known.status, unknown.status]).toEqual([200, 404]);
    expect(await askedOf("mac-a")).toBe(true);
    expect(await askedOf("mac-b")).toBeUndefined();
    expect(await (await getDb()).collection("machines").countDocuments()).toBe(
      2,
    );
  });

  it("refuses a signed-out caller, a stranger, and a body without a Mac", async () => {
    // Given somebody else who is signed in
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

    // When each of them asks, and the owner names no Mac
    const signedOut = await POST(post({ machineId: "mac-a" }));
    const stranger = await POST(
      post(
        { machineId: "mac-a" },
        new Headers({ cookie: await signedCookie("stranger-token") }),
      ),
    );
    const empty = await POST(post({}, ownerHeaders));

    // Then all are refused and the Mac is not asked
    expect([signedOut.status, stranger.status, empty.status]).toEqual([
      401, 401, 400,
    ]);
    expect(await askedOf("mac-a")).toBeUndefined();
  });
});
