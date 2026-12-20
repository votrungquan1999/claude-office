import { expect, test } from "@playwright/test";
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

const PERSONAL = "/Users/q/personal";
const WORK = "/Users/q/work";

/** Seeds the sessions, replacing every earlier one. */
async function seed(rows: SeedSession[]) {
  await withE2eDb((db) =>
    seedSessions(
      db.collection("sessions"),
      rows.map((row) => ({ machineId: "air", machineName: "Air", ...row })),
    ),
  );
}

const review = (sessionId: string, cwd: string, deskName: string) => ({
  sessionId,
  cwd,
  startCwd: cwd,
  deskName,
  state: "review",
  stateSince: new Date(),
});

test.describe("the Needs you lane's company sections", () => {
  test("shows the viewed company open and another company folded to its heading, counts only the viewed company, and starts that way again after a reload", async ({
    context,
    page,
  }) => {
    // Given a Review desk here and two waiting in another company
    await seed([
      review("mine", PERSONAL, "My review"),
      review("t1", WORK, "Their first"),
      review("t2", WORK, "Their second"),
    ]);
    await signInAsOwner(context);

    // When the desktop opens on personal
    await page.goto("/");
    const needs = page.getByTestId("board-lane-needs-you");

    // Then the lane counts only the viewed company
    await expect(needs.getByTestId("board-lane-count")).toHaveText("1");

    // And the viewed company's section is open, headed by its name and count
    const own = needs.getByRole("button", { name: /^personal 1$/ });
    await expect(own).toHaveAttribute("aria-expanded", "true");
    await expect(needs.getByText("My review")).toBeVisible();

    // And the other company is folded to its heading with its count
    const theirs = needs.getByRole("button", { name: /^work 2$/ });
    await expect(theirs).toHaveAttribute("aria-expanded", "false");
    await expect(needs.getByText("Their first")).toHaveCount(0);

    // When the owner opens the other company and folds the viewed one
    await theirs.click();
    await own.click();

    // Then the other company's rows show and the viewed company's are gone
    await expect(theirs).toHaveAttribute("aria-expanded", "true");
    await expect(needs.getByText("Their first")).toBeVisible();
    await expect(needs.getByText("Their second")).toBeVisible();
    await expect(own).toHaveAttribute("aria-expanded", "false");
    await expect(needs.getByText("My review")).toHaveCount(0);

    // And a reload starts fresh: the viewed company open, the other folded
    await page.reload();
    await expect(
      needs.getByRole("button", { name: /^personal 1$/ }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(
      needs.getByRole("button", { name: /^work 2$/ }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  test("every company switch starts fresh: the viewed company open on top and every other company folded, whatever was opened or folded before", async ({
    context,
    page,
  }) => {
    // Given a Review desk here and two waiting in another company
    await seed([
      review("mine", PERSONAL, "My review"),
      review("t1", WORK, "Their first"),
      review("t2", WORK, "Their second"),
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const needs = page.getByTestId("board-lane-needs-you");
    const sections = needs.getByRole("button", {
      name: /^(personal|work) \d+$/,
    });

    // When the owner, on personal, opens work and folds personal
    await needs.getByRole("button", { name: /^work 2$/ }).click();
    await needs.getByRole("button", { name: /^personal 1$/ }).click();
    await expect(
      needs.getByRole("button", { name: /^work 2$/ }),
    ).toHaveAttribute("aria-expanded", "true");

    // And switches to work
    await page.locator('[data-company-name="work"]').click();

    // Then work is on top and open, and personal is folded
    await expect(sections).toHaveText([/work 2$/, /personal 1$/]);
    await expect(sections.nth(0)).toHaveAttribute("aria-expanded", "true");
    await expect(sections.nth(1)).toHaveAttribute("aria-expanded", "false");
    await expect(needs.getByText("Their first")).toBeVisible();
    await expect(needs.getByText("My review")).toHaveCount(0);

    // When the owner opens personal there, then switches back to personal
    await sections.nth(1).click();
    await expect(sections.nth(1)).toHaveAttribute("aria-expanded", "true");
    await page.locator('[data-company-name="personal"]').click();

    // Then personal is on top and open, and work is folded again
    await expect(sections).toHaveText([/personal 1$/, /work 2$/]);
    await expect(sections.nth(0)).toHaveAttribute("aria-expanded", "true");
    await expect(sections.nth(1)).toHaveAttribute("aria-expanded", "false");
    await expect(needs.getByText("My review")).toBeVisible();
    await expect(needs.getByText("Their first")).toHaveCount(0);
  });

  test("reopens the viewed company's folded section when a new desk needs the owner, while another company's folded section stays folded", async ({
    context,
    page,
  }) => {
    // Given a Review desk here, folded by the owner, and one in another company, folded by default
    await seed([
      review("mine", PERSONAL, "My review"),
      review("t1", WORK, "Their first"),
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const needs = page.getByTestId("board-lane-needs-you");
    const own = needs.getByRole("button", { name: /^personal / });
    const theirs = needs.getByRole("button", { name: /^work / });
    await own.click();
    await expect(own).toHaveAttribute("aria-expanded", "false");
    await expect(theirs).toHaveAttribute("aria-expanded", "false");

    // When a desk starts to wait in the other company
    await seed([
      review("mine", PERSONAL, "My review"),
      review("t1", WORK, "Their first"),
      review("t2", WORK, "Their second"),
    ]);

    // Then both sections stay folded
    await expect(theirs).toHaveAccessibleName("work 2");
    await expect(theirs).toHaveAttribute("aria-expanded", "false");
    await expect(own).toHaveAttribute("aria-expanded", "false");

    // When a desk here starts to need the owner
    await seed([
      review("mine", PERSONAL, "My review"),
      review("new", PERSONAL, "New review"),
      review("t1", WORK, "Their first"),
      review("t2", WORK, "Their second"),
    ]);

    // Then the viewed company's section opens on its own with the new desk, and the other stays folded
    await expect(own).toHaveAttribute("aria-expanded", "true");
    await expect(needs.getByText("New review")).toBeVisible();
    await expect(theirs).toHaveAttribute("aria-expanded", "false");
  });
});
