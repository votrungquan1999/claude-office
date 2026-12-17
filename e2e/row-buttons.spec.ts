import { expect, type Page, test } from "@playwright/test";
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
  storageState: { cookies: [], origins: [] },
});

test.beforeEach(async () => {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: "/Users/q/personal" },
    ]);
    await db.collection("machines").deleteMany({});
    // A Review desk with Remote Control, so its row has Idle, the pencil and the open link
    await seedSessions(db.collection("sessions"), [
      {
        sessionId: "r1",
        machineId: "air",
        machineName: "Air",
        cwd: "/Users/q/personal",
        startCwd: "/Users/q/personal",
        state: "review",
        deskName: "Check the report",
        bridgeSessionId: "bridge-r1",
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

/** The Review desk's row in the board's Needs you lane and its three buttons. */
async function openRow(page: Page) {
  await page.goto("/");
  const row = page.getByTestId("board-lane-needs-you").getByTestId("list-row");
  await expect(row).toHaveCount(1);
  return {
    row,
    buttons: [
      row.getByRole("button", { name: "Move to Idle" }),
      row.getByRole("button", { name: "Rename Check the report" }),
      row.getByRole("link", { name: "Open Remote Control" }),
    ],
  };
}

test.describe("a row's buttons with a mouse", () => {
  test.use({ hasTouch: false, isMobile: false });

  test("are hidden until the pointer is over the row, and show while keyboard focus is inside it", async ({
    context,
    page,
  }) => {
    await signInAsOwner(context);
    const { row, buttons } = await openRow(page);
    await page.mouse.move(5, 5);

    // Then the buttons are hidden while the pointer is elsewhere
    for (const button of buttons)
      await expect(button).toHaveCSS("opacity", "0");

    // When the pointer moves over the row
    await row.hover();

    // Then they show
    for (const button of buttons)
      await expect(button).toHaveCSS("opacity", "1");

    // When the pointer leaves and the keyboard moves from the row's name onto its Idle button
    await page.mouse.move(5, 5);
    await row
      .getByRole("button", { name: /Check the report/ })
      .first()
      .focus();
    await page.keyboard.press("Tab");

    // Then the Idle button has focus and every button shows
    await expect(buttons[0]).toBeFocused();
    for (const button of buttons)
      await expect(button).toHaveCSS("opacity", "1");
  });
});

test.describe("a row's buttons with a mouse over a long name", () => {
  test.use({ hasTouch: false, isMobile: false });

  test("take no width while hidden, so the name runs under them, and show over the row's right end, uncovered, while the row is pointed at", async ({
    context,
    page,
  }) => {
    // Given the Review desk renamed to a long name
    const long =
      "Check the quarterly report and reconcile every number against the ledger";
    await withE2eDb((db) =>
      db
        .collection("sessions")
        .updateOne({ sessionId: "r1" }, { $set: { deskName: long } }),
    );
    await signInAsOwner(context);
    await page.goto("/");
    const row = page
      .getByTestId("board-lane-needs-you")
      .getByTestId("list-row");
    await expect(row.getByTestId("list-row-name")).toHaveText(long);
    await page.mouse.move(5, 5);
    const idle = row.getByRole("button", { name: "Move to Idle" });
    await expect(idle).toHaveCSS("opacity", "0");

    // Then the name reaches past where the hidden buttons begin
    const name = await row.getByTestId("list-row-name").boundingBox();
    const idleBox = await idle.boundingBox();
    if (!name || !idleBox) throw new Error("the name and Idle have boxes");
    expect(name.x + name.width).toBeGreaterThan(idleBox.x);

    // When the pointer moves over the row
    await row.hover();

    // Then each button shows and is the topmost thing at its own centre
    const buttons = [
      idle,
      row.getByRole("button", { name: `Rename ${long}` }),
      row.getByRole("link", { name: "Open Remote Control" }),
    ];
    for (const button of buttons) {
      await expect(button).toHaveCSS("opacity", "1");
      const onTop = await button.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
        return hit !== null && el.contains(hit);
      });
      expect(onTop).toBe(true);
    }
  });
});

test.describe("a row's buttons on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("always show, since a finger cannot hover", async ({
    context,
    page,
  }) => {
    await signInAsOwner(context);
    const { buttons } = await openRow(page);

    for (const button of buttons)
      await expect(button).toHaveCSS("opacity", "1");
  });
});
