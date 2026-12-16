import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { type Collection, MongoClient } from "mongodb";
import { E2E_DB, E2E_MONGO_URI_FILE } from "./constants";
import {
  bottomOf,
  clearCommands,
  keepOneCompany,
  overlaps,
  readCommands,
  seedOnlineMachine,
  signInAsOwner,
  withE2eDb,
} from "./helpers";

keepOneCompany("m1", "/Users/q");

// The "phone" project's device profile applies: 393 x 852, dpr 3, touch.

/** Sessions of one Mac, one entry per [id, state, deskName]. */
async function seed(
  sessions: Collection,
  rows: Array<[string, string, string]>,
) {
  await seedOnlineMachine("m1", "Air");
  await sessions.deleteMany({});
  await sessions.insertMany(
    rows.map(([sessionId, state, deskName]) => ({
      machineId: "m1",
      machineName: "Air",
      sessionId,
      deskName,
      cwd: `/Users/q/projects/${sessionId}`,
      state,
      startedAt: new Date(),
      changedAt: new Date(),
    })),
  );
}

test.describe("the phone's board chrome", () => {
  let client: MongoClient;
  let sessions: Collection;

  test.beforeEach(async ({ context }) => {
    client = new MongoClient(readFileSync(E2E_MONGO_URI_FILE, "utf8").trim());
    await client.connect();
    sessions = client.db(E2E_DB).collection("sessions");
    await signInAsOwner(context);
  });
  test.afterEach(async () => {
    await sessions.deleteMany({});
    await client.close();
  });

  test("long Mac and task names never scroll a lane sideways, and the connection status never covers a lane header", async ({
    page,
  }) => {
    // Given three employees with 100-character task names on a Mac with a long name
    const longName = "x".repeat(100);
    await seed(sessions, [
      ["one", "needsPermission", `one: ${longName}`],
      ["two", "working", `two: ${longName}`],
      ["three", "idle", `three: ${longName}`],
    ]);
    await sessions.updateMany(
      {},
      { $set: { machineName: "A rather long Mac computer name" } },
    );

    // When the owner opens the office on a phone
    await page.goto("/");
    await expect(page.getByTestId("last-updated")).toBeVisible();

    // Then the page and no lane scroll sideways
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
    const lanes = page.locator('section[data-testid^="phone-lane-"]');
    await expect(lanes).toHaveCount(6);
    const overflow = await lanes
      .getByTestId("phone-lane-scroll")
      .evaluateAll((scrollers) =>
        Math.max(...scrollers.map((el) => el.scrollWidth - el.clientWidth)),
      );
    expect(overflow).toBeLessThanOrEqual(0);

    // And each row keeps its task inside its lane
    for (const [lane, id] of [
      ["needs-you", "one"],
      ["working", "two"],
      ["idle", "three"],
    ]) {
      const section = page.getByTestId(`phone-lane-${lane}`);
      const row = section.getByRole("button", { name: new RegExp(`^${id}:`) });
      await expect(row).toHaveCount(1);
      const box = await row.boundingBox();
      const laneBox = await section.boundingBox();
      expect((box?.x ?? -1) + (box?.width ?? 0)).toBeLessThanOrEqual(
        (laneBox?.x ?? 0) + (laneBox?.width ?? 0) + 0.5,
      );
    }

    // And the status line does not cover the header of the lane in view
    const header = page
      .getByTestId("phone-lane-needs-you")
      .getByRole("heading", { name: "Needs you" });
    await expect(header).toBeVisible();
    expect(await overlaps(page.getByTestId("last-updated"), header)).toBe(
      false,
    );
  });

  test("an employee on an offline Mac is dimmed in the All lane, one on an online Mac is not", async ({
    page,
  }) => {
    // Given one working employee on an online Mac
    await seed(sessions, [["k1", "working", "Build invoice export"]]);
    await page.goto("/");
    const row = page.getByTestId("phone-lane-all").getByTestId("list-row");

    // Then the row is at full strength
    await expect(row).toHaveCSS("opacity", "1");

    // When the Mac stops reporting
    await withE2eDb((db) =>
      db
        .collection("machines")
        .updateOne(
          { machineId: "m1" },
          { $set: { lastSeenAt: new Date(Date.now() - 600_000) } },
        ),
    );

    // Then the row is dimmed
    await expect(row).toHaveCSS("opacity", "0.6");
  });

  test("the bottom bar steps aside under the details sheet and the companies sheet and is back when each closes", async ({
    page,
  }) => {
    // Given a working employee
    await seed(sessions, [["k1", "working", "Build invoice export"]]);
    await page.goto("/");
    const bar = page.getByTestId("phone-bottom-bar");
    await expect(bar).toBeVisible();

    // When a details sheet opens, the bar steps aside, and it is back after Close
    await page
      .getByTestId("phone-lane-all")
      .getByRole("button", { name: /^Build invoice export/ })
      .tap();
    await expect(page.getByTestId("details-panel")).toBeVisible();
    await expect(bar).toBeHidden();
    await page
      .getByTestId("details-panel")
      .getByRole("button", { name: "Close" })
      .tap();
    await expect(bar).toBeVisible();

    // When the companies sheet opens, the bar steps aside, and it is back after Close
    await page.getByTestId("open-drawer").tap();
    const drawer = page.getByRole("dialog", { name: "All companies" });
    await expect(drawer).toBeVisible();
    await expect(bar).toBeHidden();
    await drawer.getByRole("button", { name: /close/i }).tap();
    await expect(bar).toBeVisible();
  });

  test("a sleeping desk's row in the Asleep lane has a Wake that sends one wake order without opening its details", async ({
    page,
  }) => {
    // Given a sleeper and an employee waiting for the owner's answer
    await seed(sessions, [
      ["w1", "waitingForYou", "Answer the question"],
      ["s1", "waitingForYou", "Sleeping desk"],
    ]);
    await sessions.updateOne(
      { sessionId: "s1" },
      { $set: { notRunning: true, hadPrompt: true } },
    );
    await clearCommands();

    // When the owner opens the office on a phone and looks at the Asleep lane
    await page.goto("/");
    const asleep = page.getByTestId("phone-lane-asleep");
    await expect(
      asleep.getByRole("button", { name: /Sleeping desk/ }),
    ).toHaveCount(1);

    // Then only the sleeper has a Wake
    const wake = page.getByRole("button", { name: "Wake", exact: true });
    await expect(wake).toHaveCount(2);
    await expect(
      page
        .getByTestId("phone-lane-needs-you")
        .getByRole("button", { name: "Wake", exact: true }),
    ).toHaveCount(0);

    // When the owner taps the Asleep lane's Wake
    await asleep.getByRole("button", { name: "Wake", exact: true }).tap();

    // Then one wake order goes out for the sleeper and no details sheet opens
    await expect.poll(async () => (await readCommands()).length).toBe(1);
    expect((await readCommands())[0]).toMatchObject({
      kind: "wake",
      sessionId: "s1",
    });
    await expect(page.getByTestId("details-panel")).toHaveCount(0);
  });

  test("a Working desk's row has an Idle beside it that moves it to the Idle lane without opening its details", async ({
    page,
  }) => {
    // Given a Working employee that reports its steps
    await seed(sessions, [["k1", "working", "Watch the test suite"]]);
    await sessions.updateOne(
      { sessionId: "k1" },
      {
        $set: {
          stateSince: new Date(Date.now() - 30 * 60_000),
          activityAt: new Date(Date.now() - 10 * 60_000),
        },
      },
    );

    // When the owner taps Idle beside its row on a phone
    await page.goto("/");
    const working = page.getByTestId("phone-lane-working");
    await expect(
      working.getByRole("button", { name: /Watch the test suite/ }),
    ).toHaveCount(1);
    await working.getByRole("button", { name: "Move to Idle" }).tap();

    // Then it sits in Idle with no Idle beside it, and no details sheet opened
    const idle = page.getByTestId("phone-lane-idle");
    await expect(
      idle.getByRole("button", { name: /Watch the test suite/ }),
    ).toHaveCount(1);
    await expect(
      idle.getByRole("button", { name: "Move to Idle" }),
    ).toHaveCount(0);
    await expect(working.getByTestId("list-row")).toHaveCount(0);
    await expect(page.getByTestId("details-panel")).toHaveCount(0);
  });

  for (const [label, size] of [
    ["upright", { width: 393, height: 852 }],
    ["sideways", { width: 852, height: 393 }],
  ] as const) {
    test(`${label}: a company tab shows its name and needs-you badge only, at least 44 px tall, and All companies is a grid icon that opens the dialog`, async ({
      page,
    }) => {
      // Given a company with a long name and employees in several rooms
      await page.setViewportSize(size);
      await seed(sessions, [
        ["p1", "needsPermission", "Fix login"],
        ["w1", "waitingForYou", "Review PR"],
        ["k1", "working", "Build export"],
      ]);
      const longFolder = `/Users/q/${"x".repeat(80)}`;
      await sessions.updateMany({}, { $set: { cwd: longFolder } });
      await withE2eDb(async (db) => {
        await db
          .collection("folders")
          .updateMany({ machineId: "m1" }, { $set: { path: longFolder } });
      });

      // When the owner opens the office on a phone
      await page.goto("/");
      const tab = page.getByTestId("company-tab");
      await expect(tab).toBeVisible();

      // Then the tab holds only the (truncated) name and the badge 2, with no counts
      await expect(tab.getByTestId("company-badge")).toHaveText("2");
      await expect(tab.getByRole("img")).toHaveCount(0);
      await expect(page.locator('[aria-label$=" working"]')).toHaveCount(0);
      const box = await tab.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      const nameIsCut = await tab
        .locator("span.truncate")
        .evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(nameIsCut).toBe(true);

      // And All companies is an icon button, with no visible text, at least 44 px each way
      const icon = page.getByRole("button", { name: "All companies" });
      await expect(icon).toHaveText("");
      const iconBox = await icon.boundingBox();
      expect(iconBox?.height).toBeGreaterThanOrEqual(44);
      expect(iconBox?.width).toBeGreaterThanOrEqual(44);

      // When the owner taps the icon
      await icon.tap();

      // Then the companies dialog opens
      await expect(
        page.getByRole("dialog", { name: "All companies" }),
      ).toBeVisible();
    });
  }

  test.describe("sideways", () => {
    test.use({ viewport: { width: 852, height: 393 } });

    test("a lane scrolls to its last row above the bottom bar, and the bar's buttons stay tappable", async ({
      page,
    }) => {
      // Given enough working employees that their lane scrolls
      await seed(
        sessions,
        Array.from({ length: 12 }, (_, i): [string, string, string] => [
          `k${i + 1}`,
          "working",
          `Task ${i + 1}`,
        ]),
      );

      // When the owner opens the office on a phone held sideways
      await page.goto("/");
      const bar = page.getByTestId("phone-bottom-bar");
      await expect(bar).toBeVisible();

      // Then both bar buttons are at least 44 px tall and the bar ends at the screen's bottom
      for (const name of ["+ Hire", "Search"]) {
        const box = await bar.getByRole("button", { name }).boundingBox();
        expect(box?.height).toBeGreaterThanOrEqual(44);
      }
      const barBox = await bar.boundingBox();
      expect(await bottomOf(bar)).toBeCloseTo(393, 0);

      // And scrolled to its end, the Working lane's last row ends above the bar and the board starts below the company strip
      const lane = page.getByTestId("phone-lane-working");
      await expect(lane.getByTestId("list-row")).toHaveCount(12);
      await lane
        .getByTestId("phone-lane-scroll")
        .evaluate((el) => el.scrollTo(0, el.scrollHeight));
      await expect
        .poll(async () => bottomOf(lane.getByTestId("list-row").last()))
        .toBeLessThanOrEqual(barBox?.y ?? 0);
      expect(
        (await page.getByTestId("phone-board").boundingBox())?.y ?? 0,
      ).toBeGreaterThanOrEqual(
        await bottomOf(page.getByTestId("company-strip")),
      );
    });
  });
});
