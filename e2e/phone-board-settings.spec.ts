import { expect, test } from "@playwright/test";
import {
  centerOf,
  type SeedSession,
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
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

/** Seeds the sessions of the company, replacing every earlier one. */
async function seed(rows: SeedSession[]) {
  await withE2eDb((db) =>
    seedSessions(
      db.collection("sessions"),
      rows.map((row) => ({ machineId: "air", machineName: "Air", ...row })),
    ),
  );
}

test.describe("the phone's settings", () => {
  test("Escape closes the sheet and returns focus to the Settings button, a card closes before the sheet opens, a scrim over the whole screen blocks the strip, and the strip still fits the screen", async ({
    context,
    page,
  }) => {
    // Given a phone with an employee whose card is open
    await seed([
      {
        sessionId: "a",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Task A",
        state: "idle",
        rank: "b",
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    await page
      .getByTestId("phone-lane-all")
      .getByTestId("list-row-name")
      .first()
      .tap();
    await expect(page.getByTestId("details-panel")).toBeVisible();

    // When the owner opens the settings
    const button = page.getByRole("button", { name: "Settings" });
    await button.tap();

    // Then the card is gone, the sheet is open and the bottom bar is out of its way
    await expect(page.getByTestId("details-panel")).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Hire" })).toHaveCount(0);

    // And the scrim sits over the whole screen, so the strip's buttons are behind it
    const viewport = page.viewportSize();
    expect(
      await page.getByTestId("settings-scrim").boundingBox(),
    ).toMatchObject({
      x: 0,
      y: 0,
      width: viewport?.width,
      height: viewport?.height,
    });
    const allCompanies = await centerOf(
      page.getByRole("button", { name: "All companies" }),
    );
    expect(
      await page.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.getAttribute("data-testid"),
        allCompanies,
      ),
    ).toBe("settings-scrim");

    // And the page is no wider than the screen
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);

    // When the owner presses Escape
    await page.keyboard.press("Escape");

    // Then the sheet closes and focus is back on the button
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  test("the Settings sheet's switch takes the other companies' rows out of Needs you, and keeps them out after a reload", async ({
    context,
    page,
  }) => {
    // Given a phone whose own company has a Review employee and whose other company has one too
    await seed([
      {
        sessionId: "mine",
        cwd: PERSONAL,
        startCwd: PERSONAL,
        deskName: "Own review",
        state: "review",
        stateSince: new Date(),
        rank: "b",
      },
      {
        sessionId: "theirs",
        cwd: WORK,
        startCwd: WORK,
        deskName: "Their review",
        state: "review",
        stateSince: new Date(),
        rank: "b",
      },
    ]);
    await signInAsOwner(context);
    await page.goto("/");
    const needs = page.getByTestId("phone-lane-needs-you");
    const others = needs.getByTestId("phone-other-company");
    await expect(others).toHaveText("work");
    // The other company's section starts folded; the owner opens it
    await needs.getByRole("button", { name: /^work / }).tap();
    await expect(needs).toContainText("Their review");
    await expect(
      needs.getByRole("button", { name: "Move to Idle" }),
    ).toHaveCount(2);

    // When the owner turns the switch off in the Settings sheet
    await page.getByRole("button", { name: "Settings" }).tap();
    const sheet = page.getByRole("dialog", { name: "Settings" });
    const toggle = sheet.getByRole("switch", {
      name: "Needs you includes other companies",
    });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.tap();
    await sheet.getByRole("button", { name: "Close" }).tap();

    // Then the other company's rows are gone and Needs you lists only the viewed company
    await expect(needs).toContainText("Own review");
    await expect(needs).not.toContainText("Their review");
    await expect(others).toHaveCount(0);
    await expect(
      needs.getByRole("button", { name: "Move to Idle" }),
    ).toHaveCount(1);

    // And the choice holds after a reload
    await page.reload();
    await expect(
      page
        .getByTestId("phone-lane-needs-you")
        .getByTestId("phone-other-company"),
    ).toHaveCount(0);
  });
});
