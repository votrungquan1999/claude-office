import { expect, test } from "@playwright/test";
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

test.describe("swapping the view from Cmd+K", () => {
  test("Pixel office on and off swap the board and the pixel office, only the one that applies is listed, the view survives a reload, and the All companies panel closes", async ({
    context,
    page,
  }) => {
    // Given the board
    await signInAsOwner(context);
    await page.goto("/");
    const board = page.getByTestId("status-board");
    await expect(board).toBeVisible();
    const options = page.getByRole("option");

    // When the owner types "pixel"
    await search(page, "pixel");

    // Then only Pixel office on is listed
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveText("Pixel office on");

    // When the owner presses Enter
    await page.keyboard.press("Enter");

    // Then the pixel office replaces the board
    await expect(board).toHaveCount(0);
    await expect(page.locator("canvas").first()).toBeVisible();

    // When the owner types "pixel" again
    await search(page, "pixel");

    // Then only Pixel office off is listed, with a note that it shows the board
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveText("Pixel office offshows the board");

    // When the owner reloads the page
    await page.keyboard.press("Escape");
    await page.reload();

    // Then the pixel office is still on screen
    await expect(page.locator("canvas").first()).toBeVisible();
    await expect(board).toHaveCount(0);

    // When the owner opens All companies and then runs Pixel office off with a click
    await search(page, "all comp");
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: "All companies" });
    await expect(panel).toBeVisible();
    await search(page, "pixel office off");
    await options.first().click();

    // Then the board is back and the panel is closed
    await expect(board).toBeVisible();
    await expect(panel).toHaveCount(0);
  });

  test("the word board finds no view command, and Settings shows the new pick", async ({
    context,
    page,
  }) => {
    // Given the board
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("status-board")).toBeVisible();

    // When the owner types "office", which finds Pixel office on, and then "board"
    await search(page, "office");
    await expect(
      page.getByRole("option", { name: /Pixel office on/ }),
    ).toHaveCount(1);
    await page
      .getByRole("combobox", { name: "Find an employee" })
      .fill("board");

    // Then no command is listed for "board"
    await expect(
      page.getByRole("option", { name: /Pixel office/ }),
    ).toHaveCount(0);

    // When the owner runs Pixel office on and opens Settings
    await page
      .getByRole("combobox", { name: "Find an employee" })
      .fill("pixel office on");
    await page.keyboard.press("Enter");
    await search(page, "settings");
    await page.keyboard.press("Enter");

    // Then Settings shows Pixel office as the pick
    await expect(
      page
        .getByRole("dialog", { name: "Settings" })
        .getByRole("button", { name: "Pixel office" }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("swapping the view from Cmd+K on an iPad", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  test("tapping Search, typing and tapping the row swaps the view", async ({
    context,
    page,
  }) => {
    // Given the board on an iPad
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("status-board")).toBeVisible();

    // When the owner taps Search, types "pixel" and taps the row
    await page
      .getByRole("button", { name: /⌘K Search/ })
      .first()
      .tap();
    await page
      .getByRole("combobox", { name: "Find an employee" })
      .fill("pixel");
    await page.getByRole("option", { name: /Pixel office on/ }).tap();

    // Then the pixel office replaces the board
    await expect(page.getByTestId("status-board")).toHaveCount(0);
    await expect(page.locator("canvas").first()).toBeVisible();
  });
});
