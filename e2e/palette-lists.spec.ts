import { expect, test } from "@playwright/test";
import { OFFICE_VIEW_STORAGE } from "./constants";
import {
  type SeedSession,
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

const ended = (minutesAgo: number) =>
  new Date(Date.now() - minutesAgo * 60_000);

/** One company on one online Mac with a Working desk and, when asked, an Idle, an Asleep and a Went home desk. */
async function seedDesks(withLists: boolean): Promise<void> {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: "/Users/q/personal" },
    ]);
    await db.collection("machines").deleteMany({});
    await seedSessions(
      db.collection("sessions"),
      (
        [
          { sessionId: "w1", state: "working", deskName: "Build the board" },
          ...(withLists
            ? [
                { sessionId: "i1", state: "idle", deskName: "Rest a while" },
                {
                  sessionId: "a1",
                  state: "waitingForYou",
                  notRunning: true,
                  hadPrompt: true,
                  deskName: "Sleeper one",
                },
                {
                  sessionId: "h1",
                  state: "wentHome",
                  hadPrompt: true,
                  deskName: "Light the lantern",
                  endedAt: ended(1),
                },
              ]
            : []),
        ] as SeedSession[]
      ).map((row) => ({
        machineId: "air",
        machineName: "Air",
        cwd: "/Users/q/personal",
        startCwd: "/Users/q/personal",
        ...row,
      })),
    );
  });
  await seedOnlineMachine("air", "Air");
}

test.afterEach(async () => {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), []);
    await db.collection("machines").deleteMany({});
    await db.collection("sessions").deleteMany({});
  });
});

test.describe("opening a board list from Cmd+K", () => {
  test("Idle list, Asleep list and Went home list open their popup and keep it open, by Enter and by a real click, closing a card and the All companies panel", async ({
    context,
    page,
  }) => {
    // Given the board with a desk in each list
    await seedDesks(true);
    await signInAsOwner(context);
    await page.goto("/");
    const popup = page.getByTestId("board-popup");
    await expect(page.getByTestId("board-strip-idle")).toBeVisible();
    const card = page.getByTestId("details-panel");

    // When a card is open and the owner runs Idle list with Enter
    await page
      .getByTestId("board-lane-working")
      .getByText("Build the board")
      .click();
    await expect(card).toBeVisible();
    await search(page, "idle list");
    await page.keyboard.press("Enter");

    // Then the Idle popup is open with the Idle desk, the card is closed, and the popup is still there 600 ms later
    await expect(popup).toContainText("Rest a while");
    await expect(card).toHaveCount(0);
    await page.waitForTimeout(600);
    await expect(popup).toContainText("Rest a while");

    // When the All companies panel is open and the owner runs Asleep list with a real mouse click on its row
    await search(page, "all comp");
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: "All companies" });
    await expect(panel).toBeVisible();
    await search(page, "asleep list");
    await page.getByRole("option", { name: /Asleep list/ }).click();

    // Then the Asleep popup is open, the panel is closed, and the popup is still there 600 ms later
    await expect(popup).toContainText("Sleeper one");
    await expect(panel).toHaveCount(0);
    await page.waitForTimeout(600);
    await expect(popup).toContainText("Sleeper one");

    // When the owner runs Went home list with Enter
    await search(page, "went home list");
    await page.keyboard.press("Enter");

    // Then the Went home popup replaces it and stays
    await expect(popup).toContainText("Light the lantern");
    await page.waitForTimeout(600);
    await expect(popup).toContainText("Light the lantern");

    // When the owner opens Cmd+K again, which closes the open popup, and runs Went home list again
    await search(page, "went home list");
    await expect(popup).toHaveCount(0);
    await page.keyboard.press("Enter");

    // Then the popup is open again
    await page.waitForTimeout(600);
    await expect(popup).toContainText("Light the lantern");

    // And nothing was stored as this device's view, since the board already showed
    expect(
      await page.evaluate(() => localStorage.getItem("claude-office.settings")),
    ).toBeNull();
  });

  test("an empty Idle list opens and says nobody is idle", async ({
    context,
    page,
  }) => {
    // Given the board with nobody idle
    await seedDesks(false);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("status-board")).toBeVisible();

    // When the owner types "idle"
    await search(page, "idle");

    // Then Idle list is the only command, and running it opens an empty popup that says so
    const options = page.getByRole("option");
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveText("Idle list");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("board-popup")).toContainText(
      "Nobody is idle",
    );
  });

  test("a held Enter does not close the list that opened while the Idle button has the focus", async ({
    context,
    page,
  }) => {
    // Given the board with the Idle strip focused
    await seedDesks(true);
    await signInAsOwner(context);
    await page.goto("/");
    await page.getByTestId("board-strip-idle").focus();

    // When the owner runs Idle list with Enter and keeps the key down
    await search(page, "idle list");
    await page.keyboard.down("Enter");
    const popup = page.getByTestId("board-popup");
    await expect(popup).toContainText("Rest a while");
    // One repeat only: a repeat that got through would press the Idle button and close the list, and a second would open it again
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then the popup is still open
    await expect(popup).toContainText("Rest a while");
  });
});

test.describe("opening a board list from Cmd+K in the pixel office", () => {
  test.use({ storageState: OFFICE_VIEW_STORAGE });

  test("Idle list switches to the board with the list open, by Enter and by a real click, and the board stays after a reload", async ({
    context,
    page,
  }) => {
    // Given the pixel office
    await seedDesks(true);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.locator("canvas").first()).toBeVisible();
    await expect(page.getByTestId("status-board")).toHaveCount(0);
    const popup = page.getByTestId("board-popup");

    // When the owner types "idle list"
    await search(page, "idle list");

    // Then the row says the board shows
    await expect(page.getByRole("option", { name: /Idle list/ })).toHaveText(
      "Idle liston the board",
    );

    // When the owner presses Enter
    await page.keyboard.press("Enter");

    // Then the board shows with the Idle list open, and it is still open 600 ms later
    await expect(page.getByTestId("status-board")).toBeVisible();
    await expect(popup).toContainText("Rest a while");
    await page.waitForTimeout(600);
    await expect(popup).toContainText("Rest a while");

    // When the owner reloads, goes back to the pixel office and runs Asleep list with a real mouse click
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(page.getByTestId("status-board")).toBeVisible();
    await search(page, "pixel office on");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("status-board")).toHaveCount(0);
    await search(page, "asleep list");
    await page.getByRole("option", { name: /Asleep list/ }).click();

    // Then the board shows with the Asleep list open, and it is still open 600 ms later
    await expect(page.getByTestId("status-board")).toBeVisible();
    await expect(popup).toContainText("Sleeper one");
    await page.waitForTimeout(600);
    await expect(popup).toContainText("Sleeper one");
  });
});

test.describe("opening a board list from Cmd+K on an iPad", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  test("tapping Search, typing and tapping the row opens the list and it stays", async ({
    context,
    page,
  }) => {
    // Given the board on an iPad
    await seedDesks(true);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("status-board")).toBeVisible();

    // When the owner taps Search, types "idle list" and taps the row
    await page
      .getByRole("button", { name: /⌘K Search/ })
      .first()
      .tap();
    await page
      .getByRole("combobox", { name: "Find an employee" })
      .fill("idle list");
    await page.getByRole("option", { name: /Idle list/ }).tap();

    // Then the Idle list is open and still open 600 ms later
    const popup = page.getByTestId("board-popup");
    await expect(popup).toContainText("Rest a while");
    await page.waitForTimeout(600);
    await expect(popup).toContainText("Rest a while");
  });
});
