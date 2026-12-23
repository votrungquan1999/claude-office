import { expect, type Page, test } from "@playwright/test";
import {
  type SeedSession,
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

/** Seeds the given employees of the personal company, replacing every earlier one. */
async function seed(rows: SeedSession[]) {
  await withE2eDb((db) =>
    seedSessions(
      db.collection("sessions"),
      rows.map((row) => ({
        machineId: "air",
        machineName: "Air",
        cwd: "/Users/q/personal/app",
        startCwd: "/Users/q/personal/app",
        ...row,
      })),
    ),
  );
}

/** Opens the palette and types a query. */
async function search(page: Page, query: string) {
  await page.keyboard.press("Meta+k");
  await expect(
    page.getByRole("dialog", { name: "Find an employee" }),
  ).toBeVisible();
  await page.getByRole("combobox", { name: "Find an employee" }).fill(query);
}

test.describe("commands in Cmd+K", () => {
  test("typing a command's name lists it, Cmd+Enter and Cmd+click do nothing on it, and Enter runs it", async ({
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

    // When the owner Cmd+clicks the command
    await row.click({ modifiers: ["Meta"] });

    // Then nothing runs either, and the keys still reach the search box
    await expect(palette).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
    await expect(
      page.getByRole("combobox", { name: "Find an employee" }),
    ).toBeFocused();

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

  test("a command whose name the text starts goes above the desks, one it only starts a later word of goes below them, and text from inside a word finds no command", async ({
    context,
    page,
  }) => {
    // Given employees whose names start like Hire, hold "settings" inside a word, and start like "companies"
    await seed([
      { sessionId: "h1", deskName: "Hotfix the login" },
      { sessionId: "s1", deskName: "Fix settings page" },
      { sessionId: "c1", deskName: "Companies audit" },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(3);
    const options = page.getByRole("option");

    // When the owner types "h"
    await search(page, "h");

    // Then Hire comes before the desk that starts with h
    await expect(options.first()).toContainText("Hire");
    await expect(options.nth(1)).toContainText("Hotfix the login");

    // When the owner types "companies"
    await search(page, "companies");

    // Then the desk comes first and All companies, which "companies" only starts a later word of, comes below it
    await expect(options).toHaveCount(2);
    await expect(options.first()).toContainText("Companies audit");
    await expect(options.last()).toContainText("All companies");

    // When the owner types "ett", which sits inside "Settings"
    await search(page, "ett");

    // Then no command is listed and the desk holding it is
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText("Fix settings page");
  });

  test("a command highlighted below the desks stays highlighted when an earlier departure arrives above it", async ({
    context,
    page,
  }) => {
    // Given a desk that starts with "companies" today and one that went home three days ago
    const today = new Date();
    const earlier = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - 3,
      9,
      5,
    );
    await seed([
      { sessionId: "c1", deskName: "Companies audit" },
      {
        sessionId: "old",
        deskName: "Companies archive",
        state: "wentHome",
        hadPrompt: true,
        endedAt: earlier,
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    const options = page.getByRole("option");

    // When the owner types "companies" and moves down to All companies, below the desk
    await search(page, "companies");
    await page.keyboard.press("ArrowDown");
    await expect(options).toHaveCount(2);
    await expect(options.last()).toContainText("All companies");
    await expect(options.last()).toHaveAttribute("aria-selected", "true");

    // And the earlier departure arrives after the typing pause
    await expect(options).toHaveCount(3);

    // Then All companies, now third, is still the highlighted row and Enter runs it
    await expect(options.nth(2)).toContainText("All companies");
    await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("dialog", { name: "All companies" }),
    ).toBeVisible();
  });

  test("a held Enter does nothing in Settings or in the Hire form that a command opened", async ({
    context,
    page,
  }) => {
    // Given the board
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(1);

    // When the owner runs Settings with Enter and keeps the key down
    await search(page, "settings");
    await page.keyboard.down("Enter");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    // One repeat only: the first would close Settings and focus its button, and a second would open it again
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then Settings is still open
    await expect(settings).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);

    // When the owner runs Hire with Enter and keeps the key down
    await search(page, "hire");
    await page.keyboard.down("Enter");
    const message = page.getByTestId("hire-message");
    await expect(message).toBeVisible();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then the message box got no new line
    await expect(message).toHaveValue("");
  });

  test("a held Enter on a desk does not press the button that regains focus, and an Enter first pressed in the Hire form still repeats there", async ({
    context,
    page,
  }) => {
    // Given the board with the Search button focused
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await page
      .getByRole("button", { name: /⌘K Search/ })
      .first()
      .focus();
    const palette = page.getByRole("dialog", { name: "Find an employee" });

    // When the owner opens the desk with Enter and keeps the key down
    await search(page, "ledger");
    await page.keyboard.down("Enter");
    await expect(palette).toHaveCount(0);
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then the Search button was not pressed, so the palette did not open again
    await expect(palette).toHaveCount(0);

    // When the owner opens Hire, releases Enter, and holds Enter in the message box
    await search(page, "hire");
    await page.keyboard.press("Enter");
    const message = page.getByTestId("hire-message");
    await message.click();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");

    // Then both presses typed a new line
    await expect(message).toHaveValue("\n\n");
  });

  test("an Enter held down before ⌘K opened does not run the highlighted command", async ({
    context,
    page,
  }) => {
    // Given the board with the Search button focused
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await page
      .getByRole("button", { name: /⌘K Search/ })
      .first()
      .focus();

    // When the owner opens the palette with Enter, keeps it down and types a command's name
    await page.keyboard.down("Enter");
    const input = page.getByRole("combobox", { name: "Find an employee" });
    await expect(input).toBeVisible();
    await input.fill("settings");
    await expect(page.getByRole("option", { name: "Settings" })).toBeVisible();
    // One repeat only: a second would close Settings again and hide the failure
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then the held key ran nothing
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);

    // When the owner presses Enter afresh
    await page.keyboard.press("Enter");

    // Then Settings opens
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  });

  test("a double-click on Hire leaves the cursor in the message box, so typing and Escape work", async ({
    context,
    page,
  }) => {
    // Given the board
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(1);

    // When the owner double-clicks Hire and types
    await search(page, "hire");
    await page.getByRole("option", { name: "Hire" }).dblclick();
    const message = page.getByTestId("hire-message");
    await expect(message).toBeVisible();
    await page.keyboard.type("hello");

    // Then the text lands in the message box
    await expect(message).toHaveValue("hello");

    // When the owner presses Escape
    await page.keyboard.press("Escape");

    // Then the form closes
    await expect(message).toHaveCount(0);
  });

  test("a double-click on a command counts as one click, while a quick click elsewhere or the same place later still works", async ({
    context,
    page,
  }) => {
    // Given the board
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    const settings = page.getByRole("dialog", { name: "Settings" });

    // When the owner double-clicks Settings
    await search(page, "settings");
    await page.getByRole("option", { name: "Settings" }).dblclick();

    // Then Settings opens and the second click does not close it
    await expect(settings).toBeVisible();
    await page.waitForTimeout(300);
    await expect(settings).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);

    // When, after the window of the double-click has passed, the owner clicks Settings and, at once, a different place
    await page.waitForTimeout(600);
    await search(page, "settings");
    await page.getByRole("option", { name: "Settings" }).click();
    await expect(settings).toBeVisible();
    await settings.getByRole("button", { name: "Close" }).click();

    // Then the second click works
    await expect(settings).toHaveCount(0);

    // When the owner clicks Settings and clicks the same place after 600 ms
    await page.waitForTimeout(600);
    await search(page, "settings");
    const row = await page
      .getByRole("option", { name: "Settings" })
      .boundingBox();
    if (!row) throw new Error("the Settings row has no box");
    const point = { x: row.x + row.width / 2, y: row.y + row.height / 2 };
    await page.mouse.click(point.x, point.y);
    await expect(settings).toBeVisible();
    await page.waitForTimeout(600);
    await page.mouse.click(point.x, point.y);

    // Then the second click works, and the click on the dimmed page closes Settings
    await expect(settings).toHaveCount(0);
  });
});
