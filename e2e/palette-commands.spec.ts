import { expect, type Page, test } from "@playwright/test";
import {
  type SeedFolder,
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

/** Replaces the folders, the online Macs and the employees with a two-Mac office. */
async function seedTwoMacs(folders: SeedFolder[], rows: SeedSession[]) {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), folders);
    await db.collection("machines").deleteMany({});
    await seedSessions(db.collection("sessions"), rows);
  });
  await seedOnlineMachine("air", "Air");
  await seedOnlineMachine("mini", "Mini");
}

/** The title of the employee list, which names the company on screen. */
const listTitle = (page: Page) => page.getByTestId("list-title");

test.describe("company commands in Cmd+K", () => {
  test("typing a company's name switches to it, the Mac's name tells same-named companies apart, and the viewed company is never listed", async ({
    context,
    page,
  }) => {
    // Given personal on Air and on Mini, work on Air, with the office on personal (Air)
    await seedTwoMacs(
      [
        { machineId: "air", path: "/Users/q/personal" },
        { machineId: "air", path: "/Users/q/work" },
        { machineId: "mini", path: "/Users/q/personal" },
      ],
      [
        {
          machineId: "air",
          machineName: "Air",
          sessionId: "p1",
          cwd: "/Users/q/personal/app",
          startCwd: "/Users/q/personal/app",
          deskName: "Air personal desk",
        },
        {
          machineId: "air",
          machineName: "Air",
          sessionId: "w1",
          cwd: "/Users/q/work/app",
          startCwd: "/Users/q/work/app",
          deskName: "Work desk",
        },
        {
          machineId: "mini",
          machineName: "Mini",
          sessionId: "m1",
          cwd: "/Users/q/personal/app",
          startCwd: "/Users/q/personal/app",
          deskName: "Mini personal desk",
        },
      ],
    );
    await signInAsOwner(context);
    await page.goto("/");
    await expect(listTitle(page)).toContainText("personal");
    const options = page.getByRole("option");

    // When the owner types "personal"
    await search(page, "personal");

    // Then only the other Mac's company is listed, with its Mac's name since the viewed one is also "personal"
    await expect(
      page.getByRole("option", { name: /personal \(Mini\)/ }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("option", { name: /personal \(Air\)/ }),
    ).toHaveCount(0);

    // When the owner types "wo" and presses Enter
    await page.getByRole("combobox", { name: "Find an employee" }).fill("wo");
    await page.keyboard.press("Enter");

    // Then work is on screen, and its list shows work's desk
    await expect(listTitle(page)).toContainText("work");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await expect(page.getByTestId("list-row")).toContainText("Work desk");

    // When the owner types "personal air"
    await search(page, "personal air");

    // Then personal (Air) is the only company listed, on top and highlighted, and Mini's is not
    await expect(options.first()).toContainText("personal (Air)");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByRole("option", { name: /personal \(Mini\)/ }),
    ).toHaveCount(0);

    // And with only "personal", both are listed under the same names
    await page
      .getByRole("combobox", { name: "Find an employee" })
      .fill("personal");
    await expect(
      page.getByRole("option", { name: /personal \(Air\)/ }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("option", { name: /personal \(Mini\)/ }),
    ).toHaveCount(1);

    // When the owner types only a bracket while "personal (Air)" and "personal (Mini)" are on offer
    await page.getByRole("combobox", { name: "Find an employee" }).fill("(");

    // Then no company is listed for it
    await expect(options).toHaveCount(0);

    // When the owner types "personal air" and presses Enter
    await page
      .getByRole("combobox", { name: "Find an employee" })
      .fill("personal air");
    await page.keyboard.press("Enter");

    // Then personal (Air) is on screen
    await expect(listTitle(page)).toContainText("personal");
    await expect(page.getByTestId("list-row")).toContainText(
      "Air personal desk",
    );

    // When the owner types "work" again
    await search(page, "work");

    // Then work reads "work" still: the Mac's name appears only for a name that two Macs share
    await expect(page.getByRole("option", { name: /^work/ })).toHaveCount(1);
    await expect(page.getByRole("option", { name: "work (Air)" })).toHaveCount(
      0,
    );
  });

  test("the Other company of each Mac is told apart by its Mac and switches to the right one", async ({
    context,
    page,
  }) => {
    // Given a switched-off folder on each Mac, so each has an Other company with a desk
    await seedTwoMacs(
      [
        { machineId: "air", path: "/Users/q/personal" },
        { machineId: "air", path: "/Users/q/off", companyMode: false },
        { machineId: "mini", path: "/Users/q/off", companyMode: false },
      ],
      [
        {
          machineId: "air",
          machineName: "Air",
          sessionId: "p1",
          cwd: "/Users/q/personal/app",
          startCwd: "/Users/q/personal/app",
          deskName: "Personal desk",
        },
        {
          machineId: "air",
          machineName: "Air",
          sessionId: "o1",
          cwd: "/Users/q/off",
          startCwd: "/Users/q/off",
          deskName: "Air spare desk",
        },
        {
          machineId: "mini",
          machineName: "Mini",
          sessionId: "o2",
          cwd: "/Users/q/off",
          startCwd: "/Users/q/off",
          deskName: "Mini spare desk",
        },
      ],
    );
    await signInAsOwner(context);
    await page.goto("/");
    await page
      .getByTestId("company-tab")
      .filter({ hasText: "personal" })
      .click();
    await expect(page.getByTestId("list-row")).toContainText("Personal desk");

    // When the owner types "other"
    await search(page, "other");

    // Then both are listed with their Macs, Air's first as in the tabs
    const options = page.getByRole("option");
    await expect(options).toHaveCount(2);
    await expect(options.first()).toContainText("Other (Air)");
    await expect(options.last()).toContainText("Other (Mini)");

    // When the owner clicks the second
    await options.last().click();

    // Then Mini's Other is on screen
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await expect(page.getByTestId("list-row")).toContainText("Mini spare desk");
  });

  test("picking a company while the All companies panel is open closes the panel", async ({
    context,
    page,
  }) => {
    // Given the All companies panel open over personal
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await search(page, "all comp");
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: "All companies" });
    await expect(panel).toBeVisible();

    // When the owner picks work from the palette
    await search(page, "work");
    await page.keyboard.press("Enter");

    // Then the panel closes and work is on screen
    await expect(panel).toHaveCount(0);
    await expect(listTitle(page)).toContainText("work");
  });
});

const API = { name: "api", key: "aaaaaaaaaaaa" };
const WEB = { name: "web", key: "bbbbbbbbbbbb" };

test.describe("tag commands in Cmd+K", () => {
  test("typing a tag's name picks it, the picked tag is not offered, and No tag and Tag filter off appear only when they change what is shown", async ({
    context,
    page,
  }) => {
    // Given personal with an api desk, a web desk and an untagged desk
    await seed([
      { sessionId: "a", deskName: "Api desk", tags: [API] },
      { sessionId: "w", deskName: "Web desk", tags: [WEB] },
      { sessionId: "u", deskName: "Untagged desk" },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row")).toHaveCount(3);
    const chip = (name: string) =>
      page
        .getByTestId("tag-chip-bar")
        .getByRole("button", { name: new RegExp(`^${name}`) });
    const options = page.getByRole("option");

    // When the owner types "tag" before any pick
    await search(page, "tag");

    // Then No tag is offered but Tag filter off is not, since everyone is shown
    await expect(page.getByRole("option", { name: /^No tag/ })).toHaveCount(1);
    await expect(
      page.getByRole("option", { name: /Tag filter off/ }),
    ).toHaveCount(0);

    // When the owner types "api" and presses Enter
    await page.getByRole("combobox", { name: "Find an employee" }).fill("api");
    await expect(options.first()).toHaveText("apitag");
    await page.keyboard.press("Enter");

    // Then the api chip is pressed and only the api desk is listed
    await expect(chip("api")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await expect(page.getByTestId("list-row")).toContainText("Api desk");

    // When the owner types "api" again
    await search(page, "api");

    // Then the picked tag is not offered as a command; the api desk is the only row
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText("Api desk");

    // When the owner types "tag filter" and presses Enter
    await page
      .getByRole("combobox", { name: "Find an employee" })
      .fill("tag filter");
    await page.keyboard.press("Enter");

    // Then everyone is back
    await expect(chip("All")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("list-row")).toHaveCount(3);

    // When the owner picks No tag
    await search(page, "no tag");
    await page.keyboard.press("Enter");

    // Then only the untagged desk is listed
    await expect(chip("No tag")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await expect(page.getByTestId("list-row")).toContainText("Untagged desk");

    // And No tag is not offered while it is the pick, but Tag filter off is
    await search(page, "no tag");
    await expect(options).toHaveCount(0);
    await page.getByRole("combobox", { name: "Find an employee" }).fill("tag");
    await expect(
      page.getByRole("option", { name: /Tag filter off/ }),
    ).toHaveCount(1);
    await expect(page.getByRole("option", { name: /^No tag/ })).toHaveCount(0);
  });

  test("a company, a tag and a desk called hire list the Hire action, the company, the tag, then the desk; a tag typed in full comes before a company it only starts", async ({
    context,
    page,
  }) => {
    // Given personal with a desk and a tag called hire and a tag called api, and the companies hire and api-tools
    await seedTwoMacs(
      [
        { machineId: "air", path: "/Users/q/personal" },
        { machineId: "air", path: "/Users/q/hire" },
        { machineId: "air", path: "/Users/q/api-tools" },
      ],
      [
        {
          machineId: "air",
          machineName: "Air",
          sessionId: "d1",
          cwd: "/Users/q/personal/app",
          startCwd: "/Users/q/personal/app",
          deskName: "Hire the intern",
          tags: [{ name: "hire", key: "cccccccccccc" }, API],
        },
        {
          machineId: "air",
          machineName: "Air",
          sessionId: "h1",
          cwd: "/Users/q/hire",
          startCwd: "/Users/q/hire",
          deskName: "Other hire desk",
        },
        {
          machineId: "air",
          machineName: "Air",
          sessionId: "t1",
          cwd: "/Users/q/api-tools",
          startCwd: "/Users/q/api-tools",
          deskName: "Tools desk",
        },
      ],
    );
    await signInAsOwner(context);
    await page.goto("/");
    await page
      .getByTestId("company-tab")
      .filter({ hasText: "personal" })
      .click();
    await expect(page.getByTestId("list-row")).toContainText("Hire the intern");
    const options = page.getByRole("option");

    // When the owner types "hire"
    await search(page, "hire");

    // Then the action comes first, then the company, then the tag, then the desks that match
    await expect(options.nth(0)).toHaveText("Hire");
    await expect(options.nth(1)).toHaveText("hirecompany");
    await expect(options.nth(2)).toHaveText("hiretag");
    await expect(options).toHaveCount(5);
    await expect(options.nth(3)).toContainText(/hire/i);
    await expect(options.nth(4)).toContainText(/hire/i);
    await expect(options.filter({ hasText: "Hire the intern" })).toHaveCount(1);

    // When the owner types "api"
    await search(page, "api");

    // Then the tag api, typed in full, is above the company api-tools, which it only starts
    await expect(options.nth(0)).toHaveText("apitag");
    await expect(options.nth(1)).toHaveText("api-toolscompany");
  });
});

/** One desk in a folder on a Mac. */
const desk = (
  machineId: string,
  folder: string,
  sessionId: string,
  deskName: string,
  extra: Partial<SeedSession> = {},
): SeedSession => ({
  machineId,
  machineName: machineId === "air" ? "Air" : "Mini",
  sessionId,
  cwd: `/Users/q/${folder}/app`,
  startCwd: `/Users/q/${folder}/app`,
  deskName,
  ...extra,
});

test.describe("another company's tags in Cmd+K", () => {
  test("typing a tag only another company has opens that company with the tag picked, and No tag is offered only for companies that have tags", async ({
    context,
    page,
  }) => {
    // Given personal (viewed) with a web desk and an untagged desk, ubet with an api desk and an untagged desk, and plain with only untagged desks
    await seedTwoMacs(
      [
        { machineId: "air", path: "/Users/q/personal" },
        { machineId: "air", path: "/Users/q/ubet" },
        { machineId: "air", path: "/Users/q/plain" },
      ],
      [
        desk("air", "personal", "p1", "Personal web desk", { tags: [WEB] }),
        desk("air", "personal", "p2", "Personal untagged desk"),
        desk("air", "ubet", "u1", "Ubet api desk", { tags: [API] }),
        desk("air", "ubet", "u2", "Ubet untagged desk"),
        desk("air", "plain", "n1", "Plain desk"),
      ],
    );
    await signInAsOwner(context);
    await page.goto("/");
    await page
      .getByTestId("company-tab")
      .filter({ hasText: "personal" })
      .click();
    await expect(page.getByTestId("list-row")).toHaveCount(2);
    const chip = (name: string) =>
      page
        .getByTestId("tag-chip-bar")
        .getByRole("button", { name: new RegExp(`^${name}`) });
    const options = page.getByRole("option");

    // When the owner types "no tag"
    await search(page, "no tag");

    // Then the viewed company's No tag and ubet's are offered, but not the one of plain, which has no tags
    await expect(options.filter({ hasText: /^No tagtag$/ })).toHaveCount(1);
    await expect(options.filter({ hasText: /^No tag \(ubet\)/ })).toHaveCount(
      1,
    );
    await expect(options.filter({ hasText: /\(plain\)/ })).toHaveCount(0);

    // When the owner types "api" and presses Enter
    await page.getByRole("combobox", { name: "Find an employee" }).fill("api");
    await expect(options.first()).toHaveText("api (ubet)tag");
    await page.keyboard.press("Enter");

    // Then ubet is on screen with the api chip pressed and only its api desk listed
    await expect(listTitle(page)).toContainText("ubet");
    await expect(chip("api")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await expect(page.getByTestId("list-row")).toContainText("Ubet api desk");

    // When the owner goes back to personal
    await page
      .getByTestId("company-tab")
      .filter({ hasText: "personal" })
      .click();

    // Then personal shows everyone, with no filter left over
    await expect(listTitle(page)).toContainText("personal");
    await expect(chip("All")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("list-row")).toHaveCount(2);

    // When the owner picks "No tag (ubet)" while the All companies panel is open
    await search(page, "all comp");
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: "All companies" });
    await expect(panel).toBeVisible();
    await search(page, "no tag ubet");
    await page.keyboard.press("Enter");

    // Then the panel closes and ubet shows only its untagged desk, with the No tag chip pressed
    await expect(panel).toHaveCount(0);
    await expect(listTitle(page)).toContainText("ubet");
    await expect(chip("No tag")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await expect(page.getByTestId("list-row")).toContainText(
      "Ubet untagged desk",
    );
  });

  test("two Macs with a company of the same name get the Mac's name in the tag command, and Enter opens the right one", async ({
    context,
    page,
  }) => {
    // Given personal on Air (viewed) and ubet on Air and on Mini, each with an api desk
    await seedTwoMacs(
      [
        { machineId: "air", path: "/Users/q/personal" },
        { machineId: "air", path: "/Users/q/ubet" },
        { machineId: "mini", path: "/Users/q/ubet" },
      ],
      [
        desk("air", "personal", "p1", "Personal desk"),
        desk("air", "ubet", "a1", "Air ubet desk", { tags: [API] }),
        desk("mini", "ubet", "m1", "Mini ubet desk", { tags: [API] }),
      ],
    );
    await signInAsOwner(context);
    await page.goto("/");
    await page
      .getByTestId("company-tab")
      .filter({ hasText: "personal" })
      .click();
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    const options = page.getByRole("option");

    // When the owner types "api"
    await search(page, "api");

    // Then both tag commands name their Mac, in tab order
    await expect(options.nth(0)).toHaveText("api (ubet, Air)tag");
    await expect(options.nth(1)).toHaveText("api (ubet, Mini)tag");

    // When the owner picks the second one
    await options.nth(1).click();

    // Then the Mini's ubet is on screen with only its api desk
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await expect(page.getByTestId("list-row")).toContainText("Mini ubet desk");
  });
  test("the viewed company's tag comes before the same tag of another company, a tag typed in full comes before a viewed tag the text only starts, and Enter picks the viewed one without switching company", async ({
    context,
    page,
  }) => {
    // Given personal (viewed) with the tags api and apiary, and ubet with the tag api
    const APIARY = { name: "apiary", key: "dddddddddddd" };
    await seedTwoMacs(
      [
        { machineId: "air", path: "/Users/q/personal" },
        { machineId: "air", path: "/Users/q/ubet" },
      ],
      [
        desk("air", "personal", "p1", "Personal api desk", { tags: [API] }),
        desk("air", "personal", "p2", "Personal apiary desk", {
          tags: [APIARY],
        }),
        desk("air", "ubet", "u1", "Ubet api desk", { tags: [API] }),
      ],
    );
    await signInAsOwner(context);
    await page.goto("/");
    await page
      .getByTestId("company-tab")
      .filter({ hasText: "personal" })
      .click();
    await expect(page.getByTestId("list-row")).toHaveCount(2);
    const options = page.getByRole("option");

    // When the owner types "no tag"
    await search(page, "no tag");

    // Then nothing is listed, since every desk of both companies has a tag
    await expect(options).toHaveCount(0);

    // When the owner types "api"
    await page.getByRole("combobox", { name: "Find an employee" }).fill("api");

    // Then the viewed tag api is first, ubet's api second, and the viewed apiary, which "api" only starts, third
    await expect(options.nth(0)).toHaveText("apitag");
    await expect(options.nth(1)).toHaveText("api (ubet)tag");
    await expect(options.nth(2)).toHaveText("apiarytag");

    // When the owner presses Enter
    await page.keyboard.press("Enter");

    // Then personal stays on screen with its api desk only
    await expect(listTitle(page)).toContainText("personal");
    await expect(page.getByTestId("list-row")).toHaveCount(1);
    await expect(page.getByTestId("list-row")).toContainText(
      "Personal api desk",
    );
  });
});
