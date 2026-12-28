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
      oldText: "- be quick",
      newText: "- be careful",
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
          line: { ...line, id: "r2", place: 1, action: "merged", into: "r1" },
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
    page.getByRole("heading", { name: "Improvements" }),
  ).toBeVisible();
}

test.describe("on a computer", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  test("the settings lead to the page, and a Yes with a comment is still there after a reload", async ({
    context,
    page,
  }) => {
    // Given the owner on the improvements page, which shows what changed and what waits
    await signInAsOwner(context);
    await openFromSettings(page);
    await expect(page.getByText("It used 1.2M tokens.")).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Changed in the leaders' notes" }),
    ).toContainText("Slower notes");
    const waiting = page.getByRole("region", { name: "Needs your yes" });
    await expect(waiting).toContainText("Harbor");
    await expect(waiting).toContainText("- be careful");
    const yes = waiting.getByRole("button", { name: "Yes" });
    await expect(yes).toHaveAttribute("aria-pressed", "false");

    // When the owner writes a comment and says yes
    await waiting.getByRole("textbox").fill("keep it short");
    await yes.click();
    await expect(waiting.getByText("You said yes.")).toBeVisible();

    // Then both are there after a reload
    await page.reload();
    await expect(yes).toHaveAttribute("aria-pressed", "true");
    await expect(waiting.getByRole("textbox")).toHaveValue("keep it short");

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
          where: "the shared wiki, page Rules",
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
    const notChanged = page.getByRole("region", {
      name: "Not changed after your yes",
    });
    await expect(notChanged).toContainText("Rule that moved");
    await expect(
      notChanged.getByText("The old text is not in the file."),
    ).toBeVisible();

    // When the owner says yes to the one without a file
    const proposal = page
      .getByRole("region", { name: "Needs your yes" })
      .getByRole("listitem")
      .filter({ hasText: "Wider shared rule" });
    await proposal.getByRole("button", { name: "Yes" }).click();
    const whatToDo =
      "No file changes by itself: tell a Claude session to make this change at the shared wiki, page Rules.";
    await expect(proposal).toContainText(whatToDo);

    // Then it stands with the other one after a reload, and neither counts as finished
    await page.reload();
    await expect(notChanged.getByRole("listitem")).toHaveCount(2);
    await expect(notChanged.getByText(whatToDo)).toBeVisible();
    await expect(page.getByText("Finished", { exact: true })).toHaveCount(0);
  });

  test("a comment on one rule of the clean-up list is still at that rule after a reload", async ({
    context,
    page,
  }) => {
    // Given the group of the merged rules, open at its one rule
    await signInAsOwner(context);
    await page.goto("/improvements");
    const cleanup = page.getByRole("region", { name: "Rules clean-up" });
    await cleanup.getByText("Merged into another rule (1)").click();
    const rule = cleanup.getByRole("listitem").filter({
      hasText: "Say it early",
    });
    await expect(rule).toContainText("Goes into: Answer first");
    await rule.getByText("Say it early").click();

    // When the owner comments on it
    await rule.getByRole("textbox").fill("leave this one");
    await rule.getByRole("button", { name: "Save comment" }).click();
    await expect(rule.getByRole("status")).toHaveText("Saved.");

    // Then the comment stands at that rule after a reload
    await page.reload();
    await cleanup.getByText("Merged into another rule (1)").click();
    await expect(rule).toContainText("Your comment: leave this one");
  });
});

test("the phone's settings lead to the page, which fits a phone and scrolls to its end", async ({
  context,
  page,
}) => {
  await signInAsOwner(context);
  await openFromSettings(page);

  const main = page.getByRole("main");
  expect(
    await main.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBe(0);
  const lastAnswer = page
    .getByRole("region", { name: "Rules clean-up" })
    .getByRole("button", { name: "No" });
  await lastAnswer.scrollIntoViewIfNeeded();
  await expect(lastAnswer).toBeInViewport();
});
