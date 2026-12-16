import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { MongoClient } from "mongodb";
import { E2E_DB, E2E_MONGO_URI_FILE } from "./constants";
import {
  employeeLabelled,
  keepOneCompany,
  signInAsOwner,
  waitForEmployees,
} from "./helpers";

keepOneCompany("m1", "/Users/q");

// The canvas and its labels are not drawn on a phone, which shows the status board.
test.use({ viewport: { width: 1600, height: 1200 }, hasTouch: false });

const ROOMS = ["working", "needsPermission", "waitingForYou", "review", "idle"];
const SEATS: Record<string, number> = {
  working: 24,
  needsPermission: 7,
  waitingForYou: 8,
  review: 3,
  idle: 6,
};

test("the owner sees an office with five labelled rooms", async ({
  context,
  page,
}) => {
  // Given the owner is signed in
  await signInAsOwner(context);

  // When the office opens
  await page.goto("/");

  // Then each room has a sign
  await expect(page.getByTestId("room-sign")).toHaveCount(5);
  const rooms = await page
    .getByTestId("room-sign")
    .evaluateAll((signs) =>
      signs.map((sign) => sign.getAttribute("data-room")),
    );
  expect(rooms).toEqual(ROOMS);
  await expect(page.getByTestId("room-sign").first()).toHaveText("Working");
  await expect(page.getByTestId("room-sign").nth(2)).toHaveText(
    "Waiting for you",
  );
  await expect(page.getByTestId("sign-off-label")).toHaveText("SIGN-OFF");

  // And the scene has the five areas, each with seats an employee can take
  const areas = await page.evaluate(() =>
    window.__officeTestHooks?.getAreas().map((area) => area.label),
  );
  expect(areas).toEqual(ROOMS);
  const seats = await page.evaluate(
    () => window.__officeTestHooks?.getSeats() ?? [],
  );
  for (const room of ROOMS) {
    expect(seats.filter((seat) => seat.areaLabel === room).length).toBe(
      SEATS[room],
    );
  }

  // And the Idle lounge's places are sofa seats, a reader and standers; only Working types
  expect(
    seats.filter((seat) => seat.areaLabel === "idle").map((seat) => seat.pose),
  ).toEqual(["sit", "read", "sit", "stand", "sit", "stand"]);
  expect(
    new Set(
      seats
        .filter((seat) => seat.areaLabel === "working")
        .map((seat) => seat.pose),
    ),
  ).toEqual(new Set(["type"]));
  // And the sign-off queue holds a paper while the benches and the gallery's table chairs sit still, with one stander in the gallery
  const posesOf = (room: string) =>
    new Set(
      seats.filter((seat) => seat.areaLabel === room).map((seat) => seat.pose),
    );
  expect(posesOf("needsPermission")).toEqual(new Set(["read"]));
  expect(posesOf("waitingForYou")).toEqual(new Set(["sit"]));
  expect(posesOf("review")).toEqual(new Set(["stand", "sit"]));
});

test("idle and waiting-for-you sessions each sit in their own room, and a row stored as thinking by an older agent sits in Working", async ({
  context,
  page,
}) => {
  // Given one session each in the idle and waiting-for-you states, and one an older agent stored as thinking
  const client = new MongoClient(
    readFileSync(E2E_MONGO_URI_FILE, "utf8").trim(),
  );
  await client.connect();
  const sessions = client.db(E2E_DB).collection("sessions");
  await sessions.deleteMany({});
  const states = ["idle", "waitingForYou", "thinking"];
  await sessions.insertMany(
    states.map((state, i) => ({
      machineId: "m1",
      machineName: "Studio Mac",
      sessionId: `s${i}`,
      cwd: `/Users/q/projects/p${i}`,
      state,
      startedAt: new Date(),
      changedAt: new Date(1000 + i),
    })),
  );
  await signInAsOwner(context);

  try {
    // When the office opens
    await page.goto("/");
    await waitForEmployees(page, 3);

    // Then each employee is seated in the room of its state
    const expected = [
      ["p0", "idle"],
      ["p1", "waitingForYou"],
      ["p2", "working"],
    ];
    for (const [project, room] of expected) {
      const id = await employeeLabelled(page, project);
      await expect
        .poll(async () => {
          const seats = await page.evaluate(
            () => window.__officeTestHooks?.getAgentSeats() ?? [],
          );
          return seats.find((seat) => seat.id === id)?.areaLabel;
        })
        .toBe(room);
    }
  } finally {
    await sessions.deleteMany({});
    await client.close();
  }
});
