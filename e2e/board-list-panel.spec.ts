import { expect, test } from "@playwright/test";
import {
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  waitForEmployees,
  withE2eDb,
} from "./helpers";

// No stored view, so the desktop opens on the board
test.use({
  viewport: { width: 1280, height: 800 },
  hasTouch: false,
  storageState: { cookies: [], origins: [] },
});

test.afterEach(async () => {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), []);
    await db.collection("machines").deleteMany({});
    await db.collection("sessions").deleteMany({});
  });
});

test("beside the board the list keeps Everyone and Went home only, and beside the pixel office it shows Needs you and In other companies again", async ({
  context,
  page,
}) => {
  // Given a Review desk here and one waiting in another company
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: "/Users/q/personal" },
      { machineId: "air", path: "/Users/q/work" },
    ]);
    await db.collection("machines").deleteMany({});
    await seedSessions(
      db.collection("sessions"),
      [
        { sessionId: "mine", cwd: "/Users/q/personal", deskName: "Mine" },
        { sessionId: "theirs", cwd: "/Users/q/work", deskName: "Theirs" },
      ].map((row) => ({
        ...row,
        machineId: "air",
        machineName: "Air",
        startCwd: row.cwd,
        state: "review",
        stateSince: new Date(),
      })),
    );
  });
  await seedOnlineMachine("air", "Air");
  await signInAsOwner(context);

  // When the desktop opens on the board
  await page.goto("/");
  await expect(page.getByTestId("status-board")).toBeVisible();
  const list = page.getByTestId("list-panel");
  // The board shows both desks once the first answer is in
  await expect(page.getByTestId("board-lane-needs-you")).toContainText("Mine");

  // Then the list has no Needs you and no In other companies, which the board already shows
  await expect(list.getByRole("region", { name: "Needs you" })).toHaveCount(0);
  await expect(
    list.getByRole("region", { name: "In other companies" }),
  ).toHaveCount(0);

  // And it keeps Everyone and Went home
  await expect(list.getByRole("region", { name: "Everyone" })).toBeVisible();
  await expect(list.getByTestId("list-everyone")).toContainText("Mine");
  await expect(
    list.getByRole("region", { name: "Went home today" }),
  ).toBeVisible();

  // When the owner picks the pixel office in Settings
  await page.getByRole("button", { name: "Settings" }).click();
  await page
    .getByRole("dialog", { name: "Settings" })
    .getByRole("button", { name: "Pixel office" })
    .click();
  await page.keyboard.press("Escape");
  await waitForEmployees(page, 1);

  // Then the list shows Needs you and In other companies again
  await expect(list.getByRole("region", { name: "Needs you" })).toBeVisible();
  await expect(
    list.getByRole("region", { name: "In other companies" }),
  ).toBeVisible();
});
