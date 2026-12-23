import { expect, type Page, test } from "@playwright/test";
import {
  clearCommands,
  readCommands,
  type SeedSession,
  search,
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

const API = { name: "api", key: "aaaaaaaaaaaa" };
const WEB = { name: "web", key: "bbbbbbbbbbbb" };

/** A sleeper: a conversation that closed after a prompt and waits to be woken. */
const sleeper = (
  machineId: string,
  folder: string,
  sessionId: string,
  extra: Partial<SeedSession> = {},
): SeedSession => ({
  machineId,
  machineName: machineId === "air" ? "Air" : "Mini",
  sessionId,
  deskName: `Desk ${sessionId}`,
  cwd: `/Users/q/${folder}/app`,
  startCwd: `/Users/q/${folder}/app`,
  state: "waitingForYou",
  notRunning: true,
  hadPrompt: true,
  ...extra,
});

/** personal on Air is the viewed company; ubet is on Air, and Mini has the given company. */
async function seedOffice(rows: SeedSession[], miniCompany = "far") {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: "/Users/q/personal" },
      { machineId: "air", path: "/Users/q/ubet" },
      { machineId: "mini", path: `/Users/q/${miniCompany}` },
    ]);
    await db.collection("machines").deleteMany({});
    await seedSessions(db.collection("sessions"), rows);
  });
  await seedOnlineMachine("air", "Air");
  await seedOnlineMachine("mini", "Mini");
}

test.beforeEach(async () => {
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

/** Counts the wake-all requests the page sends, keeping their bodies. */
function watchWakeAll(page: Page) {
  const bodies: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/office/wake-all"))
      bodies.push(request.postData() ?? "");
  });
  return bodies;
}

/** The session ids of every wake order the Macs have been given, sorted. */
async function wokenIds() {
  return (await readCommands())
    .map((order) => order.sessionId as string)
    .sort();
}

/** Opens the board on personal. */
async function openPersonal(
  context: Parameters<typeof signInAsOwner>[0],
  page: Page,
) {
  await signInAsOwner(context);
  await page.goto("/");
  await page.getByTestId("company-tab").filter({ hasText: "personal" }).click();
  await expect(page.getByTestId("list-title")).toContainText("personal");
}

test.describe("Wake all in another company from Cmd+K", () => {
  test("wakes only that company's sleepers, names the company and its Mac, and leaves the viewed company and its tag pick alone", async ({
    context,
    page,
  }) => {
    // Given personal with an api sleeper and a web sleeper, and ubet with three sleepers and a worker
    await seedOffice([
      sleeper("air", "personal", "p1", { tags: [API] }),
      sleeper("air", "personal", "p2", { tags: [WEB] }),
      sleeper("air", "ubet", "u1"),
      sleeper("air", "ubet", "u2"),
      sleeper("air", "ubet", "u3"),
      sleeper("air", "ubet", "uw", { state: "working", notRunning: undefined }),
    ]);
    const requests = watchWakeAll(page);
    await openPersonal(context, page);
    const chip = page
      .getByTestId("tag-chip-bar")
      .getByRole("button", { name: /^api/ });
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });

    // When the owner types "wake all in ubet" and presses Enter
    await search(page, "wake all in ubet");
    await expect(page.getByRole("option").first()).toContainText(
      "Wake all in ubet",
    );
    await expect(page.getByRole("option").first()).toContainText("(3)");
    await page.keyboard.press("Enter");

    // Then the pop-up counts ubet's three, names ubet and its Mac, and does not mention the viewed company's tag
    await expect(popup).toBeVisible();
    await expect(popup).toContainText("Wake 3 desks?");
    await expect(popup).toContainText(
      "This opens 3 Terminal windows on Air for ubet. It cannot be undone.",
    );
    await expect(popup).not.toContainText("tagged");

    // When the owner presses Wake once the pop-up lets presses through
    await page.waitForTimeout(700);
    await popup.getByRole("button", { name: "Wake" }).click();

    // Then one request wakes ubet's three sleepers and nobody else
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["u1", "u2", "u3"]);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]).items).toHaveLength(3);

    // And the office still shows personal with the api pick in force
    await expect(page.getByTestId("list-title")).toContainText("personal");
    await expect(chip).toHaveAttribute("aria-pressed", "true");
  });

  test("two Macs with a company of the same name get the Mac's name in the command, and the one picked wakes only its own Mac's sleepers", async ({
    context,
    page,
  }) => {
    // Given personal on Air (viewed), and ubet on Air and on Mini, each with sleepers
    await seedOffice(
      [
        sleeper("air", "personal", "p1"),
        sleeper("air", "ubet", "a1"),
        sleeper("mini", "ubet", "m1"),
        sleeper("mini", "ubet", "m2"),
      ],
      "ubet",
    );
    const requests = watchWakeAll(page);
    await openPersonal(context, page);
    const options = page.getByRole("option");
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });

    // When the owner types "wake all in ubet"
    await search(page, "wake all in ubet");

    // Then both commands name their Mac, in tab order
    await expect(options).toHaveText([
      "Wake all in ubet (Air) (1)",
      "Wake all in ubet (Mini) (2)",
    ]);

    // When the owner clicks Mini's and confirms
    await options.nth(1).click();
    await expect(popup).toContainText(
      "This opens 2 Terminal windows on Mini for ubet. It cannot be undone.",
    );
    await page.waitForTimeout(700);
    await popup.getByRole("button", { name: "Wake" }).click();

    // Then one request wakes Mini's two sleepers only
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["m1", "m2"]);
    expect(requests).toHaveLength(1);
  });

  test("a desk of that company that falls asleep after the pop-up opened is not woken", async ({
    context,
    page,
  }) => {
    // Given the pop-up for ubet counting two desks
    await seedOffice([
      sleeper("air", "personal", "p1"),
      sleeper("air", "ubet", "u1"),
      sleeper("air", "ubet", "u2"),
    ]);
    const requests = watchWakeAll(page);
    await openPersonal(context, page);
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });
    await search(page, "wake all in ubet");
    await page.keyboard.press("Enter");
    await expect(popup).toContainText("Wake 2 desks?");

    // When a third desk of ubet falls asleep, and the page has shown the refresh
    await withE2eDb((db) =>
      seedSessions(db.collection("sessions"), [
        sleeper("air", "personal", "p1"),
        sleeper("air", "ubet", "u1"),
        sleeper("air", "ubet", "u2"),
        sleeper("air", "ubet", "u3"),
      ]),
    );
    await waitForTwoRefreshes(page);
    await expect(
      page.getByTestId("company-tab").filter({ hasText: "ubet" }),
    ).toContainText("3");

    // Then the pop-up still says two, and Wake sends the two it counted
    await expect(popup).toContainText("Wake 2 desks?");
    await page.waitForTimeout(700);
    await popup.getByRole("button", { name: "Wake" }).click();
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["u1", "u2"]);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]).items).toHaveLength(2);
  });

  test("a company on a Mac that cannot take orders is not offered, and with nobody asleep in the viewed company the other company's command is the first row", async ({
    context,
    page,
  }) => {
    // Given personal with nobody asleep, ubet with a sleeper, and far on Mini with a sleeper
    await seedOffice([
      sleeper("air", "personal", "p1", {
        state: "working",
        notRunning: undefined,
      }),
      sleeper("air", "ubet", "u1"),
      sleeper("mini", "far", "f1"),
    ]);
    await openPersonal(context, page);
    const options = page.getByRole("option");

    // When the owner types "wake all"
    await search(page, "wake all");

    // Then both other companies are offered and no plain Wake all, so the first row is ubet's
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toContainText("Wake all in ubet");
    await expect(options.nth(1)).toContainText("Wake all in far");
    await page.keyboard.press("Escape");

    // When Mini was last seen ten minutes ago
    await withE2eDb((db) =>
      db
        .collection("machines")
        .updateOne(
          { machineId: "mini" },
          { $set: { lastSeenAt: new Date(Date.now() - 600_000) } },
        ),
    );
    await waitForTwoRefreshes(page);

    // Then far is no longer offered while ubet still is
    await search(page, "wake all");
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText("Wake all in ubet");
    await page.keyboard.press("Escape");

    // When Mini is seen again with an agent that can wake, far is offered again
    await withE2eDb((db) =>
      db
        .collection("machines")
        .updateOne(
          { machineId: "mini" },
          { $set: { lastSeenAt: new Date(), agentVersion: "0.3.0" } },
        ),
    );
    await waitForTwoRefreshes(page);
    await search(page, "wake all");
    await expect(options).toHaveCount(2);
    await page.keyboard.press("Escape");

    // When its agent is then older than the one that can wake
    await withE2eDb((db) =>
      db
        .collection("machines")
        .updateOne({ machineId: "mini" }, { $set: { agentVersion: "0.2.0" } }),
    );
    await waitForTwoRefreshes(page);

    // Then far is still not offered
    await search(page, "wake all");
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText("Wake all in ubet");
  });

  test("Wake all comes before Wake all in another company, and a company with nobody to wake is not offered", async ({
    context,
    page,
  }) => {
    // Given personal and ubet with sleepers, and far with none
    await seedOffice([
      sleeper("air", "personal", "p1"),
      sleeper("air", "ubet", "u1"),
      sleeper("mini", "far", "f1", { state: "working", notRunning: undefined }),
    ]);
    await openPersonal(context, page);
    const options = page.getByRole("option");

    // When the owner types "wake"
    await search(page, "wake");

    // Then the viewed company's Wake all is first, then ubet's, and far's is missing
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toHaveText("Wake all (1)personal");
    await expect(options.nth(1)).toContainText("Wake all in ubet");
  });

  test("with a tag picked, Wake all in the viewed company comes right below Wake all and wakes the whole company, and it is not offered when it would wake no more", async ({
    context,
    page,
  }) => {
    // Given personal with an api sleeper, a web sleeper and an untagged sleeper
    await seedOffice([
      sleeper("air", "personal", "p1", { tags: [API] }),
      sleeper("air", "personal", "p2", { tags: [WEB] }),
      sleeper("air", "personal", "p3"),
      sleeper("air", "ubet", "u1"),
    ]);
    const requests = watchWakeAll(page);
    await openPersonal(context, page);
    const options = page.getByRole("option");
    const popup = page.getByRole("dialog", { name: "Wake sleeping desks" });
    const chip = (name: string) =>
      page
        .getByTestId("tag-chip-bar")
        .getByRole("button", { name: new RegExp(`^${name}`) });

    // When the owner types "wake all in personal" with nothing picked
    await search(page, "wake all in personal");

    // Then the whole-company command is not offered, since Wake all already wakes everyone
    await expect(options).toHaveCount(0);
    await page.getByRole("combobox", { name: "Find an employee" }).fill("wake");
    await expect(options.nth(0)).toContainText("Wake all (3)");
    await expect(options.nth(1)).toContainText("Wake all in ubet");
    await page.keyboard.press("Escape");

    // When the owner picks api and types "wake"
    await chip("api").click();
    await expect(chip("api")).toHaveAttribute("aria-pressed", "true");
    await search(page, "wake");

    // Then Wake all counts the one api sleeper, right below it comes the whole company with three, then ubet
    await expect(options).toHaveCount(3);
    await expect(options.nth(0)).toContainText("Wake all (1)");
    await expect(options.nth(1)).toContainText("Wake all in personal");
    await expect(options.nth(1)).toContainText("(3)");
    await expect(options.nth(2)).toContainText("Wake all in ubet");

    // When the owner runs the second one and confirms
    await options.nth(1).click();
    await expect(popup).toContainText("Wake 3 desks?");
    await expect(popup).not.toContainText("tagged");
    await page.waitForTimeout(700);
    await popup.getByRole("button", { name: "Wake" }).click();

    // Then one request wakes all three of personal and the api pick stays
    await expect(popup).toHaveCount(0);
    await expect.poll(wokenIds).toEqual(["p1", "p2", "p3"]);
    expect(requests).toHaveLength(1);
    await expect(chip("api")).toHaveAttribute("aria-pressed", "true");
  });

  test("with a tag picked that shows no sleeper, Wake all is hidden and the whole-company command still shows", async ({
    context,
    page,
  }) => {
    // Given personal with two sleepers tagged web and a worker tagged api
    await seedOffice([
      sleeper("air", "personal", "p1", { tags: [WEB] }),
      sleeper("air", "personal", "p2", { tags: [WEB] }),
      sleeper("air", "personal", "pw", {
        tags: [API],
        state: "working",
        notRunning: undefined,
      }),
    ]);
    await openPersonal(context, page);
    const options = page.getByRole("option");

    // When the owner picks api and types "wake"
    await page
      .getByTestId("tag-chip-bar")
      .getByRole("button", { name: /^api/ })
      .click();
    await search(page, "wake");

    // Then only the whole-company command is listed, counting the two web sleepers
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText("Wake all in personal");
    await expect(options.first()).toContainText("(2)");
  });

  test("with a tag picked that shows every sleeper, the whole-company command is not offered", async ({
    context,
    page,
  }) => {
    // Given personal with two sleepers tagged api and a worker tagged web
    await seedOffice([
      sleeper("air", "personal", "p1", { tags: [API] }),
      sleeper("air", "personal", "p2", { tags: [API] }),
      sleeper("air", "personal", "pw", {
        tags: [WEB],
        state: "working",
        notRunning: undefined,
      }),
    ]);
    await openPersonal(context, page);
    const options = page.getByRole("option");

    // When the owner picks api and types "wake"
    const chip = page
      .getByTestId("tag-chip-bar")
      .getByRole("button", { name: /^api/ });
    await chip.click();
    // Without a pick in force Wake all would count the same two, so the row alone does not show the filter is on
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await search(page, "wake");

    // Then Wake all counts both sleepers and the whole-company command is not listed beside it
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText("Wake all (2)");
  });
});
