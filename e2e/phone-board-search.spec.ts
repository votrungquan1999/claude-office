import { expect, type Page, test } from "@playwright/test";
import {
  type SeedSession,
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  swipeLanes,
  waitForTwoRefreshes,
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

/** Seeds the sessions of both companies, replacing every earlier one. */
async function seed(rows: SeedSession[]) {
  await withE2eDb((db) =>
    seedSessions(
      db.collection("sessions"),
      rows.map((row) => ({ machineId: "air", machineName: "Air", ...row })),
    ),
  );
}

/**
 * Stands in for the iOS keyboard, which no test browser has: like iOS, it shrinks only the visual viewport.
 * @param page - The page, before it loads.
 */
async function fakeKeyboard(page: Page) {
  await page.addInitScript(() => {
    const viewport = new EventTarget();
    let keyboard = 0;
    Object.defineProperties(viewport, {
      height: { get: () => window.innerHeight - keyboard },
      width: { get: () => window.innerWidth },
      offsetTop: { get: () => 0 },
      offsetLeft: { get: () => 0 },
      scale: { get: () => 1 },
    });
    Object.defineProperty(window, "visualViewport", { value: viewport });
    Object.defineProperty(window, "openKeyboard", {
      value: (height: number) => {
        keyboard = height;
        viewport.dispatchEvent(new Event("resize"));
      },
    });
  });
}

/**
 * Opens the fake keyboard.
 * @param page - A page set up with `fakeKeyboard`.
 * @param height - How much of the screen's bottom it covers, in px.
 */
async function openKeyboard(page: Page, height: number) {
  await page.evaluate(
    (h) =>
      (window as unknown as { openKeyboard: (h: number) => void }).openKeyboard(
        h,
      ),
    height,
  );
}

/** Types into the phone's search field. */
async function typeSearch(page: Page, query: string) {
  await page.getByRole("searchbox", { name: "Search employees" }).fill(query);
}

test.describe("searching on the phone", () => {
  /** Employees of personal (shown) and work that hold "live trading" in different places. */
  async function seedSearchable() {
    const now = Date.now();
    await seed([
      {
        sessionId: "step",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Zed task",
        rank: "a",
        runningSteps: [
          { text: "Check live trading logs", startedAt: new Date(now) },
        ],
      },
      {
        sessionId: "name",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Live trading desk",
        rank: "b",
      },
      {
        sessionId: "request",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Beta task",
        rank: "c",
        request: "Please fix the live trading bug before Monday",
      },
      {
        sessionId: "none",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Nothing here",
        rank: "d",
      },
      {
        sessionId: "gone",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Gone live trading",
        state: "wentHome",
        hadPrompt: true,
        endedAt: new Date(now - 60_000),
      },
      {
        sessionId: "other",
        cwd: WORK,
        startCwd: WORK,
        deskName: "Work live trading",
      },
    ]);
  }

  test("with the keyboard up, the last match can still be scrolled above the keyboard", async ({
    context,
    page,
  }) => {
    // Given more matches than fit the screen
    await seed(
      Array.from({ length: 8 }, (_, i) => ({
        sessionId: `m${i}`,
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: `Obsidian task ${i + 1}`,
        rank: "bcdefghi"[i],
      })),
    );
    await fakeKeyboard(page);
    await signInAsOwner(context);
    await page.goto("/");
    await expect(
      page.getByTestId("phone-lane-all").getByTestId("list-row"),
    ).toHaveCount(8);

    // When the owner searches and the keyboard covers the bottom 340 px
    await typeSearch(page, "obsidian");
    await openKeyboard(page, 340);

    // And scrolls the results to their end
    const scroll = page.getByTestId("phone-results-scroll");
    await expect
      .poll(() =>
        scroll.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
          const rows = el.querySelectorAll('[data-testid="list-row"]');
          const last = rows[rows.length - 1].getBoundingClientRect();
          return Math.round(window.innerHeight - last.bottom);
        }),
      )
      // Then the last match ends above the keyboard
      .toBeGreaterThanOrEqual(340);
  });

  test("typing the owner's tab name finds an employee whose name does not hold it, with a Tab name line", async ({
    context,
    page,
  }) => {
    // Given an employee named differently from its tab
    await seed([
      {
        sessionId: "p1",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Unrelated task",
        tabName: "real vn30",
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("phone-board");
    await expect(
      page.getByTestId("phone-lane-all").getByTestId("list-row"),
    ).toHaveCount(1);

    // When the owner types the tab's name
    await typeSearch(page, "vn30");

    // Then the row says it matched the tab name
    const row = list.getByTestId("list-row");
    await expect(row).toContainText("Unrelated task");
    await expect(row).toContainText("Tab name: real vn30");
  });

  test("typing narrows the list to the matches in the owner's order, says why each matched, lists the one that went home last, and hides the grips", async ({
    context,
    page,
  }) => {
    // Given employees that hold "live trading" in a step, a name and a first request, one that went home, and one in another company
    await seedSearchable();
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("phone-board");
    await expect(
      page.getByTestId("phone-lane-all").getByTestId("list-row"),
    ).toHaveCount(4);

    // When the owner types the words
    await typeSearch(page, "live trading");

    // Then the count line says what was found and that the order is kept
    await expect(list.getByRole("status")).toHaveText(
      "4 matches · kept in your order",
    );

    // And the matches are in the owner's order, not ranked by where they matched
    const rows = list.getByTestId("list-row");
    await expect(rows.getByTestId("list-row-name")).toHaveText([
      "Zed task",
      "Live trading desk",
      "Beta task",
    ]);

    // And each says why: its latest step, its name, its first request
    await expect(rows.nth(0)).toContainText(
      "Last step: Check live trading logs",
    );
    await expect(rows.nth(1)).toContainText("Name: Live trading desk");
    await expect(rows.nth(2)).toContainText(
      "First request: Please fix the live trading bug before Monday",
    );

    // And the one that went home is listed after them with its time
    const gone = list.getByTestId("search-went-home");
    await expect(gone).toContainText("Gone live trading");
    await expect(gone).toContainText(/left \d\d:\d\d/);

    // And no grip shows while searching, and nothing from the other company
    await expect(list.getByTestId("row-grip")).toHaveCount(0);
    await expect(list).not.toContainText("Work live trading");
  });
  test("a search finds an employee the repo filter hides from every lane", async ({
    context,
    page,
  }) => {
    // Given an api and a web employee, with the web repo picked
    const api = { name: "api", key: "aaaaaaaaaaaa" };
    const web = { name: "web", key: "bbbbbbbbbbbb" };
    await seed([
      {
        sessionId: "api",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Ledger api",
        tags: [api],
        rank: "a",
      },
      {
        sessionId: "web",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Ledger web",
        tags: [web],
        rank: "b",
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("phone-board");
    await page.getByTestId("tag-chip").filter({ hasText: "web" }).click();
    await expect(
      page.getByTestId("phone-lane-all").getByTestId("list-row-name"),
    ).toHaveText(["Ledger web"]);

    // When the owner searches the api employee
    await typeSearch(page, "ledger api");

    // Then it is found although the filter hides it from every lane
    await expect(list.getByTestId("list-row-name")).toHaveText(["Ledger api"]);
  });

  test("tapping a match the repo filter hides clears the filter, and its card stays open through the next refreshes", async ({
    context,
    page,
  }) => {
    // Given an api and a web employee, with the web repo picked so the api one is hidden
    const api = { name: "api", key: "aaaaaaaaaaaa" };
    const web = { name: "web", key: "bbbbbbbbbbbb" };
    await seed([
      {
        sessionId: "api",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Ledger api",
        tags: [api],
        rank: "a",
      },
      {
        sessionId: "web",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Ledger web",
        tags: [web],
        rank: "b",
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("phone-board");
    await page.getByTestId("tag-chip").filter({ hasText: "web" }).click();
    await expect(
      page.getByTestId("phone-lane-all").getByTestId("list-row-name"),
    ).toHaveText(["Ledger web"]);

    // When the owner searches the hidden one and taps it
    await typeSearch(page, "ledger api");
    await list
      .getByTestId("list-row-name")
      .filter({ hasText: "Ledger api" })
      .click();

    // Then the filter is cleared and its card is still open after two refreshes, so the first one has been applied
    await expect(page.getByTestId("details-panel")).toContainText("Ledger api");
    await waitForTwoRefreshes(page);
    await expect(page.getByTestId("details-panel")).toContainText("Ledger api");
    await expect(page.getByTestId("tag-chip-all")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  test("tapping a Went home match under another tag clears the tag pick to All and shows the desk in the Went home lane", async ({
    context,
    page,
  }) => {
    // Given a web employee and an api one that went home today, with the web tag picked
    const api = { name: "api", key: "aaaaaaaaaaaa" };
    const web = { name: "web", key: "bbbbbbbbbbbb" };
    await seed([
      {
        sessionId: "web",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Ledger web",
        tags: [web],
        rank: "a",
      },
      {
        sessionId: "gone-api",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Ledger api gone",
        tags: [api],
        state: "wentHome",
        hadPrompt: true,
        endedAt: new Date(Date.now() - 60_000),
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("phone-board");
    await page.getByTestId("tag-chip").filter({ hasText: "web" }).click();
    await expect(
      page.getByTestId("phone-lane-went-home").getByTestId("list-row-name"),
    ).toHaveCount(0);

    // When the owner searches the departure and taps it
    await typeSearch(page, "ledger api gone");
    await list
      .getByTestId("search-went-home")
      .getByRole("button", { name: /Ledger api gone/ })
      .click();
    await expect(page.getByTestId("details-panel")).toContainText(
      "Ledger api gone",
    );

    // Then the pick is back on All and the desk shows in the Went home lane
    await expect(page.getByTestId("tag-chip-all")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(page.getByTestId("phone-lane-went-home")).toContainText(
      "Ledger api gone",
    );
  });

  test("a search finds a conversation that went home on an earlier day, under Went home earlier with its day, and opens its card", async ({
    context,
    page,
  }) => {
    // Given a conversation that went home three days ago at 09:05 and has not changed since
    const today = new Date();
    const earlier = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - 3,
      9,
      5,
    );
    await seed([
      {
        sessionId: "old",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Sync old",
        state: "wentHome",
        hadPrompt: true,
        endedAt: earlier,
        changedAt: earlier,
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("phone-board");

    // When the owner searches its name
    await typeSearch(page, "sync");

    // Then it is listed under Went home earlier with the day it left
    const earlierGroup = list.getByTestId("search-went-home-earlier");
    await expect(earlierGroup).toContainText("Went home earlier");
    await expect(earlierGroup).toContainText("Sync old");
    const day = earlier.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
    });
    await expect(earlierGroup).toContainText(`left ${day} 09:05`);
    await expect(list.getByRole("status")).toHaveText(
      "1 match · kept in your order",
    );

    // When the owner taps it
    await earlierGroup.getByRole("button", { name: /Sync old/ }).click();

    // Then its card opens and is still open after two refreshes, so the first one has been applied
    await expect(page.getByTestId("details-panel")).toContainText("Sync old");
    await waitForTwoRefreshes(page);
    await expect(page.getByTestId("details-panel")).toContainText("Sync old");
  });

  test("a conversation of another company that went home on an earlier day shows only after Search all companies, labelled with its company", async ({
    context,
    page,
  }) => {
    // Given a work conversation that went home two days ago, while personal is viewed
    const today = new Date();
    const earlier = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - 2,
      14,
      30,
    );
    await seed([
      {
        sessionId: "old-work",
        cwd: WORK,
        startCwd: WORK,
        deskName: "Sync work",
        state: "wentHome",
        hadPrompt: true,
        endedAt: earlier,
        changedAt: earlier,
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("phone-board");

    // When the owner searches its name
    await typeSearch(page, "sync");

    // Then nothing is listed for the viewed company
    await expect(list.getByRole("status")).toHaveText("No match in personal");
    await expect(list).not.toContainText("Searching earlier days");
    await expect(list).not.toContainText("Sync work");

    // When the owner asks to search all companies
    await list.getByRole("button", { name: "Search all companies" }).click();

    // Then it is listed under Went home earlier with its company's name
    const earlierGroup = list.getByTestId("search-went-home-earlier");
    await expect(earlierGroup).toContainText("Sync work");
    await expect(earlierGroup).toContainText("work");
    await expect(list.getByRole("status")).toHaveText(
      "1 match · kept in your order",
    );
  });

  test("Search all companies adds the other companies' matches in place, labelled with their company, and the offer goes away", async ({
    context,
    page,
  }) => {
    // Given matches in the viewed company and one in another
    await seedSearchable();
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("phone-board");
    await typeSearch(page, "live trading");
    await expect(list.getByRole("status")).toHaveText(
      "4 matches · kept in your order",
    );
    await expect(list).not.toContainText("Work live trading");

    // When the owner asks to search all companies
    await list.getByRole("button", { name: "Search all companies" }).click();

    // Then the other company's match appears under its company, the count grows and the offer is gone
    const others = list.getByTestId("search-others");
    await expect(others).toContainText("In other companies");
    await expect(others).toContainText("work");
    await expect(others.getByTestId("list-row-name")).toHaveText([
      "Work live trading",
    ]);
    await expect(list.getByRole("status")).toHaveText(
      "5 matches · kept in your order",
    );
    await expect(
      list.getByRole("button", { name: "Search all companies" }),
    ).toHaveCount(0);

    // When the owner opens it
    await others
      .getByTestId("list-row")
      .getByRole("button", { name: /Work live trading/ })
      .click();

    // Then its company is shown and its card opens
    await expect(page.getByTestId("details-panel")).toContainText(
      "Work live trading",
    );
    await expect(page.locator('[data-company-name="work"]')).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
  test("a search with no match says so and still offers the other companies, the query stays while a row is opened, and clearing it returns to the same lane", async ({
    context,
    page,
  }) => {
    // Given the board on its Working lane
    await seedSearchable();
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("phone-board");
    await swipeLanes(page, 1);
    const dots = page.getByTestId("phone-board-dot");
    await expect(dots.nth(1)).toHaveAttribute("data-active", "true");
    const field = page.getByRole("searchbox", { name: "Search employees" });

    // When the owner types words nobody holds
    await field.fill("zzzz");

    // Then it says so for this company and still offers the others
    await expect(list.getByRole("status")).toHaveText("No match in personal");
    await expect(
      list.getByRole("button", { name: "Search all companies" }),
    ).toBeVisible();

    // When the owner types a match and opens it
    await field.fill("live trading");
    await list
      .getByTestId("list-row")
      .getByRole("button", { name: /Live trading desk/ })
      .click();
    await expect(page.getByTestId("details-panel")).toContainText(
      "Live trading desk",
    );
    await page
      .getByTestId("details-panel")
      .getByRole("button", { name: "Close" })
      .click();

    // Then the same search is still there
    await expect(field).toHaveValue("live trading");
    await expect(list.getByRole("status")).toHaveText(
      "4 matches · kept in your order",
    );

    // When the owner clears the search
    await page.getByRole("button", { name: "Clear search" }).click();

    // Then the lanes are back on the Working lane
    await expect(field).toHaveValue("");
    await expect(list.getByText(/kept in your order/)).toHaveCount(0);
    await expect(dots.nth(1)).toHaveAttribute("data-active", "true");
  });

  test("switching company keeps the query and asks again before searching the other companies", async ({
    context,
    page,
  }) => {
    // Given a search of all companies from personal
    await seedSearchable();
    await signInAsOwner(context);
    await page.goto("/");
    const list = page.getByTestId("phone-board");
    await typeSearch(page, "live trading");
    await list.getByRole("button", { name: "Search all companies" }).click();
    await expect(list.getByRole("status")).toHaveText(
      "5 matches · kept in your order",
    );

    // When the owner switches to work
    await page.locator('[data-company-name="work"]').click();

    // Then the query is kept for work, and the other companies are not searched until asked again
    await expect(
      page.getByRole("searchbox", { name: "Search employees" }),
    ).toHaveValue("live trading");
    await expect(list.getByRole("status")).toHaveText(
      "1 match · kept in your order",
    );
    await expect(list.getByTestId("list-row-name")).toHaveText([
      "Work live trading",
    ]);
    await expect(
      list.getByRole("button", { name: "Search all companies" }),
    ).toBeVisible();
  });
});
