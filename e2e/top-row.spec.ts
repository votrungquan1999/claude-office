import { expect, type Locator, test } from "@playwright/test";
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
  isMobile: false,
  storageState: { cookies: [], origins: [] },
});

test.afterEach(async () => {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), []);
    await db.collection("machines").deleteMany({});
    await db.collection("sessions").deleteMany({});
  });
});

/**
 * Whether an element shows all its content on one line, cut nowhere.
 * @param locator - The element.
 * @returns Its overflow, how many lines its text takes and its right edge.
 */
function lineFit(locator: Locator) {
  return locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    // A text line on a new line starts below the middle of the first one
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
    const first = rects[0];
    const lines =
      1 +
      rects.filter((rect) => rect.top > first.top + first.height / 2).length;
    return {
      overflow: el.scrollWidth - el.clientWidth,
      lines,
      right: el.getBoundingClientRect().right,
    };
  });
}

/** Seeds sixteen desks, each with its own long repo tag. */
async function seedManyTags() {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: "/Users/q/personal" },
    ]);
    await db.collection("machines").deleteMany({});
    await seedSessions(
      db.collection("sessions"),
      Array.from({ length: 16 }, (_, i) => ({
        sessionId: `s${i}`,
        machineId: "air",
        machineName: "Air",
        cwd: "/Users/q/personal",
        startCwd: "/Users/q/personal",
        state: "working",
        deskName: `Desk ${i}`,
        tags: [
          {
            name: `repository-number-${i}`,
            key: `${String(i).padStart(2, "0")}aaaaaaaaaa`,
          },
        ],
      })),
    );
  });
  await seedOnlineMachine("air", "Air");
}

/**
 * How many lines the visible chips take.
 * @param chips - The chips.
 * @returns The number of distinct chip tops.
 */
async function chipLines(chips: Locator[]): Promise<number> {
  const tops = await Promise.all(
    chips.map(async (chip) => Math.round((await chip.boundingBox())?.y ?? 0)),
  );
  return new Set(tops).size;
}

for (const width of [1200, 1440]) {
  test(`at ${width} px many repo tags fold to two lines with a "+N more" chip that shows the rest, and Search, Updated and Hire stay on one line right of the chips`, async ({
    context,
    page,
  }) => {
    // Given a company whose desks carry sixteen repo tags with long names
    await seedManyTags();
    await page.setViewportSize({ width, height: 800 });
    await signInAsOwner(context);

    // When the desktop opens on the board
    await page.goto("/");
    const bar = page.getByTestId("tag-chip-bar");
    const row = page.getByTestId("board-top-row");
    await expect(row.getByTestId("last-updated")).toBeVisible();
    const more = bar.getByRole("button", { name: /^\+\d+ more$/ });
    await expect(more).toHaveAttribute("aria-expanded", "false");

    // Then the chips take at most two lines, and the more chip counts the tag chips it hides
    const tagChips = bar.getByTestId("tag-chip");
    const shownTags = await tagChips.count();
    expect(shownTags).toBeLessThan(16);
    await expect(more).toHaveText(`+${16 - shownTags} more`);
    expect(
      await chipLines(await bar.getByRole("button").all()),
    ).toBeLessThanOrEqual(2);
    expect((await lineFit(bar)).overflow).toBeLessThanOrEqual(0);

    // And Search, Updated and Hire sit right of the chips, each whole, on one line together
    const barBox = await bar.boundingBox();
    const rowBox = await row.boundingBox();
    if (!barBox || !rowBox) throw new Error("the bar and the row have boxes");
    const middles: number[] = [];
    for (const control of [
      row.getByRole("button", { name: "⌘K Search" }),
      row.getByTestId("last-updated"),
      row.getByTestId("hire-button"),
    ]) {
      const { overflow, lines, right } = await lineFit(control);
      expect(overflow).toBeLessThanOrEqual(0);
      expect(lines).toBe(1);
      expect(right).toBeLessThanOrEqual(rowBox.x + rowBox.width);
      const box = await control.boundingBox();
      if (!box) throw new Error("every control has a box");
      expect(box.x).toBeGreaterThanOrEqual(barBox.x + barBox.width);
      middles.push(box.y + box.height / 2);
    }
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(12);

    // When the owner reaches the more chip by keyboard and presses Enter
    await more.focus();
    await page.keyboard.press("Enter");

    // Then every tag chip shows, and the same chip, still focused, offers to show less
    await expect(tagChips).toHaveCount(16);
    const less = bar.getByRole("button", { name: "Show less" });
    await expect(less).toHaveAttribute("aria-expanded", "true");
    await expect(less).toBeFocused();

    // When the owner picks the last tag and folds the bar again
    const lastKey = await tagChips.last().getAttribute("data-tag-key");
    await tagChips.last().click();
    await expect(tagChips.last()).toHaveAttribute("aria-pressed", "true");
    await less.click();

    // Then the picked chip stays in sight in the two lines, and the more chip counts only what hides
    const picked = bar.locator(`[data-tag-key="${lastKey}"]`);
    await expect(picked).toHaveAttribute("aria-pressed", "true");
    await expect(more).toBeVisible();
    const shownNow = await tagChips.count();
    await expect(more).toHaveText(`+${16 - shownNow} more`);
    expect(
      await chipLines(await bar.getByRole("button").all()),
    ).toBeLessThanOrEqual(2);
  });
}
