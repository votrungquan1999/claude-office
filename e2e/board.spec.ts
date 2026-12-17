import { expect, test } from "@playwright/test";
import { E2E_BASE_URL, OFFICE_VIEW_STORAGE } from "./constants";
import {
  centerOf,
  clearCommands,
  readCommands,
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  touchDrag,
  waitForEmployees,
  waitForTwoRefreshes,
  withE2eDb,
  zoomOf,
} from "./helpers";

// No stored view, so the desktop opens on its default
test.use({
  viewport: { width: 1280, height: 800 },
  hasTouch: false,
  storageState: { cookies: [], origins: [] },
});

async function seedBoard(
  sessions: Parameters<typeof seedSessions>[1],
): Promise<void> {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: "/Users/q/personal" },
    ]);
    await db.collection("machines").deleteMany({});
    await seedSessions(
      db.collection("sessions"),
      sessions.map((row) => ({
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

async function clearBoard(): Promise<void> {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), []);
    await db.collection("sessions").deleteMany({});
    await db.collection("machines").deleteMany({});
  });
}

test.describe("the status board", () => {
  test("opens on Needs you and Working lanes, each row naming its room", async ({
    context,
    page,
  }) => {
    // Given a Working desk, a desk in Review and an Idle desk
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Build the board" },
      { sessionId: "r1", state: "review", deskName: "Check the report" },
      { sessionId: "i1", state: "idle", deskName: "Rest a while" },
    ]);
    await signInAsOwner(context);

    try {
      // When the desktop opens
      await page.goto("/");
      const needs = page.getByTestId("board-lane-needs-you");
      const working = page.getByTestId("board-lane-working");

      // Then Needs you lists the Review desk and Working the Working desk, each naming its room
      await expect(needs.getByTestId("list-row")).toHaveCount(1);
      await expect(needs.getByTestId("list-row-name")).toHaveText(
        "Check the report",
      );
      await expect(needs.getByTestId("list-row-status")).toContainText(
        "Review",
      );
      await expect(working.getByTestId("list-row")).toHaveCount(1);
      await expect(working.getByTestId("list-row-name")).toHaveText(
        "Build the board",
      );
      await expect(working.getByTestId("list-row-status")).toContainText(
        "Working",
      );
      await expect(needs.getByTestId("board-lane-count")).toHaveText("1");

      // And the Idle desk is in neither lane
      await expect(
        page.getByTestId("status-board").getByText("Rest a while"),
      ).toHaveCount(0);

      // And the pixel office is not drawn
      await expect(page.getByTestId("office-canvas")).toHaveCount(0);
    } finally {
      await clearBoard();
    }
  });

  test("shows an empty lane with its count and a short line", async ({
    context,
    page,
  }) => {
    // Given one Working desk and nobody who needs the owner
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Build the board" },
    ]);
    await signInAsOwner(context);

    try {
      // When the desktop opens
      await page.goto("/");

      // Then Needs you says nobody needs the owner, with a count of 0
      const needs = page.getByTestId("board-lane-needs-you");
      await expect(needs.getByTestId("board-lane-count")).toHaveText("0");
      await expect(needs).toContainText("Nobody needs you");
      await expect(page.getByTestId("board-lane-working")).not.toContainText(
        "Nobody is working",
      );
    } finally {
      await clearBoard();
    }
  });

  test("lists every desk that needs the owner, with no cap", async ({
    context,
    page,
  }) => {
    // Given six desks in Review, more than the list panel's section shows
    await seedBoard(
      [1, 2, 3, 4, 5, 6].map((n) => ({
        sessionId: `r${n}`,
        state: "review",
        deskName: `Review ${n}`,
      })),
    );
    await signInAsOwner(context);

    try {
      // When the desktop opens
      await page.goto("/");

      // Then the Needs you lane lists all six
      const needs = page.getByTestId("board-lane-needs-you");
      await expect(needs.getByTestId("list-row")).toHaveCount(6);
      await expect(needs.getByTestId("board-lane-count")).toHaveText("6");
    } finally {
      await clearBoard();
    }
  });

  test("shows no count and no empty line before the first answer", async ({
    context,
    page,
  }) => {
    // Given a first answer that has not come yet
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Build the board" },
    ]);
    await signInAsOwner(context);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/office/changes**", async (route) => {
      await gate;
      await route.continue();
    });

    try {
      // When the desktop opens
      await page.goto("/");

      // Then both lanes show their headings but no count and no empty line
      const needs = page.getByTestId("board-lane-needs-you");
      const working = page.getByTestId("board-lane-working");
      await expect(needs).toBeVisible();
      await expect(needs.getByTestId("board-lane-count")).toHaveCount(0);
      await expect(working.getByTestId("board-lane-count")).toHaveCount(0);
      await expect(needs).not.toContainText("Nobody needs you");

      // And the counts arrive with the answer
      release();
      await expect(working.getByTestId("board-lane-count")).toHaveText("1");
    } finally {
      release();
      await clearBoard();
    }
  });

  test("lists other companies' needing desks in a folded section under their company's name and opens one in its own company", async ({
    context,
    page,
  }) => {
    // Given a desk in Review in this company and one waiting in another
    await withE2eDb(async (db) => {
      await seedFolders(db.collection("folders"), [
        { machineId: "air", path: "/Users/q/personal" },
        { machineId: "air", path: "/Users/q/work" },
      ]);
      await db.collection("machines").deleteMany({});
      await seedSessions(db.collection("sessions"), [
        {
          sessionId: "mine",
          machineId: "air",
          machineName: "Air",
          cwd: "/Users/q/personal",
          startCwd: "/Users/q/personal",
          state: "review",
          deskName: "My review",
        },
        {
          sessionId: "theirs",
          machineId: "air",
          machineName: "Air",
          cwd: "/Users/q/work",
          startCwd: "/Users/q/work",
          state: "waitingForYou",
          deskName: "Their question",
        },
      ]);
    });
    await seedOnlineMachine("air", "Air");
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const needs = page.getByTestId("board-lane-needs-you");

      // Then the other company's section sits folded under that company's name, and the lane counts only this company
      await expect(needs.getByTestId("board-other-company")).toHaveText("work");
      await expect(needs.getByTestId("list-row")).toHaveCount(1);
      await expect(needs.getByTestId("board-lane-count")).toHaveText("1");

      // When the owner opens that section and presses the desk
      await needs.getByRole("button", { name: /^work / }).click();
      await expect(needs.getByTestId("list-row")).toHaveCount(2);
      await needs.getByText("Their question").click();

      // Then its card opens in its own company
      await expect(page.getByTestId("details-panel")).toContainText(
        "Their question",
      );
      await expect(page.locator('[data-company-name="work"]')).toHaveAttribute(
        "aria-current",
        "page",
      );
    } finally {
      await clearBoard();
    }
  });
});

test.describe("the status board at 744px", () => {
  test.use({ viewport: { width: 744, height: 800 } });

  test("a row with a 60-character name and three long tags stays inside its lane", async ({
    context,
    page,
  }) => {
    // Given a Working desk with a very long name and three long tags
    const tag = (name: string, key: string) => ({ name, key });
    await seedBoard([
      {
        sessionId: "w1",
        state: "working",
        deskName: "N"
          .repeat(20)
          .concat(" ", "M".repeat(18), " ", "W".repeat(19)),
        tags: [
          tag("a-very-long-repository-name-one", "aaaaaaaaaaaa"),
          tag("a-very-long-repository-name-two", "bbbbbbbbbbbb"),
          tag("a-very-long-repository-name-three", "cccccccccccc"),
        ],
      },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const lane = page.getByTestId("board-lane-working");
      const row = lane.getByTestId("list-row");
      await expect(row).toHaveCount(1);

      // Then the row does not overflow its lane sideways
      const widths = await row.evaluate((el) => ({
        row: el.scrollWidth,
        lane: (el.closest('[data-testid="board-lane-working"]') as Element)
          .clientWidth,
      }));
      expect(widths.row).toBeLessThanOrEqual(widths.lane);
    } finally {
      await clearBoard();
    }
  });
});

test.describe("a desk's card opened from the board", () => {
  test("covers the left of the board, below its top row and clear of the list", async ({
    context,
    page,
  }) => {
    // Given a Working desk on the board
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Build the board" },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");

      // When the owner presses the desk's row
      await page
        .getByTestId("board-lane-working")
        .getByText("Build the board")
        .click();

      // Then its card sits inside the board, below the top row and left of the list
      const card = page.getByTestId("details-panel");
      await expect(card).toContainText("Build the board");
      const geometry = async () => {
        const [c, board, top, list] = await Promise.all([
          card.boundingBox(),
          page.getByTestId("status-board").boundingBox(),
          page.getByTestId("board-top-row").boundingBox(),
          page
            .getByTestId("list-panel")
            .boundingBox({ timeout: 1000 })
            .catch(() => null),
        ]);
        return { c, board, top, list };
      };
      let { c, board, top, list } = await geometry();
      expect(c && board && c.x >= board.x).toBe(true);
      expect(c && top && c.y >= top.y + top.height).toBe(true);
      expect(c && list && c.x + c.width <= list.x).toBe(true);

      // And the same with the list folded
      await page.getByRole("button", { name: "Fold the list" }).click();
      ({ c, board, top, list } = await geometry());
      expect(c && board && c.x + c.width <= board.x + board.width).toBe(true);
      expect(c && top && c.y >= top.y + top.height).toBe(true);
    } finally {
      await clearBoard();
    }
  });
});

test.describe("the status board on a narrow window", () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test("stacks Working under Needs you in one column", async ({
    context,
    page,
  }) => {
    // Given a Working desk and a desk in Review
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Build the board" },
      { sessionId: "r1", state: "review", deskName: "Check the report" },
    ]);
    await signInAsOwner(context);

    try {
      // When the window is 1024 wide
      await page.goto("/");
      const needs = await page
        .getByTestId("board-lane-needs-you")
        .boundingBox();
      const working = await page
        .getByTestId("board-lane-working")
        .boundingBox();

      // Then Working sits below Needs you, in the same column
      expect(needs && working && working.y >= needs.y + needs.height).toBe(
        true,
      );
      expect(working?.x).toBe(needs?.x);
    } finally {
      await clearBoard();
    }
  });

  test("keeps the strips as buttons and opens a popup that fits the window", async ({
    context,
    page,
  }) => {
    // Given an Idle desk at 1024 wide
    await seedBoard([{ sessionId: "i1", state: "idle", deskName: "Rest" }]);
    await signInAsOwner(context);

    try {
      await page.goto("/");

      // When the owner opens the Idle strip
      await page.getByTestId("board-strip-idle").click();

      // Then the popup shows inside the window, left of the strips
      const box = await page.getByTestId("board-popup").boundingBox();
      const strips = await page.getByTestId("board-strips").boundingBox();
      expect(box && strips && box.x >= 0 && box.x + box.width <= strips.x).toBe(
        true,
      );
      await expect(page.getByTestId("board-popup")).toContainText("Rest");
    } finally {
      await clearBoard();
    }
  });
});

test.describe("the board's strips and popups", () => {
  test("a strip opens its list in a popup over the lanes without moving them", async ({
    context,
    page,
  }) => {
    // Given a Working desk, a desk in Review and two Idle desks
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Build the board" },
      { sessionId: "r1", state: "review", deskName: "Check the report" },
      { sessionId: "i1", state: "idle", deskName: "Rest a while" },
      { sessionId: "i2", state: "idle", deskName: "Nap time" },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const needs = page.getByTestId("board-lane-needs-you");
      const working = page.getByTestId("board-lane-working");
      const idle = page.getByTestId("board-strip-idle");
      await expect(idle.getByTestId("board-strip-count")).toHaveText("2");
      const before = [await needs.boundingBox(), await working.boundingBox()];

      // When the owner presses the Idle strip
      await idle.click();

      // Then a popup lists both Idle desks, left of the strips and over the lanes
      const popup = page.getByTestId("board-popup");
      await expect(popup.getByTestId("list-row")).toHaveCount(2);
      await expect(popup).toContainText("Rest a while");
      await expect(popup).toContainText("Nap time");
      const strips = await page.getByTestId("board-strips").boundingBox();
      const box = await popup.boundingBox();
      expect(box && strips && box.x + box.width <= strips.x).toBe(true);

      // And neither lane moved or changed size
      expect([await needs.boundingBox(), await working.boundingBox()]).toEqual(
        before,
      );

      // When the owner presses the open strip again
      await idle.click();

      // Then the popup closes
      await expect(popup).toHaveCount(0);
    } finally {
      await clearBoard();
    }
  });

  test("a press on the Working lane closes an open strip popup", async ({
    context,
    page,
  }) => {
    // Given an Idle desk and a Working desk, and the Idle popup open
    await seedBoard([
      { sessionId: "i1", state: "idle", deskName: "Rest a while" },
      { sessionId: "w1", state: "working", deskName: "Build the board" },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      await page.getByTestId("board-strip-idle").click();
      const popup = page.getByTestId("board-popup");
      await expect(popup).toContainText("Rest a while");

      // When the owner presses an empty spot of the Working lane
      const lane = page.getByTestId("board-lane-working");
      const box = await lane.boundingBox();
      if (!box) throw new Error("The Working lane has no box");
      await page.mouse.click(box.x + 10, box.y + box.height - 10);

      // Then the popup is closed
      await expect(popup).toHaveCount(0);
    } finally {
      await clearBoard();
    }
  });

  test("the Asleep popup's Wake all wakes only the sleepers whose wake is not already on its way, with one request", async ({
    context,
    page,
  }) => {
    // Given two sleepers on an online Mac
    await seedBoard([
      {
        sessionId: "a1",
        state: "waitingForYou",
        notRunning: true,
        hadPrompt: true,
        deskName: "Sleeper one",
      },
      {
        sessionId: "a2",
        state: "waitingForYou",
        notRunning: true,
        hadPrompt: true,
        deskName: "Sleeper two",
      },
    ]);
    await clearCommands();
    await signInAsOwner(context);
    const wakeAllRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/office/wake-all"))
        wakeAllRequests.push(request.url());
    });

    try {
      await page.goto("/");
      const asleep = page.getByTestId("board-strip-asleep");
      await expect(asleep.getByTestId("board-strip-count")).toHaveText("2");

      // When the owner opens it and wakes the first sleeper by its own button
      await asleep.click();
      const popup = page.getByTestId("board-popup");
      await expect(popup.getByTestId("list-row")).toHaveCount(2);
      await expect(
        popup.getByRole("button", { name: "Wake all (2)" }),
      ).toBeVisible();
      await popup
        .getByTestId("list-row")
        .filter({ hasText: "Sleeper one" })
        .getByRole("button", { name: "Wake" })
        .click();

      // Then Wake all offers only the other one, though the strip still counts both
      const wakeAll = popup.getByRole("button", { name: "Wake all (1)" });
      await expect(wakeAll).toBeVisible();
      await expect(asleep.getByTestId("board-strip-count")).toHaveText("2");

      // When the owner presses it
      await wakeAll.click();

      // Then one request carries the other sleeper and an order goes out for each
      await expect.poll(async () => (await readCommands()).length).toBe(2);
      expect(wakeAllRequests).toHaveLength(1);
      expect(
        (await readCommands()).map((order) => order.sessionId as string).sort(),
      ).toEqual(["a1", "a2"]);
    } finally {
      await clearCommands();
      await clearBoard();
    }
  });

  test("the Went home popup lists the same departures as the list panel and opens one's card", async ({
    context,
    page,
  }) => {
    // Given two prompted departures today
    const ended = (minutesAgo: number) =>
      new Date(Date.now() - minutesAgo * 60_000);
    await seedBoard([
      {
        sessionId: "h1",
        state: "wentHome",
        hadPrompt: true,
        deskName: "Light the lantern",
        endedAt: ended(1),
      },
      {
        sessionId: "h2",
        state: "wentHome",
        hadPrompt: true,
        deskName: "Water the plants",
        endedAt: ended(2),
      },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const strip = page.getByTestId("board-strip-wentHome");
      await expect(strip.getByTestId("board-strip-count")).toHaveText("2");

      // And the list panel's section holds two
      const panel = page.getByTestId("list-panel");
      await panel.getByRole("button", { name: /^Went home today/ }).click();
      await expect(
        panel.getByTestId("went-home-list").getByRole("button"),
      ).toHaveCount(2);

      // When the owner opens the strip
      await strip.click();

      // Then the popup lists the same two with the time each left
      const popup = page.getByTestId("board-popup");
      const rows = popup
        .getByTestId("board-went-home-list")
        .getByRole("button");
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText("Light the lantern");
      await expect(rows.first()).toContainText(/left \d\d:\d\d/);

      // When the owner presses a departure
      await rows.nth(1).click();

      // Then its card opens and the popup closes
      await expect(page.getByTestId("details-panel")).toContainText(
        "Water the plants",
      );
      await expect(popup).toHaveCount(0);
    } finally {
      await clearBoard();
    }
  });

  test("pressing another strip swaps the popup; Settings, the company drawer, search and a company switch close it; Escape closes it and returns focus to its strip", async ({
    context,
    page,
  }) => {
    // Given an Idle desk and an Asleep desk, and a second company
    await seedBoard([
      { sessionId: "i1", state: "idle", deskName: "Rest a while" },
      {
        sessionId: "a1",
        state: "waitingForYou",
        notRunning: true,
        hadPrompt: true,
        deskName: "Sleeper one",
      },
      {
        sessionId: "o1",
        cwd: "/Users/q/work",
        startCwd: "/Users/q/work",
        state: "idle",
        deskName: "Other company desk",
      },
    ]);
    await withE2eDb((db) =>
      seedFolders(db.collection("folders"), [
        { machineId: "air", path: "/Users/q/personal" },
        { machineId: "air", path: "/Users/q/work" },
      ]),
    );
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const popup = page.getByTestId("board-popup");
      const idle = page.getByTestId("board-strip-idle");
      const asleep = page.getByTestId("board-strip-asleep");

      // When the owner opens Idle and then presses Asleep
      await idle.click();
      await expect(popup).toContainText("Rest a while");
      await asleep.click();

      // Then the popup swaps to Asleep
      await expect(popup).toHaveAttribute("data-strip", "asleep");
      await expect(popup).toContainText("Sleeper one");

      // When Settings opens by keyboard, since any press outside the popup already closes it
      await page.getByRole("button", { name: "Settings" }).focus();
      await page.keyboard.press("Enter");

      // Then the popup is closed
      await expect(
        page.getByRole("dialog", { name: "Settings" }),
      ).toBeVisible();
      await expect(popup).toHaveCount(0);
      await page.keyboard.press("Escape");

      // When the company drawer opens by keyboard
      await idle.click();
      await expect(popup).toBeVisible();
      await page.getByTestId("open-drawer").focus();
      await page.keyboard.press("Enter");

      // Then the popup is closed
      await expect(
        page.getByRole("dialog", { name: "All companies" }),
      ).toBeVisible();
      await expect(popup).toHaveCount(0);
      await page.keyboard.press("Escape");

      // When search opens over an open popup
      await idle.click();
      await expect(popup).toBeVisible();
      await page.keyboard.press("Meta+k");

      // Then the popup is closed
      await expect(
        page.getByRole("dialog", { name: "Find an employee" }),
      ).toBeVisible();
      await expect(popup).toHaveCount(0);
      await page.keyboard.press("Escape");

      // When the owner switches company by keyboard
      await idle.click();
      await expect(popup).toBeVisible();
      await page.locator('[data-company-name="work"]').focus();
      await page.keyboard.press("Enter");

      // Then the popup is closed
      await expect(page.locator('[data-company-name="work"]')).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(popup).toHaveCount(0);

      // When the popup is open and the owner presses Escape
      await idle.click();
      await expect(popup).toBeVisible();
      await page.keyboard.press("Escape");

      // Then it closes and focus is back on its strip
      await expect(popup).toHaveCount(0);
      await expect(idle).toBeFocused();

      // When a card is open and the owner presses a strip
      await page
        .getByTestId("list-panel")
        .getByTestId("list-row")
        .first()
        .click();
      await expect(page.getByTestId("details-panel")).toBeVisible();
      await idle.click();

      // Then the card closes and the popup opens
      await expect(page.getByTestId("details-panel")).toHaveCount(0);
      await expect(popup).toBeVisible();
    } finally {
      await clearBoard();
    }
  });

  test("an empty strip shows 0 and still opens with a line saying so", async ({
    context,
    page,
  }) => {
    // Given one Working desk and nobody asleep
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Build the board" },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const asleep = page.getByTestId("board-strip-asleep");
      await expect(asleep.getByTestId("board-strip-count")).toHaveText("0");

      // When the owner presses it
      await asleep.click();

      // Then the popup opens and says nobody is asleep, with no Wake all
      const popup = page.getByTestId("board-popup");
      await expect(popup).toContainText("Nobody is asleep");
      await expect(popup.getByRole("button", { name: /Wake all/ })).toHaveCount(
        0,
      );
    } finally {
      await clearBoard();
    }
  });

  test("shows no strip count before the first answer", async ({
    context,
    page,
  }) => {
    // Given a first answer that has not come yet
    await seedBoard([{ sessionId: "i1", state: "idle", deskName: "Rest" }]);
    await signInAsOwner(context);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/office/changes**", async (route) => {
      await gate;
      await route.continue();
    });

    try {
      // When the desktop opens
      await page.goto("/");

      // Then the strips show their names but no count, and the count arrives with the answer
      await expect(page.getByTestId("board-strip-idle")).toBeVisible();
      await expect(page.getByTestId("board-strip-count")).toHaveCount(0);
      release();
      await expect(
        page.getByTestId("board-strip-idle").getByTestId("board-strip-count"),
      ).toHaveText("1");
    } finally {
      release();
      await clearBoard();
    }
  });

  test("a popup stays open and says nobody is idle when its last desk starts working", async ({
    context,
    page,
  }) => {
    // Given one Idle desk and its popup open
    await seedBoard([
      { sessionId: "i1", state: "idle", deskName: "Rest a while" },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      await page.getByTestId("board-strip-idle").click();
      const popup = page.getByTestId("board-popup");
      await expect(popup).toContainText("Rest a while");

      // When the desk starts working
      await withE2eDb((db) =>
        db
          .collection("sessions")
          .updateOne(
            { sessionId: "i1" },
            { $set: { state: "working", changedAt: new Date() } },
          ),
      );

      // Then the popup stays open with its empty line and the desk shows in Working
      await expect(popup).toContainText("Nobody is idle");
      await expect(
        page.getByTestId("board-lane-working").getByTestId("list-row"),
      ).toHaveCount(1);
    } finally {
      await clearBoard();
    }
  });

  test("a popup is never taller than the lanes and scrolls inside", async ({
    context,
    page,
  }) => {
    // Given eighteen Idle desks, as many as production holds
    await seedBoard(
      Array.from({ length: 18 }, (_, n) => ({
        sessionId: `i${n}`,
        state: "idle",
        deskName: `Idle desk ${n}`,
      })),
    );
    await signInAsOwner(context);

    try {
      await page.goto("/");

      // When the owner opens the Idle strip
      await page.getByTestId("board-strip-idle").click();

      // Then the popup fits the lanes' height and its list scrolls
      const popup = page.getByTestId("board-popup");
      await expect(popup.getByTestId("list-row")).toHaveCount(18);
      const lane = await page.getByTestId("board-lane-working").boundingBox();
      const box = await popup.boundingBox();
      expect(box && lane && box.height <= lane.height).toBe(true);

      // And the wheel over the popup brings its last desk into view
      const last = popup.getByTestId("list-row").last();
      await expect(last).not.toBeInViewport();
      await popup.getByTestId("board-popup-body").hover();
      await page.mouse.wheel(0, 2000);
      await expect(last).toBeInViewport();
    } finally {
      await clearBoard();
    }
  });

  test("the Idle popup lists desks of a Mac that is offline under a Mac offline heading", async ({
    context,
    page,
  }) => {
    // Given a Mac that went quiet with an Idle desk and a sleeping desk
    await seedBoard([
      { sessionId: "i1", state: "idle", deskName: "Rest a while" },
      {
        sessionId: "a1",
        state: "waitingForYou",
        notRunning: true,
        hadPrompt: true,
        deskName: "Sleeper one",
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

    try {
      await page.goto("/");

      // When the owner opens the Idle strip
      await page.getByTestId("board-strip-idle").click();

      // Then both desks sit under the heading, the sleeper still reading Not running
      const popup = page.getByTestId("board-popup");
      await expect(
        popup
          .getByRole("heading", { name: "Mac offline" })
          .locator("xpath=following-sibling::ul")
          .getByTestId("list-row"),
      ).toHaveCount(2);
      await expect(
        popup
          .getByTestId("list-row")
          .filter({ hasText: "Sleeper one" })
          .getByTestId("list-row-status"),
      ).toContainText("Not running");
    } finally {
      await clearBoard();
    }
  });

  test("a popup stays open behind the rename dialog opened from one of its rows", async ({
    context,
    page,
  }) => {
    // Given an Idle desk
    await seedBoard([
      { sessionId: "i1", state: "idle", deskName: "Rest a while" },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const popup = page.getByTestId("board-popup");
      await page.getByTestId("board-strip-idle").click();

      // When the owner opens the rename dialog from the row and saves a name
      await popup.getByRole("button", { name: "Rename Rest a while" }).click();
      const dialog = page.getByRole("dialog", { name: "Rename employee" });
      await dialog.getByLabel("Name").click();
      await dialog.getByLabel("Name").fill("Napper");
      await dialog.getByRole("button", { name: "Save" }).click();

      // Then the dialog is gone and the same popup is still open with the new name
      await expect(dialog).toHaveCount(0);
      await expect(popup).toHaveAttribute("data-strip", "idle");
      await expect(popup).toContainText("Napper");

      // When the owner opens it again and cancels
      await popup.getByRole("button", { name: "Rename Napper" }).click();
      await dialog.getByRole("button", { name: "Cancel" }).click();

      // Then the popup is still open
      await expect(dialog).toHaveCount(0);
      await expect(popup).toBeVisible();
    } finally {
      await clearBoard();
    }
  });

  test("Escape with a popup and the rename dialog both open closes the dialog first and the popup second", async ({
    context,
    page,
  }) => {
    // Given an Idle desk, its popup open and the rename dialog opened from its row
    await seedBoard([
      { sessionId: "i1", state: "idle", deskName: "Rest a while" },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const popup = page.getByTestId("board-popup");
      await page.getByTestId("board-strip-idle").click();
      await popup.getByRole("button", { name: "Rename Rest a while" }).click();
      const dialog = page.getByRole("dialog", { name: "Rename employee" });
      await expect(dialog).toBeVisible();

      // When the owner presses Escape
      await page.keyboard.press("Escape");

      // Then only the dialog closes
      await expect(dialog).toHaveCount(0);
      await expect(popup).toBeVisible();

      // When the owner presses Escape again
      await page.keyboard.press("Escape");

      // Then the popup closes
      await expect(popup).toHaveCount(0);
    } finally {
      await clearBoard();
    }
  });
});

test.describe("the chip bar over the status board", () => {
  test("sits in the top row and narrows every lane and strip, while the tab title and company badge stay whole", async ({
    context,
    page,
  }) => {
    // Given api and web desks in every group, and a web departure and an api departure today
    const api = { name: "api", key: "aaaaaaaaaaaa" };
    const web = { name: "web", key: "bbbbbbbbbbbb" };
    const ended = (minutesAgo: number) =>
      new Date(Date.now() - minutesAgo * 60_000);
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Api build", tags: [api] },
      { sessionId: "w2", state: "working", deskName: "Web build", tags: [web] },
      {
        sessionId: "n1",
        state: "waitingForYou",
        deskName: "Api ask",
        tags: [api],
      },
      {
        sessionId: "n2",
        state: "waitingForYou",
        deskName: "Web ask",
        tags: [web],
      },
      { sessionId: "i1", state: "idle", deskName: "Api rest", tags: [api] },
      { sessionId: "i2", state: "idle", deskName: "Web rest", tags: [web] },
      {
        sessionId: "h1",
        state: "wentHome",
        hadPrompt: true,
        deskName: "Api left",
        tags: [api],
        endedAt: ended(1),
      },
      {
        sessionId: "h2",
        state: "wentHome",
        hadPrompt: true,
        deskName: "Web left",
        tags: [web],
        endedAt: ended(2),
      },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const bar = page.getByTestId("tag-chip-bar");

      // Then the chips with their live-desk counts sit in the top row
      await expect(
        page.getByTestId("board-top-row").getByTestId("tag-chip-bar"),
      ).toBeVisible();
      await expect(bar.getByRole("button")).toHaveText([
        "All 6",
        "api 3",
        "web 3",
      ]);
      await expect(page.getByTestId("board-strip-wentHome")).toContainText("2");
      const tabBefore = await page
        .getByTestId("company-tab")
        .first()
        .textContent();
      await expect(page).toHaveTitle("(2) Claude Office");

      // When the owner picks the web chip
      await bar.getByRole("button", { name: "web 3" }).click();

      // Then each lane and strip keeps only its web desk
      await expect(
        page.getByTestId("board-lane-needs-you").getByTestId("list-row"),
      ).toHaveText([/Web ask/]);
      await expect(
        page.getByTestId("board-lane-working").getByTestId("list-row"),
      ).toHaveText([/Web build/]);
      const idle = page.getByTestId("board-strip-idle");
      await expect(idle.getByTestId("board-strip-count")).toHaveText("1");
      const wentHome = page.getByTestId("board-strip-wentHome");
      await expect(wentHome.getByTestId("board-strip-count")).toHaveText("1");

      // And the list panel's Went home section holds the same one
      const panel = page.getByTestId("list-panel");
      await expect(
        panel.getByRole("button", { name: /^Went home today/ }),
      ).toHaveText(/Went home today\s*1$/);

      // And the tab title and the company badge are whole
      await expect(page).toHaveTitle("(2) Claude Office");
      expect(await page.getByTestId("company-tab").first().textContent()).toBe(
        tabBefore,
      );

      // When the owner opens the Went home popup
      await wentHome.click();

      // Then it lists only the web departure
      await expect(
        page.getByTestId("board-popup").getByRole("button"),
      ).toHaveCount(1);
      await expect(page.getByTestId("board-popup")).toContainText("Web left");
    } finally {
      await clearBoard();
    }
  });
});

test.describe("the chip bar and an open strip popup", () => {
  test("picking a tag chip by keyboard closes an open strip popup", async ({
    context,
    page,
  }) => {
    // Given an api and a web Idle desk, and the Idle popup open
    const api = { name: "api", key: "aaaaaaaaaaaa" };
    const web = { name: "web", key: "bbbbbbbbbbbb" };
    await seedBoard([
      { sessionId: "i1", state: "idle", deskName: "Api rest", tags: [api] },
      { sessionId: "i2", state: "idle", deskName: "Web rest", tags: [web] },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      await page.getByTestId("board-strip-idle").click();
      const popup = page.getByTestId("board-popup");
      await expect(popup).toContainText("Api rest");

      // When the owner picks the web chip with the keyboard
      const chip = page
        .getByTestId("tag-chip-bar")
        .getByRole("button", { name: "web 1" });
      await chip.focus();
      await page.keyboard.press("Enter");

      // Then the chip is picked and the popup is closed
      await expect(chip).toHaveAttribute("aria-pressed", "true");
      await expect(popup).toHaveCount(0);
    } finally {
      await clearBoard();
    }
  });

  test("a company with no tags still has Search and Hire in the top row and no chip bar", async ({
    context,
    page,
  }) => {
    // Given a company whose desks carry no tags
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Plain desk" },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");

      // Then the top row holds Search and Hire and there is no chip bar
      const row = page.getByTestId("board-top-row");
      await expect(row.getByRole("button", { name: /Search/ })).toBeVisible();
      await expect(row.getByRole("button", { name: /Hire/ })).toBeVisible();
      await expect(page.getByTestId("tag-chip-bar")).toHaveCount(0);
    } finally {
      await clearBoard();
    }
  });
});

test.describe("switching the view in Settings", () => {
  test("the owner switches to the pixel office and back, and the desktop remembers it", async ({
    context,
    page,
  }) => {
    // Given the board with a Working and an Idle desk
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Build the board" },
      { sessionId: "i1", state: "idle", deskName: "Rest a while" },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");
      await expect(page.getByTestId("status-board")).toBeVisible();
      const dialog = page.getByRole("dialog", { name: "Settings" });

      // When the owner picks Pixel office in Settings
      await page.getByRole("button", { name: "Settings" }).click();
      await dialog.getByRole("button", { name: "Pixel office" }).click();
      await page.keyboard.press("Escape");

      // Then the office shows its employees and the board is gone
      await waitForEmployees(page, 2);
      await expect(page.getByTestId("status-board")).toHaveCount(0);

      // And a reload still opens the office
      await page.reload();
      await waitForEmployees(page, 2);
      await expect(page.getByTestId("status-board")).toHaveCount(0);

      // When the owner picks Board
      await page.getByRole("button", { name: "Settings" }).click();
      await dialog.getByRole("button", { name: "Board" }).click();

      // Then the board is back, also after a reload
      await expect(page.getByTestId("status-board")).toBeVisible();
      await page.reload();
      await expect(page.getByTestId("status-board")).toBeVisible();
    } finally {
      await clearBoard();
    }
  });

  test("the office fits the window it was resized to while the board showed", async ({
    browser,
    context,
    page,
  }) => {
    // Given the board, resized to a bigger desktop window, and a fresh page that loads the office at that size
    await seedBoard([
      { sessionId: "w1", state: "working", deskName: "Build the board" },
      { sessionId: "i1", state: "idle", deskName: "Rest a while" },
    ]);
    await signInAsOwner(context);
    const bigger = { width: 1600, height: 1000 };
    const fresh = await browser.newContext({
      baseURL: E2E_BASE_URL,
      viewport: bigger,
      hasTouch: false,
      storageState: OFFICE_VIEW_STORAGE,
    });
    await signInAsOwner(fresh);
    const freshPage = await fresh.newPage();

    try {
      await freshPage.goto("/");
      await waitForEmployees(freshPage, 2);
      await expect.poll(() => zoomOf(freshPage)).toBeGreaterThan(1);
      const expected = await zoomOf(freshPage);

      await page.goto("/");
      await expect(page.getByTestId("status-board")).toBeVisible();
      // The office's pictures are in once its fit has run, even though only the board shows
      await expect.poll(() => zoomOf(page)).toBeGreaterThan(1);
      const first = await zoomOf(page);
      await page.setViewportSize(bigger);

      // When the owner switches to the pixel office in Settings
      await page.getByRole("button", { name: "Settings" }).click();
      await page
        .getByRole("dialog", { name: "Settings" })
        .getByRole("button", { name: "Pixel office" })
        .click();

      // Then the office is fitted to the new size, as a fresh load there is
      await waitForEmployees(page, 2);
      expect(expected).not.toBe(first);
      await expect.poll(() => zoomOf(page)).toBe(expected);
    } finally {
      await fresh.close();
      await clearBoard();
    }
  });
});

test.describe("the Working lane's held order", () => {
  /** Three Working desks, newest step first: Alpha, Bravo, Charlie. */
  async function seedThree() {
    const now = Date.now();
    await seedBoard(
      [
        ["a", "Alpha", 1_000],
        ["b", "Bravo", 2_000],
        ["c", "Charlie", 3_000],
      ].map(([id, name, ago]) => ({
        sessionId: id as string,
        deskName: name as string,
        state: "working" as const,
        stateSince: new Date(now - 30 * 60_000),
        activityAt: new Date(now - (ago as number) * 60),
      })),
    );
  }
  const takeNewestStep = (sessionId: string) =>
    withE2eDb((db) =>
      db
        .collection("sessions")
        .updateOne(
          { sessionId },
          { $set: { activityAt: new Date(), changedAt: new Date() } },
        ),
    );

  test("catches up after the owner clicks Move to Idle on a row, which removes the row focus was on", async ({
    context,
    page,
  }) => {
    // Given three Working desks
    await seedThree();
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const lane = page.getByTestId("board-lane-working");
      const names = lane.getByTestId("list-row-name");
      await expect(names).toHaveText(["Alpha", "Bravo", "Charlie"]);

      // When the owner clicks Alpha's Move to Idle, so Alpha leaves the lane, and moves the pointer away
      await lane
        .getByTestId("list-row")
        .first()
        .getByRole("button", { name: "Move to Idle" })
        .click();
      await expect(names).toHaveText(["Bravo", "Charlie"]);
      await page.mouse.move(2, 2);

      // And Charlie takes the newest step
      await takeNewestStep("c");
      await waitForTwoRefreshes(page);

      // Then the lane has caught up
      await expect(names).toHaveText(["Charlie", "Bravo"]);
    } finally {
      await clearBoard();
    }
  });
});

test.describe("the status board on an iPad", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  test("the Working lane stays held while a finger scrolls it and is still down", async ({
    context,
    page,
  }) => {
    // Given fourteen Working desks, the newest step first
    const now = Date.now();
    await seedBoard(
      Array.from({ length: 14 }, (_, i) => ({
        sessionId: `w${i}`,
        state: "working" as const,
        deskName: `Task ${String(i + 1).padStart(2, "0")}`,
        activityAt: new Date(now - (i + 1) * 1_000),
      })),
    );
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const lane = page.getByTestId("board-lane-working");
      const names = lane.getByTestId("list-row-name");
      await expect(names).toHaveCount(14);

      // When a finger scrolls the lane and stays down, and the last desk takes the newest step meanwhile
      const from = await centerOf(names.nth(2));
      const lift = await touchDrag(
        page,
        from,
        { x: from.x, y: from.y - 200 },
        { release: false },
      );
      expect(
        await lane
          .locator("div.overflow-y-auto")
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
    } finally {
      await clearBoard();
    }
  });
});

test.describe("the search palette opened with its button", () => {
  test("Enter on a match opens its card and leaves the palette closed", async ({
    context,
    page,
  }) => {
    // Given a named desk
    await seedBoard([
      { sessionId: "i1", state: "idle", deskName: "Deploy production" },
    ]);
    await signInAsOwner(context);

    try {
      await page.goto("/");

      // When the owner opens Search with its button, types and presses Enter on the match
      await page
        .getByTestId("board-top-row")
        .getByRole("button", { name: /Search/ })
        .click();
      const palette = page.getByRole("dialog", { name: "Find an employee" });
      await palette
        .getByRole("combobox", { name: "Find an employee" })
        .fill("deploy");
      await expect(page.getByRole("option")).toHaveCount(1);
      await page.keyboard.press("Enter");

      // Then the card is open and the same key press did not press the Search button again
      await expect(page.getByTestId("details-panel")).toContainText(
        "Deploy production",
      );
      await expect(palette).toHaveCount(0);
    } finally {
      await clearBoard();
    }
  });
});
