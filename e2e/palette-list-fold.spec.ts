import { expect, test } from "@playwright/test";
import { OFFICE_VIEW_STORAGE } from "./constants";
import {
  search,
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  withE2eDb,
} from "./helpers";

// No stored view, so the desktop opens on the board
test.use({
  viewport: { width: 1280, height: 800 },
  hasTouch: false,
  storageState: { cookies: [], origins: [] },
});

/** One company on one online Mac, with one employee. */
test.beforeEach(async () => {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: "/Users/q/personal" },
    ]);
    await db.collection("machines").deleteMany({});
    await seedSessions(db.collection("sessions"), [
      {
        machineId: "air",
        machineName: "Air",
        sessionId: "p1",
        cwd: "/Users/q/personal/app",
        startCwd: "/Users/q/personal/app",
        deskName: "Fix the ledger export",
      },
    ]);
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

test.describe("folding the employee list from Cmd+K", () => {
  test("Fold the list and Open the list swap, only the one that applies is listed, a card and the All companies panel stay open, and a reload starts the list as Settings says", async ({
    context,
    page,
  }) => {
    // Given the board with the list open and a card open
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("list-panel");
    const folded = page.getByRole("button", { name: /open the list/ });
    const options = page.getByRole("option");
    await list.getByTestId("list-row").first().click();
    const card = page.getByTestId("details-panel");
    await expect(card).toBeVisible();

    // When the owner types "fold"
    await search(page, "fold");

    // Then only Fold the list is listed, and "open the" finds nothing
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveText("Fold the list");
    await page
      .getByRole("combobox", { name: "Find an employee" })
      .fill("open the");
    await expect(options).toHaveCount(0);

    // When the owner runs Fold the list
    await page.getByRole("combobox", { name: "Find an employee" }).fill("fold");
    await page.keyboard.press("Enter");

    // Then the list is gone, the folded strip shows and the card is still open
    await expect(list).toHaveCount(0);
    await expect(folded).toBeVisible();
    await expect(card).toBeVisible();

    // When the owner types "open the"
    await search(page, "open the");

    // Then only Open the list is listed, and "fold" finds nothing
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveText("Open the list");
    await page.getByRole("combobox", { name: "Find an employee" }).fill("fold");
    await expect(options).toHaveCount(0);

    // When the owner runs Open the list with a real mouse click
    await page
      .getByRole("combobox", { name: "Find an employee" })
      .fill("open the");
    await options.first().click();

    // Then the list is back and the card is still open
    await expect(list).toBeVisible();
    await expect(folded).toHaveCount(0);
    await expect(card).toBeVisible();

    // When the All companies panel is open and the owner folds the list
    await search(page, "all comp");
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: "All companies" });
    await expect(panel).toBeVisible();
    await search(page, "fold");
    await page.keyboard.press("Enter");

    // Then the list folds and the panel stays open
    await expect(folded).toBeVisible();
    await expect(panel).toBeVisible();

    // When the owner reloads
    await page.keyboard.press("Escape");
    await page.reload();

    // Then the list starts open again, as Settings says
    await expect(page.getByTestId("list-panel")).toBeVisible();
  });
});

test.describe("folding the employee list from Cmd+K in the pixel office", () => {
  test.use({ storageState: OFFICE_VIEW_STORAGE });

  test("Fold the list and Open the list work with Meta+k", async ({
    context,
    page,
  }) => {
    // Given the pixel office with the list open
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.locator("canvas").first()).toBeVisible();
    const list = page.getByTestId("list-panel");
    await expect(list).toBeVisible();

    // When the owner runs Fold the list
    await search(page, "fold");
    await page.keyboard.press("Enter");

    // Then the list is gone and the folded strip shows
    await expect(list).toHaveCount(0);
    const folded = page.getByRole("button", { name: /open the list/ });
    await expect(folded).toBeVisible();

    // When the owner runs Open the list
    await search(page, "open the");
    await page.keyboard.press("Enter");

    // Then the list is back
    await expect(list).toBeVisible();
    await expect(folded).toHaveCount(0);
  });
});

test.describe("folding the employee list from Cmd+K on an iPad", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  test("tapping Search, typing and tapping the row folds the list", async ({
    context,
    page,
  }) => {
    // Given the board on an iPad with the list open
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("list-panel");
    await expect(list).toBeVisible();

    // When the owner taps Search, types "fold" and taps the row
    await page
      .getByRole("button", { name: /⌘K Search/ })
      .first()
      .tap();
    await page.getByRole("combobox", { name: "Find an employee" }).fill("fold");
    await page.getByRole("option", { name: /Fold the list/ }).tap();

    // Then the list is gone and the folded strip shows
    await expect(list).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /open the list/ }),
    ).toBeVisible();
  });
});
