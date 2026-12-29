import { expect, type Page, test } from "@playwright/test";
import {
  seedFolders,
  seedOnlineMachine,
  signInAsOwner,
  withE2eDb,
} from "./helpers";

const COMPANY = "/Users/q/harbor-labs";

/** One Mac with a finished run, a proposal, a change in a leader's notes and a clean-up list of two rules. */
test.beforeEach(async () => {
  await seedOnlineMachine("air", "Air");
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), [
      { machineId: "air", path: COMPANY, displayName: "Harbor" },
    ]);
    const createdAt = new Date("2026-11-16T09:30:00Z");
    await db.collection("machines").updateOne(
      { machineId: "air" },
      {
        $set: {
          improveRun: {
            state: "good",
            startedAt: createdAt,
            endedAt: createdAt,
            tokens: 1_200_000,
            problem: null,
            leftAlone: null,
          },
        },
      },
    );
    const item = {
      machineId: "air",
      state: "open",
      note: null,
      cause: "The rule could be read in two ways.",
      oldText: "- be quick and kind",
      newText: "- be careful and kind",
      createdAt,
    };
    const rule = {
      ...item,
      kind: "cleanupLine",
      newText: undefined,
    };
    const line = { listId: "list", source: "rules.md", scopes: ["harbor"] };
    await db.collection("improvements").deleteMany({});
    await db.collection("improvements").insertMany(
      [
        {
          ...item,
          itemId: "proposal",
          kind: "proposal",
          company: COMPANY,
          title: "Clearer rule",
          file: `${COMPANY}/rules.md`,
        },
        {
          ...item,
          itemId: "notes",
          kind: "notes",
          state: "made",
          company: COMPANY,
          title: "Slower notes",
        },
        {
          ...item,
          itemId: "list",
          kind: "cleanup",
          title: "Rules clean-up",
          list: {
            summary: {
              scopes: [
                {
                  scope: "harbor",
                  rulesBefore: 2,
                  rulesAfter: 1,
                  wordsBefore: 1200,
                  wordsAfter: 600,
                },
              ],
            },
            doubleCopies: [],
          },
        },
        {
          ...rule,
          itemId: "rule-1",
          title: "Answer first",
          line: { ...line, id: "r1", place: 0, action: "stays", into: null },
        },
        {
          ...rule,
          itemId: "rule-2",
          title: "Say it early",
          line: {
            ...line,
            id: "r2",
            place: 1,
            action: "merged",
            into: "r1",
            look: "It was a rule of its own.",
          },
        },
      ],
      { ignoreUndefined: true },
    );
  });
});

test.afterEach(async () => {
  await withE2eDb(async (db) => {
    await seedFolders(db.collection("folders"), []);
    await db.collection("machines").deleteMany({});
    await db.collection("improvements").deleteMany({});
  });
});

/** Opens the settings of the office and follows the link. */
async function openFromSettings(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Open improvements" }).click();
  await expect(
    page.getByRole("heading", { name: "Improvements", exact: true }),
  ).toBeVisible();
}

test.describe("on a computer", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  test("the settings lead to the page, and a Yes with a comment folds the proposal and is still there after a reload", async ({
    context,
    page,
  }) => {
    // Given the owner on the improvements page, which shows what changed and what waits
    await signInAsOwner(context);
    await openFromSettings(page);
    await expect(page.getByText("went well.")).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Already changed for you" }),
    ).toContainText("Slower notes");
    const waiting = page.getByRole("region", { name: "Waiting for you" });
    await expect(waiting.getByRole("heading", { level: 2 })).toHaveText(
      "Waiting for you2",
    );
    const proposal = waiting
      .getByRole("listitem")
      .filter({ hasText: "Clearer rule" });
    await expect(proposal).toContainText("Harbor");
    await expect(proposal.locator("del")).toHaveText("quick");
    await expect(proposal.locator("ins")).toHaveText("careful");

    // When the owner writes a comment and says yes
    await proposal.getByRole("button", { name: "Add a comment" }).click();
    await proposal.getByRole("textbox").fill("keep it short");
    await proposal.getByRole("button", { name: "Yes" }).click();

    // Then the proposal is one line that says what follows, and one thing less waits
    await expect(proposal.getByRole("status")).toHaveText(
      "The Mac changes rules.md within 5 minutes, while it is on.",
    );
    await expect(waiting.getByRole("heading", { level: 2 })).toHaveText(
      "Waiting for you1",
    );

    // And it is the same after a reload, where the answer can still be changed
    await page.reload();
    await expect(proposal).toContainText("You said yes: Clearer rule");
    await expect(proposal).toContainText("Your comment: keep it short");
    await proposal.getByRole("button", { name: "Change my answer" }).click();
    await expect(proposal.getByRole("button", { name: "No" })).toBeVisible();

    // And the page leads back to the office
    await page.getByRole("link", { name: "Back to the office" }).click();
    await expect(page.getByTestId("office")).toBeVisible();
  });

  test("a yes that changed no file stays in sight with the reason, also after a reload", async ({
    context,
    page,
  }) => {
    // Given a proposal for a place that is no file here, and one the Mac could not make
    const item = {
      machineId: "air",
      kind: "proposal",
      cause: "The rule is too narrow.",
      newText: "- a wider rule",
      createdAt: new Date("2026-11-16T09:30:00Z"),
    };
    await withE2eDb((db) =>
      db.collection("improvements").insertMany([
        {
          ...item,
          itemId: "elsewhere",
          title: "Wider shared rule",
          state: "open",
          note: null,
          where: "The shared wiki, page Rules.",
        },
        {
          ...item,
          itemId: "not-made",
          title: "Rule that moved",
          state: "notMade",
          note: "The old text is not in the file.",
          decision: "yes",
          file: `${COMPANY}/rules.md`,
          oldText: "- a rule",
        },
      ]),
    );
    await signInAsOwner(context);
    await page.goto("/improvements");
    const waiting = page.getByRole("region", { name: "Waiting for you" });
    const notMade = waiting
      .getByRole("listitem")
      .filter({ hasText: "Rule that moved" });
    await expect(notMade).toContainText("You said yes, but it was not made");
    await expect(notMade).toContainText("The old text is not in the file.");

    // When the owner says yes to the one without a file
    const proposal = waiting
      .getByRole("listitem")
      .filter({ hasText: "Wider shared rule" });
    await proposal.getByRole("button", { name: "Yes" }).click();
    await expect(proposal.getByRole("status")).toHaveText(
      "Nothing changes by itself: tell a Claude session to make this change.",
    );

    // Then both still stand there after a reload, with the place to change
    await page.reload();
    await expect(proposal).toContainText("The shared wiki, page Rules.");
    await expect(notMade).toBeVisible();
    await expect(page.getByText("Finished proposals")).toHaveCount(0);
  });

  test("the rules list starts with what is worth a look, keeps a comment at its rule and takes one answer", async ({
    context,
    page,
  }) => {
    // Given the owner on the list, which starts with the line that is worth a look
    await signInAsOwner(context);
    await page.goto("/improvements");
    await page.getByRole("link", { name: "Read the list" }).click();
    const rule = page.getByRole("listitem").filter({ hasText: "Say it early" });
    await expect(rule).toContainText("It was a rule of its own.");

    // When the owner writes a comment and presses Yes without saving it first
    await rule
      .getByRole("button", { name: "Comment on: Say it early" })
      .click();
    await rule.getByRole("textbox").fill("leave this one");
    const bar = page.getByRole("region", {
      name: "Your answer to the whole list",
    });
    await bar.getByRole("button", { name: "Yes" }).click();
    await expect(bar).toContainText("You said yes to the whole list");
    await expect(bar).toContainText("1 line has your comment.");

    // Then both are there after a reload, the comment also where the rule stands among the merged ones
    await page.reload();
    await expect(bar).toContainText("You said yes to the whole list");
    await page.getByRole("button", { name: "Merged 1" }).click();
    await expect(
      page.getByRole("region", { name: "Answer first" }),
    ).toContainText("Your comment: leave this one");

    // When storing a change of it fails while the owner looks at another part
    await page.route("**/api/office/improvements/answer", (route) =>
      route.abort(),
    );
    const merged = page
      .getByRole("region", { name: "Answer first" })
      .getByRole("listitem");
    await merged
      .getByRole("button", { name: "Comment on: Say it early" })
      .click();
    await merged.getByRole("textbox").fill("leave this one alone");
    await page.getByRole("button", { name: "Worth a look 1" }).click();

    // Then the bar says so, and the line still has the words to save again
    await expect(bar).toContainText("1 comment is not saved.");
    await page.unroute("**/api/office/improvements/answer");
    await expect(rule.getByRole("textbox")).toHaveValue("leave this one alone");
    await rule.getByRole("button", { name: "Save" }).click();
    await expect(rule.getByRole("status")).toHaveText("Saved.");
    await expect(bar).not.toContainText("not saved");

    // And the improvements page no longer waits for it
    await page.getByRole("link", { name: "Back to Improvements" }).click();
    await expect(page.getByText("You said yes: Rules clean-up")).toBeVisible();
  });
});

test("on a phone the settings lead to the page, both pages fit, and the answer to the list stays in sight", async ({
  context,
  page,
}) => {
  await signInAsOwner(context);
  await openFromSettings(page);
  const main = page.getByRole("main");
  const tooWide = () =>
    main.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(await tooWide()).toBe(0);
  const list = page.getByRole("link", { name: "Read the list" });
  await list.scrollIntoViewIfNeeded();
  await expect(list).toBeInViewport();

  await list.click();
  await expect(
    page
      .getByRole("region", { name: "Your answer to the whole list" })
      .getByRole("button", { name: "No" }),
  ).toBeInViewport();
  expect(await tooWide()).toBe(0);
});
