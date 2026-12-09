import { expect, test } from "@playwright/test";
import {
  clickEmployee,
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  waitForEmployees,
  withE2eDb,
} from "./helpers";

test.describe("moving a Working employee to Idle", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  test("from its card shows Idle while nothing new happens, and Working again after its next step", async ({
    context,
    page,
  }) => {
    // Given a Working employee whose last step started ten minutes ago, such as one waiting on a watcher
    const activityAt = new Date(Date.now() - 10 * 60_000);
    await withE2eDb(async (db) => {
      await seedFolders(db.collection("folders"), [
        { machineId: "air", path: "/Users/q/personal" },
      ]);
      await db.collection("machines").deleteMany({});
      await seedSessions(db.collection("sessions"), [
        {
          sessionId: "w1",
          machineId: "air",
          machineName: "Air",
          cwd: "/Users/q/personal",
          startCwd: "/Users/q/personal",
          state: "working",
          deskName: "Watch the test suite",
          stateSince: new Date(Date.now() - 30 * 60_000),
          activityAt,
        },
      ]);
    });
    await seedOnlineMachine("air", "Air");
    await signInAsOwner(context);

    try {
      await page.goto("/");
      await waitForEmployees(page, 1);
      const id = await page.evaluate(
        () => window.__officeTestHooks?.getCharacters()[0].id ?? -1,
      );
      await clickEmployee(page, id);
      const panel = page.getByTestId("details-panel");
      const tab = page.getByTestId("company-tab");

      // When the owner presses Move to Idle on its card
      const answered = page.waitForResponse((response) =>
        response.url().includes("/api/office/sessions/review-seen"),
      );
      await panel.getByRole("button", { name: "Move to Idle" }).click();

      // Then it shows Idle, also after a reload, and its card offers no Move to Review while it still runs
      await expect(tab.getByLabel("1 idle")).toBeVisible();
      await expect(tab.getByLabel("0 working")).toBeVisible();
      expect((await answered).ok()).toBe(true);
      await page.reload();
      await expect(tab.getByLabel("1 idle")).toBeVisible();
      await clickEmployee(page, id);
      await expect(panel.getByTestId("state-pill")).toHaveText("Idle");
      await expect(
        panel.getByRole("button", { name: "Move to Review" }),
      ).toHaveCount(0);

      // When its conversation starts a new step
      await withE2eDb(async (db) => {
        await db.collection("sessions").updateOne(
          { sessionId: "w1" },
          {
            $set: {
              activityAt: new Date(activityAt.getTime() + 60_000),
              changedAt: new Date(),
            },
          },
        );
      });

      // Then it is Working again after the next poll
      await expect(tab.getByLabel("1 working")).toBeVisible({
        timeout: 15_000,
      });
      await expect(tab.getByLabel("0 idle")).toBeVisible();
    } finally {
      await withE2eDb(async (db) => {
        await seedFolders(db.collection("folders"), []);
        await db.collection("sessions").deleteMany({});
        await db.collection("machines").deleteMany({});
      });
    }
  });

  test("from its row in the list, which offers Idle only on a Working desk that reports its steps", async ({
    context,
    page,
  }) => {
    // Given a Working employee that reports its steps and one from an agent that sends none
    await withE2eDb(async (db) => {
      await seedFolders(db.collection("folders"), [
        { machineId: "air", path: "/Users/q/personal" },
      ]);
      await seedSessions(db.collection("sessions"), [
        {
          sessionId: "w1",
          machineId: "air",
          machineName: "Air",
          cwd: "/Users/q/personal",
          startCwd: "/Users/q/personal",
          state: "working",
          deskName: "Watch the test suite",
          stateSince: new Date(Date.now() - 30 * 60_000),
          activityAt: new Date(Date.now() - 10 * 60_000),
        },
        {
          sessionId: "w2",
          machineId: "air",
          machineName: "Air",
          cwd: "/Users/q/personal",
          startCwd: "/Users/q/personal",
          state: "working",
          deskName: "Older agent desk",
          stateSince: new Date(Date.now() - 30 * 60_000),
        },
      ]);
    });
    await seedOnlineMachine("air", "Air");
    await signInAsOwner(context);

    try {
      await page.goto("/");
      const row = (name: string) =>
        page.getByTestId("list-row").filter({ hasText: name });
      await expect(row("Watch the test suite")).toBeVisible();
      await expect(
        row("Older agent desk").getByRole("button", { name: "Move to Idle" }),
      ).toHaveCount(0);

      // When the owner presses Idle on the Working row
      await row("Watch the test suite")
        .getByRole("button", { name: "Move to Idle" })
        .click();

      // Then the row says Idle and offers no Idle any more
      await expect(
        row("Watch the test suite").getByTestId("list-row-status"),
      ).toContainText("Idle");
      await expect(
        row("Watch the test suite").getByRole("button", {
          name: "Move to Idle",
        }),
      ).toHaveCount(0);
    } finally {
      await withE2eDb(async (db) => {
        await seedFolders(db.collection("folders"), []);
        await db.collection("sessions").deleteMany({});
        await db.collection("machines").deleteMany({});
      });
    }
  });
});
