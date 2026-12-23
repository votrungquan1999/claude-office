import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { OFFICE_VIEW_STORAGE } from "./constants";
import {
  clearCommands,
  readCommands,
  type SeedSession,
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  waitForTwoRefreshes,
  withE2eDb,
} from "./helpers";

// No stored view, so the desktop opens on the board
test.use({
  viewport: { width: 1280, height: 800 },
  hasTouch: false,
  storageState: { cookies: [], origins: [] },
});

/** A sleeper: a conversation that closed after a prompt and waits to be woken. */
const sleeper = (sessionId: string, deskName: string): SeedSession => ({
  sessionId,
  deskName,
  state: "waitingForYou",
  notRunning: true,
  hadPrompt: true,
});

/** Two sleepers and a worker in personal, and one sleeper in work, all on one online Mac. */
test.beforeEach(async () => {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: "/Users/q/personal" },
      { machineId: "air", path: "/Users/q/work" },
    ]);
    await db.collection("machines").deleteMany({});
  });
  await seed(baseRows());
  await seedOnlineMachine("air", "Air");
  await clearCommands();
});

test.afterEach(async () => {
  await clearCommands();
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), []);
    await db.collection("machines").deleteMany({});
    await db.collection("sessions").deleteMany({});
  });
});

/** Two sleepers and a worker in personal, and one sleeper in work. */
const baseRows = (): SeedSession[] => [
  sleeper("a1", "Sleeper one"),
  sleeper("a2", "Sleeper two"),
  { sessionId: "w1", deskName: "Busy worker", state: "working" },
  { ...sleeper("k1", "Work sleeper"), cwd: "/Users/q/work/app" },
];

/** Replaces every employee with the given ones, in personal unless a row says otherwise. */
async function seed(rows: SeedSession[]) {
  await withE2eDb((db) =>
    seedSessions(
      db.collection("sessions"),
      rows.map((row) => ({
        machineId: "air",
        machineName: "Air",
        cwd: "/Users/q/personal/app",
        startCwd: row.cwd ?? "/Users/q/personal/app",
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

/** Counts the wake-all requests the page sends, keeping their bodies. */
function watchWakeAll(page: Page) {
  const bodies: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/office/wake-all"))
      bodies.push(request.postData() ?? "");
  });
  return bodies;
}

/** Opens the board, then the pop-up through the command, and waits until it shows. */
async function openPopup(context: BrowserContext, page: Page) {
  await signInAsOwner(context);
  await page.goto("/");
  await expect(page.getByTestId("list-row").first()).toBeVisible();
  await search(page, "wake all");
  await page.keyboard.press("Enter");
  const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });
  await expect(popup).toBeVisible();
  return popup;
}

/** The session ids of every wake order the Mac has been given, sorted. */
async function wokenIds() {
  return (await readCommands())
    .map((order) => order.sessionId as string)
    .sort();
}

test.describe("Wake all from Cmd+K", () => {
  test("Enter on the command asks in a pop-up with Wake focused; Escape wakes nobody; Wake sends one request for the viewed company's sleepers", async ({
    context,
    page,
  }) => {
    // Given the board of personal, with two sleepers and one more in work
    const requests = watchWakeAll(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    const palette = page.getByRole("dialog", { name: "Find an employee" });
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });

    // When the owner types "wake"
    await search(page, "wake");

    // Then Wake all is the highlighted row, counting only personal's two sleepers
    const row = page.getByRole("option", { name: /Wake all/ });
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(row).toContainText("(2)");

    // When the owner presses Enter
    await page.keyboard.press("Enter");

    // Then the palette gives way to a pop-up that says what will happen, with Wake focused
    await expect(palette).toHaveCount(0);
    await expect(popup).toBeVisible();
    await expect(popup).toContainText("Wake 2 desks?");
    await expect(popup).toContainText(
      "This opens 2 Terminal windows on Air for personal. It cannot be undone.",
    );
    await expect(popup.getByRole("button", { name: "Wake" })).toBeFocused();

    // When the owner presses Escape
    await page.keyboard.press("Escape");

    // Then nobody is woken
    await expect(popup).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(requests).toHaveLength(0);
    expect(await readCommands()).toHaveLength(0);

    // When the owner clicks the command and, once the pop-up lets presses through, presses Wake with the mouse
    await search(page, "wake all");
    await page.getByRole("option", { name: /Wake all/ }).click();
    await expect(popup).toBeVisible();
    await page.waitForTimeout(700);
    await popup.getByRole("button", { name: "Wake" }).click();

    // Then one request wakes the two sleepers of personal, none of work's, and the pop-up closes
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1", "a2"]);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]).items).toHaveLength(2);
  });

  test("a click on the command then Enter on Wake wakes once, and Wake all is gone once their wakes are on their way", async ({
    context,
    page,
  }) => {
    // Given the board
    const requests = watchWakeAll(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });

    // When the owner clicks the command, waits out the pop-up's first moments and presses Enter on Wake
    await search(page, "wake");
    await page.getByRole("option", { name: /Wake all/ }).click();
    await expect(popup).toBeVisible();
    await page.waitForTimeout(700);
    await page.keyboard.press("Enter");

    // Then one request wakes the two sleepers and the pop-up closes
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1", "a2"]);
    expect(requests).toHaveLength(1);

    // When the owner searches "wake" again while those wakes are on their way
    await search(page, "wake");

    // Then Wake all is not offered, so a second press cannot resend them
    await expect(page.getByRole("option", { name: /Wake all/ })).toHaveCount(0);
  });

  test("Cancel and the dark area wake nobody, and Cmd+K does nothing over the pop-up", async ({
    context,
    page,
  }) => {
    // Given the pop-up open
    const requests = watchWakeAll(page);
    const popup = await openPopup(context, page);
    await page.waitForTimeout(700);

    // When the owner presses Cmd+K
    await page.keyboard.press("Meta+k");

    // Then the palette does not open over it
    await expect(
      page.getByRole("dialog", { name: "Find an employee" }),
    ).toHaveCount(0);
    await expect(popup).toBeVisible();

    // When the owner presses Cancel
    await popup.getByRole("button", { name: "Cancel" }).click();

    // Then the pop-up closes
    await expect(popup).toHaveCount(0);

    // When the owner opens it again from the focused Search button and presses the dark area
    const searchButton = page
      .getByRole("button", { name: /⌘K Search/ })
      .first();
    await searchButton.focus();
    await search(page, "wake all");
    await page.keyboard.press("Enter");
    await expect(popup).toBeVisible();
    await page.waitForTimeout(700);
    await page.mouse.click(5, 795);

    // Then it closes again, the focus is back on the Search button and nobody was woken
    await expect(popup).toHaveCount(0);
    await expect(searchButton).toBeFocused();
    await page.waitForTimeout(300);
    expect(requests).toHaveLength(0);
    expect(await readCommands()).toHaveLength(0);
  });

  test("the command is not offered for a Mac that cannot take orders", async ({
    context,
    page,
  }) => {
    // Given the command offered
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    await search(page, "wake");
    await expect(page.getByRole("option", { name: /Wake all/ })).toHaveCount(1);
    await page.keyboard.press("Escape");

    // When the Mac's agent turns out older than the one that can wake
    await withE2eDb((db) =>
      db
        .collection("machines")
        .updateOne({ machineId: "air" }, { $set: { agentVersion: "0.2.0" } }),
    );
    await waitForTwoRefreshes(page);

    // Then the command is gone
    await search(page, "wake");
    await expect(page.getByRole("option", { name: /Wake all/ })).toHaveCount(0);
  });

  test("a desk that falls asleep after the pop-up opened is not woken", async ({
    context,
    page,
  }) => {
    // Given the pop-up counting two desks
    const requests = watchWakeAll(page);
    const popup = await openPopup(context, page);
    await expect(popup).toContainText("Wake 2 desks?");

    // When a third desk falls asleep
    await seed([...baseRows(), sleeper("a3", "Sleeper three")]);
    await expect(
      page.getByTestId("board-strip-asleep").getByTestId("board-strip-count"),
    ).toHaveText("3");

    // Then the pop-up still says two, and Wake sends the two it counted
    await expect(popup).toContainText("Wake 2 desks?");
    await page.waitForTimeout(700);
    await popup.getByRole("button", { name: "Wake" }).click();
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1", "a2"]);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]).items).toHaveLength(2);
  });

  test("a desk that woke elsewhere lowers the number and gets no request, and when none is left the pop-up closes", async ({
    context,
    page,
  }) => {
    // Given the pop-up counting two desks
    const requests = watchWakeAll(page);
    const popup = await openPopup(context, page);
    await expect(popup).toContainText("Wake 2 desks?");

    // When one of them runs again
    await seed(
      baseRows().map((row) =>
        row.sessionId === "a2"
          ? { ...row, state: "working", notRunning: undefined }
          : row,
      ),
    );
    await waitForTwoRefreshes(page);

    // Then the pop-up counts one, in the singular, and Wake sends only the other
    await expect(popup).toContainText("Wake 1 desk?");
    await expect(popup).toContainText("opens 1 Terminal window on");
    await page.waitForTimeout(700);
    await popup.getByRole("button", { name: "Wake" }).click();
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1"]);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]).items).toHaveLength(1);
  });

  test("a pop-up whose desks all woke elsewhere closes itself before anything is pressed", async ({
    context,
    page,
  }) => {
    // Given the pop-up open
    const requests = watchWakeAll(page);
    const popup = await openPopup(context, page);

    // When both desks run again
    await seed(
      baseRows().map((row) =>
        row.sessionId === "a1" || row.sessionId === "a2"
          ? { ...row, state: "working", notRunning: undefined }
          : row,
      ),
    );
    await waitForTwoRefreshes(page);

    // Then the pop-up closes and nothing was sent
    await expect(popup).toHaveCount(0);
    expect(requests).toHaveLength(0);
  });

  test("a second Enter right after the one that opened the pop-up wakes nobody, and one half a second later wakes", async ({
    context,
    page,
  }) => {
    // Given the palette on "wake all"
    const requests = watchWakeAll(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    await search(page, "wake all");
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });

    // When the owner presses Enter twice in quick succession, each press released before the next
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");

    // Then the second press woke nobody and the pop-up still asks
    await page.waitForTimeout(200);
    expect(requests).toHaveLength(0);
    await expect(popup).toBeVisible();

    // When the owner presses Enter once the first moments have passed
    await page.waitForTimeout(600);
    await page.keyboard.press("Enter");

    // Then it wakes, once
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1", "a2"]);
    expect(requests).toHaveLength(1);
  });

  test("a quick click on Wake, Cancel or the dark area, away from the click on the row, does nothing, and Wake works later", async ({
    context,
    page,
  }) => {
    // Given the palette on "wake all"
    const requests = watchWakeAll(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    await search(page, "wake all");
    const row = await page
      .getByRole("option", { name: /Wake all/ })
      .boundingBox();
    if (!row) throw new Error("the Wake all row has no box");
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });

    // When the owner clicks the row, and at once clicks the dark area, Cancel and Wake, each further than 10 px from the first click
    const rowPoint = { x: row.x + row.width / 2, y: row.y + row.height / 2 };
    const clickedAt = Date.now();
    await page.mouse.click(rowPoint.x, rowPoint.y);
    await expect(popup).toBeVisible();
    const cancel = await popup
      .getByRole("button", { name: "Cancel" })
      .boundingBox();
    const wake = await popup
      .getByRole("button", { name: "Wake" })
      .boundingBox();
    if (!cancel || !wake) throw new Error("the pop-up's buttons have no box");
    const middle = (box: {
      x: number;
      y: number;
      width: number;
      height: number;
    }) => ({
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
    });
    for (const point of [{ x: 5, y: 795 }, middle(cancel), middle(wake)]) {
      expect(
        Math.hypot(point.x - rowPoint.x, point.y - rowPoint.y),
      ).toBeGreaterThan(30);
      await page.mouse.click(point.x, point.y);
    }
    // The clicks must all land inside the first half second, or this proves nothing
    expect(Date.now() - clickedAt).toBeLessThan(450);

    // Then nothing was woken and the pop-up is still open
    await expect(popup).toBeVisible();
    expect(requests).toHaveLength(0);

    // When the owner presses Wake after the first moments
    await page.waitForTimeout(600);
    await page.mouse.click(middle(wake).x, middle(wake).y);

    // Then it wakes
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1", "a2"]);
  });

  test("a double-click on the row leaves the pop-up open with Wake focused, so a later Enter wakes", async ({
    context,
    page,
  }) => {
    // Given the palette on "wake all"
    const requests = watchWakeAll(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    await search(page, "wake all");
    const row = await page
      .getByRole("option", { name: /Wake all/ })
      .boundingBox();
    if (!row) throw new Error("the Wake all row has no box");
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });

    // When the owner double-clicks the row
    await page.mouse.dblclick(row.x + row.width / 2, row.y + row.height / 2);

    // Then the pop-up is open and nobody was woken
    await expect(popup).toBeVisible();
    await page.waitForTimeout(700);
    await expect(popup).toBeVisible();
    expect(requests).toHaveLength(0);

    // When the owner presses Enter
    await expect(popup.getByRole("button", { name: "Wake" })).toBeFocused();
    await page.keyboard.press("Enter");

    // Then it wakes
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1", "a2"]);
  });

  test("two presses on Wake send one request", async ({ context, page }) => {
    // Given the pop-up open and past its first moments
    const requests = watchWakeAll(page);
    const popup = await openPopup(context, page);
    await page.waitForTimeout(700);

    // When the owner double-clicks Wake
    await popup.getByRole("button", { name: "Wake" }).dblclick();

    // Then one request goes out
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1", "a2"]);
    await page.waitForTimeout(300);
    expect(requests).toHaveLength(1);
  });

  test("an Enter held from the row wakes nobody, even past the pop-up's first moments", async ({
    context,
    page,
  }) => {
    // Given the palette on "wake all"
    const requests = watchWakeAll(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    await search(page, "wake all");
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });

    // When the owner keeps Enter down, so its repeats arrive after the pop-up's first half second
    await page.keyboard.down("Enter");
    await expect(popup).toBeVisible();
    await page.waitForTimeout(700);
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then nobody was woken
    expect(requests).toHaveLength(0);
    await expect(popup).toBeVisible();

    // When the owner presses Enter afresh
    await page.keyboard.press("Enter");

    // Then it wakes
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1", "a2"]);
  });

  test("a second Enter pressed too early and then held wakes nobody", async ({
    context,
    page,
  }) => {
    // Given the pop-up just opened with Enter
    const requests = watchWakeAll(page);
    const popup = await openPopup(context, page);

    // When the owner presses Enter again at once and keeps it down past the pop-up's first half second
    await page.keyboard.down("Enter");
    await page.waitForTimeout(700);
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then nobody was woken and the pop-up still asks
    expect(requests).toHaveLength(0);
    await expect(popup).toBeVisible();
  });

  test("an Enter held on Wake does not press the button that regains the focus", async ({
    context,
    page,
  }) => {
    // Given the pop-up opened from the focused Search button, past its first moments
    const requests = watchWakeAll(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    const searchButton = page
      .getByRole("button", { name: /⌘K Search/ })
      .first();
    await searchButton.focus();
    await search(page, "wake all");
    await page.keyboard.press("Enter");
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });
    await expect(popup).toBeVisible();
    await page.waitForTimeout(700);

    // When the owner presses Enter on Wake and keeps it down after the pop-up closed
    await page.keyboard.down("Enter");
    await expect(popup).toHaveCount(0);
    await expect(searchButton).toBeFocused();
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then the wake went out once and the Search button was not pressed
    expect(requests).toHaveLength(1);
    await expect(
      page.getByRole("dialog", { name: "Find an employee" }),
    ).toHaveCount(0);
  });

  test("an Enter held on the dark area, focused by a click too early to close, does not press the button that regains the focus", async ({
    context,
    page,
  }) => {
    // Given the pop-up opened from the focused Search button
    const requests = watchWakeAll(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    const searchButton = page
      .getByRole("button", { name: /⌘K Search/ })
      .first();
    await searchButton.focus();
    await search(page, "wake all");
    await page.keyboard.press("Enter");
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });
    await expect(popup).toBeVisible();

    // When the owner clicks the dark area at once, which only moves the focus there
    await page.mouse.click(5, 795);
    await expect(
      page.getByRole("button", { name: "Close wake pop-up" }),
    ).toBeFocused();
    await page.waitForTimeout(700);
    await expect(popup).toBeVisible();

    // And presses Enter and keeps it down after the pop-up closed
    await page.keyboard.down("Enter");
    await expect(popup).toHaveCount(0);
    await expect(searchButton).toBeFocused();
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then the Search button was not pressed and nobody was woken
    await expect(
      page.getByRole("dialog", { name: "Find an employee" }),
    ).toHaveCount(0);
    expect(requests).toHaveLength(0);
  });

  test("an Enter held after a click on the palette's footer wakes nobody when a click opens the pop-up, and a fresh Enter wakes", async ({
    context,
    page,
  }) => {
    // Given the palette on "wake all", with nothing focused after a click on its footer
    const requests = watchWakeAll(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    await search(page, "wake all");
    await page.getByText("Search never changes your order").click();
    await expect(
      page.getByRole("combobox", { name: "Find an employee" }),
    ).not.toBeFocused();
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });

    // When the owner holds Enter, clicks the row and keeps the key down past the pop-up's first half second
    await page.keyboard.down("Enter");
    await page.getByRole("option", { name: /^Wake all \(/ }).click();
    await expect(popup.getByRole("button", { name: "Wake" })).toBeFocused();
    await page.waitForTimeout(700);
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then nobody was woken and the pop-up still asks
    expect(requests).toHaveLength(0);
    await expect(popup).toBeVisible();

    // When the owner presses Enter afresh
    await page.keyboard.press("Enter");

    // Then it wakes
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1", "a2"]);
    expect(requests).toHaveLength(1);
  });

  test("an Enter held after a click on the pop-up's text does not press the button that regains the focus", async ({
    context,
    page,
  }) => {
    // Given the pop-up opened from the focused Search button, with nothing focused after a click on its text
    const requests = watchWakeAll(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(page.getByTestId("list-row").first()).toBeVisible();
    const searchButton = page
      .getByRole("button", { name: /⌘K Search/ })
      .first();
    await searchButton.focus();
    await search(page, "wake all");
    await page.keyboard.press("Enter");
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });
    await expect(popup).toBeVisible();
    await page.waitForTimeout(700);
    await popup.getByText("It cannot be undone.").click();
    await expect(popup.getByRole("button", { name: "Wake" })).not.toBeFocused();

    // When the owner holds Enter and closes the pop-up with Escape
    await page.keyboard.down("Enter");
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await expect(searchButton).toBeFocused();
    await page.keyboard.down("Enter");
    await page.waitForTimeout(300);
    await page.keyboard.up("Enter");

    // Then the Search button was not pressed and nobody was woken
    await expect(
      page.getByRole("dialog", { name: "Find an employee" }),
    ).toHaveCount(0);
    expect(requests).toHaveLength(0);
  });

  test("Wake is disabled and the number frozen until the answer, and a refused request closes the pop-up too", async ({
    context,
    page,
  }) => {
    // Given a server that holds its answer to the wake, then fails it
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route("**/api/office/wake-all", async (route) => {
      await held;
      await route.fulfill({ status: 500, json: {} });
    });
    const requests = watchWakeAll(page);
    const popup = await openPopup(context, page);
    const wake = popup.getByRole("button", { name: "Wake" });
    await page.waitForTimeout(700);
    await expect(wake).toHaveAttribute("aria-disabled", "false");

    // When the owner presses Wake, and presses it again while the answer is on its way
    await wake.click();
    await expect(wake).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    await waitForTwoRefreshes(page);

    // Then the pop-up still shows the number it sent, and only one request went out
    await expect(popup).toContainText("Wake 2 desks?");
    expect(requests).toHaveLength(1);

    // When the failure arrives
    answer();

    // Then the pop-up closes, and Wake all is offered again for both desks
    await expect(popup).toHaveCount(0);
    await search(page, "wake");
    await expect(page.getByRole("option", { name: /Wake all/ })).toContainText(
      "(2)",
    );
  });

  test("under a tag pick the command counts, names and wakes only the desks shown", async ({
    context,
    page,
  }) => {
    // Given one sleeper tagged api and two without a tag
    await seed([
      {
        ...sleeper("a1", "Sleeper one"),
        tags: [{ name: "api", key: "aaaaaaaaaaaa" }],
      },
      sleeper("a2", "Sleeper two"),
      sleeper("a3", "Sleeper three"),
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const chips = page.getByTestId("tag-chip-bar");
    const row = page.getByRole("option", { name: /Wake all/ });
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });

    // When the owner picks No tag and runs the command
    await chips.getByRole("button", { name: /^No tag/ }).click();
    await search(page, "wake all");
    await expect(row).toContainText("(2)");
    await page.keyboard.press("Enter");

    // Then the pop-up says so
    await expect(popup).toContainText(
      "This opens 2 Terminal windows on Air for personal, with no tag. It cannot be undone.",
    );
    await page.keyboard.press("Escape");

    // When the owner picks api instead, runs the command and presses Wake
    await chips.getByRole("button", { name: /^api/ }).click();
    await search(page, "wake all");
    await expect(row).toContainText("(1)");
    await page.keyboard.press("Enter");
    await expect(popup).toContainText(
      "This opens 1 Terminal window on Air for personal, tagged api. It cannot be undone.",
    );
    await page.waitForTimeout(700);
    await page.keyboard.press("Enter");

    // Then only the api sleeper is woken
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["a1"]);
  });

  test.describe("in the pixel office", () => {
    test.use({ storageState: OFFICE_VIEW_STORAGE });

    test("the command is hidden with nobody to wake, and wakes through the pop-up with the list on the right folded", async ({
      context,
      page,
    }) => {
      // Given the pixel office where nobody sleeps
      const requests = watchWakeAll(page);
      await seed(baseRows().filter((row) => row.state === "working"));
      await signInAsOwner(context);
      await page.goto("/");
      await expect(page.getByTestId("list-panel")).toBeVisible();

      // Then the command is not offered
      await search(page, "wake");
      await expect(page.getByRole("option", { name: /Wake all/ })).toHaveCount(
        0,
      );
      await page.keyboard.press("Escape");

      // When two desks fall asleep and the owner folds the list on the right
      await seed(baseRows());
      await waitForTwoRefreshes(page);
      await page.getByRole("button", { name: "Fold the list" }).click();
      await expect(page.getByTestId("list-panel")).toHaveCount(0);

      // And wakes them from the palette
      await search(page, "wake all");
      await expect(
        page.getByRole("option", { name: /Wake all/ }),
      ).toContainText("(2)");
      await page.keyboard.press("Enter");
      const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });
      await expect(popup).toContainText("Wake 2 desks?");
      await page.waitForTimeout(700);
      await page.keyboard.press("Enter");

      // Then one request wakes the two
      await expect(popup).toHaveCount(0);
      await expect.poll(wokenIds).toEqual(["a1", "a2"]);
      expect(requests).toHaveLength(1);
    });
  });
});
