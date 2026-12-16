import { expect, type Page, test } from "@playwright/test";
import {
  keepOneCompany,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  waitForEmployees,
  withE2eDb,
} from "./helpers";

keepOneCompany("m1", "/Users/q/personal");

test.afterEach(async () => {
  await withE2eDb(async (db) => {
    await db.collection("sessions").deleteMany({});
  });
});

/** Counts the canvases under the selector that hold at least one visible pixel. */
async function paintedPictures(page: Page, selector: string) {
  return page.locator(selector).evaluateAll(
    (canvases) =>
      canvases.filter((canvas) => {
        const c = canvas as HTMLCanvasElement;
        const data = c
          .getContext("2d")
          ?.getImageData(0, 0, c.width, c.height).data;
        return data ? data.some((value, i) => i % 4 === 3 && value > 0) : false;
      }).length,
  );
}

test.describe("the list while the office pictures are still loading", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  test("shows the desks and Went home today at once, then draws their pictures and seats the office once the pictures arrive", async ({
    context,
    page,
  }) => {
    // Given a live desk and one that went home today
    const now = Date.now();
    await withE2eDb((db) =>
      seedSessions(db.collection("sessions"), [
        {
          sessionId: "live",
          deskName: "Paint the fence",
          state: "working",
          stateSince: new Date(now - 60_000),
        },
        {
          sessionId: "gone",
          deskName: "Light the lantern",
          state: "wentHome",
          hadPrompt: true,
          startedAt: new Date(now - 3_600_000),
          endedAt: new Date(now - 60_000),
        },
      ]),
    );
    await seedOnlineMachine("m1", "Mac");
    await signInAsOwner(context);

    // And the office's layout file is held back
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/assets/office-layout.json", async (route) => {
      await released;
      await route.continue();
    });

    try {
      // When the owner opens the office and Went home today
      await page.goto("/");
      await page.getByRole("button", { name: /Went home today/ }).click();

      // Then both desks show in the list while the office has seated nobody
      await expect(page.getByTestId("list-row")).toHaveCount(1);
      await expect(
        page.getByTestId("went-home-list").locator("li"),
      ).toHaveCount(1);
      expect(
        await page.evaluate(
          () => window.__officeTestHooks?.getCharacters().length ?? 0,
        ),
      ).toBe(0);

      // When the pictures arrive
      release();

      // Then the office seats the live desk at once, with no spawn effect
      const firstSight = await page.waitForFunction(() => {
        const [first] = window.__officeTestHooks?.getCharacters() ?? [];
        return first
          ? { effect: first.matrixEffect, seated: first.seatId }
          : null;
      });
      expect(await firstSight.jsonValue()).toEqual({
        effect: null,
        seated: expect.any(String),
      });
      await waitForEmployees(page, 1);

      // And every picture in the list is drawn
      await expect
        .poll(() => paintedPictures(page, '[data-testid="list-row"] canvas'))
        .toBe(1);
      await expect
        .poll(() =>
          paintedPictures(page, '[data-testid="went-home-list"] canvas'),
        )
        .toBe(1);
    } finally {
      release();
    }
  });
  test("outlines a desk whose card was opened from the list before the office had seated anyone", async ({
    context,
    page,
  }) => {
    // Given a live desk and the office's layout file held back
    await withE2eDb((db) =>
      seedSessions(db.collection("sessions"), [
        { sessionId: "live", deskName: "Paint the fence", state: "working" },
      ]),
    );
    await seedOnlineMachine("m1", "Mac");
    await signInAsOwner(context);
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/assets/office-layout.json", async (route) => {
      await released;
      await route.continue();
    });

    try {
      // When the owner opens its card from the list, then the pictures arrive
      await page.goto("/");
      await page.getByTestId("list-row").click();
      await expect(page.getByTestId("details-panel")).toBeVisible();
      release();
      await waitForEmployees(page, 1);

      // Then the office outlines the seated desk
      await expect
        .poll(() =>
          page.evaluate(() => {
            const hooks = window.__officeTestHooks;
            return hooks?.getSelectedAgentId() === hooks?.getCharacters()[0].id;
          }),
        )
        .toBe(true);
    } finally {
      release();
    }
  });
});
