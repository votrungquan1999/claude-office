import { expect, test } from "@playwright/test";
import {
  bottomOf,
  overlaps,
  type SeedSession,
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  swipeLanes,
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

/** Seeds the sessions of the company, replacing every earlier one. */
async function seed(rows: SeedSession[]) {
  await withE2eDb((db) =>
    seedSessions(
      db.collection("sessions"),
      rows.map((row) => ({ machineId: "air", machineName: "Air", ...row })),
    ),
  );
}

test("a conversation that arrives after the phone's board showed gets a new dot until it is opened there", async ({
  context,
  page,
}) => {
  // Given one conversation and the phone's board already showing
  await seed([
    {
      sessionId: "old",
      cwd: PERSONAL,
      startCwd: PERSONAL,
      deskName: "Old task",
      startedAt: new Date(Date.now() - 60 * 60_000),
    },
  ]);
  await signInAsOwner(context);
  await page.goto("/");
  const idle = page.getByTestId("phone-lane-idle");
  const names = idle.getByTestId("list-row-name");
  await swipeLanes(page, 2);
  await expect(names).toHaveText(["Old task"]);
  const dots = idle.getByTestId("list-row-new");
  await expect(dots).toHaveCount(0);

  // When a new conversation starts
  await withE2eDb((db) =>
    db.collection("sessions").insertOne({
      machineId: "air",
      machineName: "Air",
      sessionId: "fresh",
      deskName: "Fresh task",
      cwd: PERSONAL,
      state: "idle",
      startedAt: new Date(),
      changedAt: new Date(),
    }),
  );

  // Then it joins the top with the only new dot
  await expect(names).toHaveText(["Fresh task", "Old task"], {
    timeout: 20_000,
  });
  await expect(dots).toHaveCount(1);

  // When the owner opens it
  await names.first().tap();

  // Then the dot is gone
  await expect(dots).toHaveCount(0);
});

test("the bottom bar sits at the screen's bottom with Search and Hire and no Went home button, Search puts the cursor in the search field, and Hire opens the hire dialog", async ({
  context,
  page,
}) => {
  // Given a company with one employee that went home today
  await seed([
    {
      sessionId: "idle",
      cwd: PERSONAL,
      startCwd: PERSONAL,
      deskName: "Alpha idle",
    },
    {
      sessionId: "gone",
      cwd: PERSONAL,
      startCwd: PERSONAL,
      deskName: "Echo gone",
      state: "wentHome",
      hadPrompt: true,
      endedAt: new Date(),
    },
  ]);
  await signInAsOwner(context);
  await page.goto("/");
  const bar = page.getByTestId("phone-bottom-bar");
  await expect(page.getByTestId("phone-board")).toBeVisible();

  // Then the bar has Search and Hire and no Went home button
  const search = bar.getByRole("button", { name: "Search" });
  const hire = bar.getByRole("button", { name: "+ Hire" });
  await expect(search).toBeVisible();
  await expect(hire).toBeVisible();
  await expect(bar.getByRole("button", { name: /Went home/ })).toHaveCount(0);

  // And the bar ends at the screen's bottom with buttons tall and wide enough to tap
  expect(await bottomOf(bar)).toBeCloseTo(page.viewportSize()?.height ?? 0, 0);
  for (const button of [search, hire]) {
    const box = await button.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
  }

  // And the buttons overlap neither each other nor the status line, and Hire is not in the company strip
  expect(await overlaps(search, hire)).toBe(false);
  expect(await overlaps(hire, page.getByTestId("last-updated"))).toBe(false);
  await expect(
    page.getByTestId("company-strip").getByTestId("hire-button"),
  ).toHaveCount(0);

  // When the owner presses Search
  await search.click();

  // Then the search field has the focus
  await expect(
    page.getByRole("searchbox", { name: "Search employees" }),
  ).toBeFocused();

  // When the owner taps Hire
  await hire.tap();

  // Then the hire dialog opens
  await expect(page.getByTestId("hire-dialog")).toBeVisible();
});

test("tapping a row, in its lane or under another company, opens the employee's details sheet over the board, and closing it brings the board and the bar back", async ({
  context,
  page,
}) => {
  // Given an idle employee, one that asks, and one that asks in another company
  await seed([
    {
      sessionId: "idle",
      cwd: PERSONAL,
      startCwd: PERSONAL,
      deskName: "Alpha idle",
    },
    {
      sessionId: "asks",
      cwd: PERSONAL,
      startCwd: PERSONAL,
      deskName: "Beta asks",
      state: "waitingForYou",
    },
    {
      sessionId: "other",
      cwd: WORK,
      startCwd: WORK,
      deskName: "Foxtrot other",
      state: "needsPermission",
    },
  ]);
  await signInAsOwner(context);
  await page.goto("/");
  const panel = page.getByTestId("details-panel");

  // When the owner taps the Needs you row
  await page
    .getByTestId("phone-lane-needs-you")
    .getByRole("button", { name: /Beta asks/ })
    .click();

  // Then its details open and the bottom bar steps aside
  await expect(panel).toContainText("Beta asks");
  await expect(page.getByTestId("phone-bottom-bar")).toHaveCount(0);

  // When the owner closes the sheet
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toHaveCount(0);

  // Then the board and the bar are back
  await expect(page.getByTestId("phone-bottom-bar")).toBeVisible();
  await expect(page.getByTestId("phone-board")).toBeVisible();

  // When the owner opens the other company's section and taps its desk
  const needs = page.getByTestId("phone-lane-needs-you");
  await needs.getByRole("button", { name: /^work / }).click();
  await needs.getByRole("button", { name: /Foxtrot other/ }).click();

  // Then that employee's details open
  await expect(panel).toContainText("Foxtrot other");
});

test("a row shows its name on its own line and its repo tags on the line below", async ({
  context,
  page,
}) => {
  // Given an employee with two repo tags
  await seed([
    {
      sessionId: "a",
      cwd: PERSONAL,
      startCwd: PERSONAL,
      deskName: "Audit the signup emails",
      tags: [
        { name: "api", key: "aaaaaaaaaaaa" },
        { name: "web", key: "bbbbbbbbbbbb" },
      ],
    },
  ]);
  await signInAsOwner(context);

  // When the owner opens the office on the phone
  await page.goto("/");
  const row = page.getByTestId("phone-lane-all").getByTestId("list-row");
  await expect(row.getByTestId("list-row-name")).toHaveText(
    "Audit the signup emails",
  );

  // Then the row shows its first tag and +1 below the name
  await expect(row.getByTestId("list-row-tag")).toHaveText("#api");
  await expect(row).toContainText("+1");
  const name = await row.getByTestId("list-row-name").boundingBox();
  const tag = await row.getByTestId("list-row-tag").boundingBox();
  expect(tag?.y).toBeGreaterThanOrEqual((name?.y ?? 0) + (name?.height ?? 0));
});
