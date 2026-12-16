import { expect, test } from "@playwright/test";
import {
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  withE2eDb,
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

  test("lists other companies' needing desks under their company's name and opens one in its own company", async ({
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

      // Then the other company's desk sits under that company's name, counted in the lane
      await expect(needs.getByTestId("board-other-company")).toHaveCount(1);
      await expect(needs.getByTestId("list-row")).toHaveCount(2);
      await expect(needs.getByTestId("board-lane-count")).toHaveText("2");

      // When the owner presses it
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
});
