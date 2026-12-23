import { expect, type Page, test } from "@playwright/test";
import {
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

/** Two companies on one online Mac, with one employee in the first. */
test.beforeEach(async () => {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: "/Users/q/personal" },
      { machineId: "air", path: "/Users/q/work" },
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

/** Opens the palette and types a query. */
async function search(page: Page, query: string) {
  await page.keyboard.press("Meta+k");
  await expect(
    page.getByRole("dialog", { name: "Find an employee" }),
  ).toBeVisible();
  await page.getByRole("combobox", { name: "Find an employee" }).fill(query);
}

test.describe("commands in Cmd+K", () => {
  test("typing a command's name lists it, Cmd+Enter does nothing on it, and Enter runs it", async ({
    context,
    page,
  }) => {
    // Given the board with the palette open and nothing typed
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await page.keyboard.press("Meta+k");
    const palette = page.getByRole("dialog", { name: "Find an employee" });
    await expect(palette).toBeVisible();

    // Then no command is listed before the owner types
    await expect(page.getByRole("option")).toHaveCount(0);

    // When the owner types part of "Settings"
    await page
      .getByRole("combobox", { name: "Find an employee" })
      .fill("settin");

    // Then the command is listed under Commands, highlighted, and the footer says Enter runs it
    const row = page.getByRole("option", { name: "Settings" });
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("group", { name: "Commands" })).toBeVisible();
    await expect(palette).toContainText("Enter run");
    await expect(palette).not.toContainText("Remote Control");

    // When the owner presses Cmd+Enter
    await page.keyboard.press("Meta+Enter");

    // Then nothing runs and the palette stays
    await expect(palette).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);

    // When the owner presses Enter
    await page.keyboard.press("Enter");

    // Then the palette closes and Settings opens
    await expect(palette).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  });

  test("clicking All companies opens the panel, Enter on Hire opens the form, and All companies is not offered while its panel is open", async ({
    context,
    page,
  }) => {
    // Given the board
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(1);

    // When the owner types "all comp" and clicks the command
    await search(page, "all comp");
    await page.getByRole("option", { name: "All companies" }).click();

    // Then the palette closes and the All companies panel opens
    await expect(
      page.getByRole("dialog", { name: "Find an employee" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("dialog", { name: "All companies" }),
    ).toBeVisible();

    // When the owner searches it again
    await search(page, "all comp");

    // Then it is not offered, since its panel is open
    await expect(
      page.getByRole("option", { name: "All companies" }),
    ).toHaveCount(0);

    // When the owner types "hire" and presses Enter
    await page.getByRole("combobox", { name: "Find an employee" }).fill("hire");
    await page.keyboard.press("Enter");

    // Then the Hire form opens and the All companies panel stays behind it
    await expect(
      page.getByRole("dialog", { name: "Hire an employee" }),
    ).toBeVisible();
    await expect(
      page.getByRole("dialog", { name: "All companies" }),
    ).toBeVisible();
  });
});
