import { expect, test } from "@playwright/test";
import {
  centerOf,
  clearCommands,
  readCommands,
  type SeedSession,
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  swipeLanes,
  touchDrag,
  waitForTwoRefreshes,
  withE2eDb,
} from "./helpers";

/** Two companies on one online Mac: personal (shown first) and work. */
test.beforeEach(async () => {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: "/Users/q/personal" },
      { machineId: "air", path: "/Users/q/work" },
    ]);
    await db.collection("machines").deleteMany({});
  });
  await seedOnlineMachine("air", "Air");
});

test.afterEach(async () => {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), []);
    await db.collection("machines").deleteMany({});
    await db.collection("sessions").deleteMany({});
  });
});

const PERSONAL = "/Users/q/personal/app";
const WORK = "/Users/q/work/api";

/** Seeds the sessions of both companies, replacing every earlier one. */
async function seed(rows: SeedSession[]) {
  await withE2eDb(async (db) => {
    await seedSessions(
      db.collection("sessions"),
      rows.map((row) => ({ machineId: "air", machineName: "Air", ...row })),
    );
  });
}

test.describe("the phone's status board", () => {
  test("opens on Needs you with a lane per status, each desk in its own lane, and All last", async ({
    context,
    page,
  }) => {
    // Given a desk in Review, one Working and one Idle, one more needing the owner in another company, and one that went home today
    await seed([
      {
        sessionId: "w1",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Busy bee",
        state: "working",
      },
      {
        sessionId: "r1",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Check report",
        state: "review",
      },
      {
        sessionId: "i1",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Rest a while",
        state: "idle",
      },
      {
        sessionId: "g1",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Echo gone",
        state: "wentHome",
        hadPrompt: true,
        endedAt: new Date(),
      },
      {
        sessionId: "o1",
        cwd: WORK,
        startCwd: WORK,
        deskName: "Foxtrot other",
        state: "needsPermission",
      },
    ]);
    await signInAsOwner(context);

    // When the owner opens the office on a phone
    await page.goto("/");
    const board = page.getByTestId("phone-board");
    await expect(board).toBeVisible();

    // Then the lanes run Needs you, Working, Idle, Asleep, Went home and All, in that order
    expect(
      await board
        .locator('section[data-testid^="phone-lane-"]')
        .evaluateAll((lanes) =>
          lanes.map((lane) => lane.getAttribute("aria-label")),
        ),
    ).toEqual(["Needs you", "Working", "Idle", "Asleep", "Went home", "All"]);
    await expect(board.getByTestId("phone-board-dot")).toHaveCount(6);

    // And Needs you counts and shows the Review desk, with the other company folded to its heading below
    const needs = page.getByTestId("phone-lane-needs-you");
    await expect(needs.getByTestId("phone-lane-count")).toHaveText("1");
    await expect(needs.getByTestId("list-row-name")).toHaveText([
      "Check report",
    ]);
    const theirs = needs.getByRole("button", { name: "work 1" });
    await expect(theirs).toHaveAttribute("aria-expanded", "false");

    // And tapping that heading shows the other company's desk under it
    await theirs.tap();
    await expect(needs.getByTestId("list-row-name")).toHaveText([
      "Check report",
      "Foxtrot other",
    ]);

    // And each other desk shows in its own lane
    await expect(
      page.getByTestId("phone-lane-working").getByTestId("list-row-name"),
    ).toHaveText("Busy bee");
    await expect(
      page.getByTestId("phone-lane-idle").getByTestId("list-row-name"),
    ).toHaveText("Rest a while");
    await expect(page.getByTestId("phone-lane-went-home")).toContainText(
      "Echo gone",
    );

    // And All lists the company's three live desks
    await expect(
      page.getByTestId("phone-lane-all").getByTestId("list-row"),
    ).toHaveCount(3);
  });

  /** Fourteen desks that need the owner, so a lane is taller than the screen. */
  const crowd = () =>
    seed(
      Array.from({ length: 14 }, (_, i) => ({
        sessionId: `n${i}`,
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: `Task ${String(i + 1).padStart(2, "0")}`,
        state: "review",
      })),
    );

  test("a sideways swipe moves one lane and the dots follow, and a vertical swipe scrolls the lane only", async ({
    context,
    page,
  }) => {
    // Given fourteen desks that need the owner, so the first lane scrolls
    await crowd();
    await signInAsOwner(context);
    await page.goto("/");
    const lanes = page.getByTestId("phone-board-lanes");
    const scroll = page
      .getByTestId("phone-lane-needs-you")
      .getByTestId("phone-lane-scroll");
    const dots = page.getByTestId("phone-board-dot");
    const names = page
      .getByTestId("phone-lane-needs-you")
      .getByTestId("list-row-name");
    await expect(names).toHaveCount(14);
    await expect(dots.first()).toHaveAttribute("data-active", "true");

    // When the owner swipes up on a row
    const from = await centerOf(names.nth(2));
    await touchDrag(page, from, { x: from.x, y: from.y - 200 });

    // Then the lane scrolled and the board did not move sideways
    await expect
      .poll(() => scroll.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    expect(await lanes.evaluate((el) => el.scrollLeft)).toBe(0);

    // When the owner swipes left
    const width = await lanes.evaluate((el) => el.clientWidth);
    await touchDrag(page, { x: width - 40, y: from.y }, { x: 40, y: from.y });

    // Then the Working lane is in view and its dot is the lit one
    await expect.poll(() => lanes.evaluate((el) => el.scrollLeft)).toBe(width);
    await expect(dots.nth(1)).toHaveAttribute("data-active", "true");
    await expect(dots.first()).toHaveAttribute("data-active", "false");
  });

  test("typing in search replaces the lanes and dots with results, and clearing returns to the lane the owner was on", async ({
    context,
    page,
  }) => {
    // Given a Working desk and a desk in Review
    await seed([
      {
        sessionId: "w1",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Busy bee",
        state: "working",
      },
      {
        sessionId: "r1",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Check report",
        state: "review",
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const lanes = page.getByTestId("phone-board-lanes");
    await expect(page.getByTestId("phone-lane-working")).toBeAttached();

    // And the owner swiped to the Working lane
    const width = await lanes.evaluate((el) => el.clientWidth);
    const y = (await centerOf(page.getByTestId("phone-board"))).y;
    await touchDrag(page, { x: width - 40, y }, { x: 40, y });
    await expect(page.getByTestId("phone-board-dot").nth(1)).toHaveAttribute(
      "data-active",
      "true",
    );

    // When the owner types a search
    const field = page.getByRole("searchbox", { name: "Search employees" });
    await field.fill("busy");

    // Then results replace the lanes and the dots
    await expect(lanes).toHaveCount(0);
    await expect(page.getByTestId("phone-board-dot")).toHaveCount(0);
    await expect(page.getByTestId("list-row-name")).toHaveText("Busy bee");

    // When the owner clears the search
    await page.getByRole("button", { name: "Clear search" }).click();

    // Then the Working lane is in view again
    await expect(lanes).toBeVisible();
    await expect.poll(() => lanes.evaluate((el) => el.scrollLeft)).toBe(width);
    await expect(page.getByTestId("phone-board-dot").nth(1)).toHaveAttribute(
      "data-active",
      "true",
    );
  });

  test("the Asleep lane's header offers Wake all, which sends one order per sleeper", async ({
    context,
    page,
  }) => {
    // Given two sleeping desks and a log of orders
    await seed(
      ["s1", "s2"].map((id) => ({
        sessionId: id,
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: `Sleeper ${id}`,
        state: "waitingForYou" as const,
        notRunning: true as const,
        hadPrompt: true,
      })),
    );
    await clearCommands();
    await signInAsOwner(context);
    await page.goto("/");

    // When the owner swipes to the Asleep lane and taps Wake all
    await swipeLanes(page, 3);
    const asleep = page.getByTestId("phone-lane-asleep");
    await expect(asleep.getByTestId("list-row-name")).toHaveCount(2);
    await asleep.getByRole("button", { name: "Wake all (2)" }).tap();

    // Then one wake order goes out per sleeper
    await expect.poll(async () => (await readCommands()).length).toBe(2);
    expect((await readCommands()).map((command) => command.kind)).toEqual([
      "wake",
      "wake",
    ]);
  });

  test("the Idle lane lists the desks of an offline Mac under a Mac offline heading", async ({
    context,
    page,
  }) => {
    // Given an Idle desk whose Mac went quiet
    await seed([
      {
        sessionId: "i1",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Rest a while",
        state: "idle",
      },
    ]);
    await withE2eDb((db) =>
      db
        .collection("machines")
        .updateOne(
          { machineId: "air" },
          { $set: { lastSeenAt: new Date(Date.now() - 600_000) } },
        ),
    );
    await signInAsOwner(context);

    // When the owner opens the Idle lane
    await page.goto("/");
    await swipeLanes(page, 2);

    // Then the desk sits under the heading
    const idle = page.getByTestId("phone-lane-idle");
    await expect(
      idle.getByRole("heading", { name: "Mac offline" }),
    ).toBeVisible();
    await expect(idle.getByTestId("list-row-name")).toHaveText("Rest a while");
  });

  test("the lane is kept while a card opens and closes, and a reload returns to Needs you", async ({
    context,
    page,
  }) => {
    // Given a Working desk
    await seed([
      {
        sessionId: "w1",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Busy bee",
        state: "working",
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    await swipeLanes(page, 1);
    const dots = page.getByTestId("phone-board-dot");
    await expect(dots.nth(1)).toHaveAttribute("data-active", "true");

    // When the owner opens its card and closes it
    await page
      .getByTestId("phone-lane-working")
      .getByTestId("list-row-name")
      .tap();
    await expect(page.getByTestId("details-panel")).toBeVisible();
    await page
      .getByRole("button", { name: /^Close/ })
      .first()
      .tap();
    await expect(page.getByTestId("details-panel")).toBeHidden();

    // Then the Working lane is still the one in view, and the dots are not buttons
    await expect(dots.nth(1)).toHaveAttribute("data-active", "true");
    await expect(
      page.getByTestId("phone-board-dots").getByRole("button"),
    ).toHaveCount(0);

    // And a reload opens on Needs you again
    await page.reload();
    await expect(dots.first()).toHaveAttribute("data-active", "true");
  });

  test("the lanes show from the first answer while the office layout file is held back", async ({
    context,
    page,
  }) => {
    // Given a Working desk and the office's layout file held back
    await seed([
      {
        sessionId: "w1",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Busy bee",
        state: "working",
      },
    ]);
    await signInAsOwner(context);
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/assets/office-layout.json", async (route) => {
      await released;
      await route.continue();
    });

    try {
      // When the owner opens the office
      await page.goto("/");

      // Then the desk shows in its lane before the layout arrives
      await expect(
        page.getByTestId("phone-lane-working").getByTestId("list-row-name"),
      ).toHaveText("Busy bee");
    } finally {
      release();
    }
  });

  test("the Working lane keeps its order while a finger is on it and shows the new order once the finger lifts", async ({
    context,
    page,
  }) => {
    // Given two Working desks, the one with the newer step first
    const now = Date.now();
    await seed(
      [
        ["a", "Alpha", 1_000],
        ["b", "Bravo", 2_000],
      ].map(([id, name, ago]) => ({
        sessionId: id as string,
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: name as string,
        state: "working" as const,
        activityAt: new Date(now - (ago as number) * 60),
      })),
    );
    await signInAsOwner(context);
    await page.goto("/");
    await swipeLanes(page, 1);
    const names = page
      .getByTestId("phone-lane-working")
      .getByTestId("list-row-name");
    await expect(names).toHaveText(["Alpha", "Bravo"]);

    // When a finger rests on a row and Bravo takes a newer step meanwhile
    const from = await centerOf(names.first());
    const lift = await touchDrag(
      page,
      from,
      { x: from.x, y: from.y + 2 },
      {
        release: false,
      },
    );
    await withE2eDb((db) =>
      db
        .collection("sessions")
        .updateOne(
          { sessionId: "b" },
          { $set: { activityAt: new Date(), changedAt: new Date() } },
        ),
    );
    await waitForTwoRefreshes(page);

    // Then the rows keep their order under the finger
    await expect(names).toHaveText(["Alpha", "Bravo"]);

    // When the finger lifts
    await lift();

    // Then Bravo moves to the top
    await expect(names).toHaveText(["Bravo", "Alpha"]);
  });

  test("the Working lane shows the new order once the finger is taken over by the browser with a touchcancel", async ({
    context,
    page,
  }) => {
    // Given two Working desks, the one with the newer step first
    const now = Date.now();
    await seed(
      [
        ["a", "Alpha", 1_000],
        ["b", "Bravo", 2_000],
      ].map(([id, name, ago]) => ({
        sessionId: id as string,
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: name as string,
        state: "working" as const,
        activityAt: new Date(now - (ago as number) * 60),
      })),
    );
    await signInAsOwner(context);
    await page.goto("/");
    await swipeLanes(page, 1);
    const names = page
      .getByTestId("phone-lane-working")
      .getByTestId("list-row-name");
    await expect(names).toHaveText(["Alpha", "Bravo"]);

    // When a finger rests on a row and Bravo takes a newer step meanwhile
    const from = await centerOf(names.first());
    const end = await touchDrag(
      page,
      from,
      { x: from.x, y: from.y + 2 },
      { release: false, cancel: true },
    );
    await withE2eDb((db) =>
      db
        .collection("sessions")
        .updateOne(
          { sessionId: "b" },
          { $set: { activityAt: new Date(), changedAt: new Date() } },
        ),
    );
    await waitForTwoRefreshes(page);

    // Then the rows keep their order under the finger
    await expect(names).toHaveText(["Alpha", "Bravo"]);

    // When the browser cancels the touch instead of lifting the finger
    await end();

    // Then Bravo moves to the top
    await expect(names).toHaveText(["Bravo", "Alpha"]);
  });

  test("the Working lane stays held while the finger scrolls the lane and is still down", async ({
    context,
    page,
  }) => {
    // Given fourteen Working desks, the newest step first
    const now = Date.now();
    await seed(
      Array.from({ length: 14 }, (_, i) => ({
        sessionId: `w${i}`,
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: `Task ${String(i + 1).padStart(2, "0")}`,
        state: "working" as const,
        activityAt: new Date(now - (i + 1) * 1_000),
      })),
    );
    await signInAsOwner(context);
    await page.goto("/");
    await swipeLanes(page, 1);
    const lane = page.getByTestId("phone-lane-working");
    const names = lane.getByTestId("list-row-name");
    await expect(names).toHaveCount(14);

    // When a finger scrolls the lane and stays down, and the last desk takes the newest step meanwhile
    const from = await centerOf(names.nth(2));
    const lift = await touchDrag(
      page,
      from,
      { x: from.x, y: from.y - 200 },
      {
        release: false,
      },
    );
    expect(
      await lane
        .getByTestId("phone-lane-scroll")
        .evaluate((el) => el.scrollTop),
    ).toBeGreaterThan(0);
    await withE2eDb((db) =>
      db
        .collection("sessions")
        .updateOne(
          { sessionId: "w13" },
          { $set: { activityAt: new Date(), changedAt: new Date() } },
        ),
    );
    await waitForTwoRefreshes(page);

    // Then the order is the same under the finger
    await expect(names.first()).toHaveText("Task 01");
    await expect(names.last()).toHaveText("Task 14");

    // When the finger lifts
    await lift();

    // Then the newest step's desk is first
    await expect(names.first()).toHaveText("Task 14");
  });

  test("the Working lane shows the new order once the finger lifts after the touched row left the lane", async ({
    context,
    page,
  }) => {
    // Given three Working desks, the newest step first
    const now = Date.now();
    await seed(
      [
        ["a", "Alpha", 1_000],
        ["b", "Bravo", 2_000],
        ["c", "Charlie", 3_000],
      ].map(([id, name, ago]) => ({
        sessionId: id as string,
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: name as string,
        state: "working" as const,
        activityAt: new Date(now - (ago as number) * 60),
      })),
    );
    await signInAsOwner(context);
    await page.goto("/");
    await swipeLanes(page, 1);
    const names = page
      .getByTestId("phone-lane-working")
      .getByTestId("list-row-name");
    await expect(names).toHaveText(["Alpha", "Bravo", "Charlie"]);

    // When a finger rests on Alpha, Alpha ends its turn and Charlie takes the newest step
    const from = await centerOf(names.first());
    const lift = await touchDrag(
      page,
      from,
      { x: from.x, y: from.y + 2 },
      { release: false },
    );
    await withE2eDb(async (db) => {
      const sessions = db.collection("sessions");
      await sessions.updateOne(
        { sessionId: "a" },
        { $set: { state: "review", changedAt: new Date() } },
      );
      await sessions.updateOne(
        { sessionId: "c" },
        { $set: { activityAt: new Date(), changedAt: new Date() } },
      );
    });
    await waitForTwoRefreshes(page);

    // And the finger lifts
    await lift();

    // Then the lane shows the live order
    await expect(names).toHaveText(["Charlie", "Bravo"]);
  });
});
