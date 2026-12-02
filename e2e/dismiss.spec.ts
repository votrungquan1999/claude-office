import { expect, test } from "@playwright/test";
import {
  clearCommands,
  clickEmployee,
  employeeLabelled,
  readCommands,
  seedFolders,
  seedSessions,
  signInAsOwner,
  updateCommand,
  waitForEmployees,
  withE2eDb,
} from "./helpers";

test.use({ viewport: { width: 1600, height: 1200 }, hasTouch: false });

/** Seeds an online Mac with a kept running employee and a plain one, plus an offline Mac and an out-of-date one that each have a kept employee. */
async function seed() {
  await withE2eDb(async (db) => {
    const now = Date.now();
    await db.collection("machines").deleteMany({});
    await db.collection("machines").insertMany([
      {
        machineId: "m-up",
        machineName: "Up Mac",
        lastSeenAt: new Date(now),
        agentVersion: "0.4.0",
      },
      {
        machineId: "m-down",
        machineName: "Down Mac",
        lastSeenAt: new Date(now - 600_000),
        agentVersion: "0.3.0",
      },
      {
        machineId: "m-old",
        machineName: "Old Mac",
        lastSeenAt: new Date(now),
        agentVersion: "0.2.0",
      },
    ]);
    await seedFolders(db.collection("folders"), [
      { machineId: "m-up", path: "/work/up" },
      { machineId: "m-down", path: "/work/down" },
      { machineId: "m-old", path: "/work/old" },
    ]);
    const kept = (machineId: string, machineName: string, path: string) => ({
      sessionId: `s-${machineId}`,
      machineId,
      machineName,
      cwd: path,
      startCwd: path,
      kept: "hired" as const,
      deskName: `Kept on ${machineName}`,
    });
    await seedSessions(db.collection("sessions"), [
      kept("m-up", "Up Mac", "/work/up"),
      {
        ...kept("m-up", "Up Mac", "/work/up"),
        sessionId: "s-busy",
        deskName: "Busy on Up Mac",
        state: "working",
      },
      {
        sessionId: "s-plain",
        machineId: "m-up",
        machineName: "Up Mac",
        cwd: "/work/up",
        startCwd: "/work/up",
        deskName: "Plain desk",
      },
      kept("m-down", "Down Mac", "/work/down"),
      kept("m-old", "Old Mac", "/work/old"),
    ]);
  });
  await clearCommands();
}

test.beforeEach(seed);
test.afterEach(async () => {
  await clearCommands();
  await withE2eDb(async (db) => {
    await db.collection("machines").deleteMany({});
    await db.collection("sessions").deleteMany({});
    await db.collection("folders").deleteMany({});
  });
});

test("Dismiss is offered for a kept employee and not a plain one, sends one order, and keeps the outcome while the employee is reselected", async ({
  context,
  page,
}) => {
  // Given the office on the online Mac's company
  await signInAsOwner(context);
  await page.goto("/");
  await page.locator('[data-company-name="up"]').click();
  await waitForEmployees(page, 3);
  const panel = page.getByTestId("details-panel");

  // When the owner selects the plain employee
  await clickEmployee(page, await employeeLabelled(page, "Plain desk"));

  // Then there is no Dismiss button
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(
    "Plain desk",
  );
  await expect(panel.getByTestId("dismiss-button")).toHaveCount(0);

  // When the owner selects the kept employee
  await clickEmployee(page, await employeeLabelled(page, "Kept on Up Mac"));

  // Then Dismiss is offered
  await expect(panel.getByTestId("dismiss-button")).toBeEnabled();

  // When the owner presses Dismiss and confirms in the pop-up
  await panel.getByTestId("dismiss-button").click();
  await page.getByTestId("dismiss-confirm").click();

  // Then exactly one dismiss order for that Mac and session exists, allowed to end the conversation, and the button is disabled while it is pending
  await expect.poll(async () => (await readCommands()).length).toBe(1);
  const [order] = await readCommands();
  expect(order).toMatchObject({
    kind: "dismiss",
    machineId: "m-up",
    sessionId: "s-m-up",
    status: "pending",
    endRunning: true,
  });
  await expect(panel.getByTestId("dismiss-button")).toBeDisabled();

  // When the Mac reports it could not do it
  await updateCommand(order._id, { status: "failed", reason: "interrupted" });

  // Then the card says so
  await expect(panel.getByTestId("dismiss-outcome")).toContainText(
    "Not dismissed",
  );

  // When the owner selects another employee and then this one again
  await clickEmployee(page, await employeeLabelled(page, "Plain desk"));
  await expect(panel.getByTestId("dismiss-button")).toHaveCount(0);
  await clickEmployee(page, await employeeLabelled(page, "Kept on Up Mac"));

  // Then the outcome is still there
  await expect(panel.getByTestId("dismiss-outcome")).toContainText(
    "Not dismissed",
  );
});

test("a conversation started by hand that sleeps at its desk offers Dismiss and no Move to Idle, and one click sends one order", async ({
  context,
  page,
}) => {
  // Given a conversation the owner started by hand, asleep after its window closed
  await withE2eDb((db) =>
    db.collection("sessions").insertOne({
      sessionId: "s-asleep",
      machineId: "m-up",
      machineName: "Up Mac",
      cwd: "/work/up",
      startCwd: "/work/up",
      deskName: "Asleep desk",
      state: "waitingForYou",
      notRunning: true,
      hadPrompt: true,
      startedAt: new Date(),
      changedAt: new Date(),
    }),
  );
  await signInAsOwner(context);
  await page.goto("/");
  await page.locator('[data-company-name="up"]').click();
  await waitForEmployees(page, 4);
  const panel = page.getByTestId("details-panel");

  // Then neither its Everyone row nor its Needs you copy offers Move to Idle
  const everyoneRow = page
    .getByTestId("list-everyone")
    .getByTestId("list-row")
    .filter({ hasText: "Asleep desk" });
  const needsRow = page
    .getByTestId("needs-you")
    .getByTestId("needs-row")
    .filter({ hasText: "Asleep desk" });
  await expect(everyoneRow).toBeVisible();
  await expect(needsRow).toBeVisible();
  await expect(
    everyoneRow.getByRole("button", { name: "Move to Idle" }),
  ).toHaveCount(0);
  await expect(
    needsRow.getByRole("button", { name: "Move to Idle" }),
  ).toHaveCount(0);

  // When the owner selects it
  await clickEmployee(page, await employeeLabelled(page, "Asleep desk"));

  // Then Dismiss is offered and Move to Idle is not
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(
    "Asleep desk",
  );
  await expect(panel.getByTestId("dismiss-button")).toBeEnabled();
  await expect(panel.getByRole("button", { name: "Move to Idle" })).toHaveCount(
    0,
  );

  // When the owner presses Dismiss
  await panel.getByTestId("dismiss-button").click();

  // Then one order goes out at once, with no pop-up and no leave to end a running conversation
  await expect.poll(async () => (await readCommands()).length).toBe(1);
  const [order] = await readCommands();
  expect(order).toMatchObject({
    kind: "dismiss",
    machineId: "m-up",
    sessionId: "s-asleep",
  });
  expect(order).not.toHaveProperty("endRunning");
  await expect(page.getByTestId("dismiss-confirm")).toHaveCount(0);
});

test("a done dismiss with a note shows the note on the card after the employee stopped being kept, and offers no Dismiss button", async ({
  context,
  page,
}) => {
  // Given the owner dismissed the kept employee and the Mac has taken the order
  await signInAsOwner(context);
  await page.goto("/");
  await page.locator('[data-company-name="up"]').click();
  await waitForEmployees(page, 3);
  const panel = page.getByTestId("details-panel");
  await clickEmployee(page, await employeeLabelled(page, "Kept on Up Mac"));
  await panel.getByTestId("dismiss-button").click();
  await page.getByTestId("dismiss-confirm").click();
  await expect.poll(async () => (await readCommands()).length).toBe(1);
  const [order] = await readCommands();

  // When the agent stops keeping the desk, leaves its conversation running and marks the order done with a note
  await withE2eDb(async (db) => {
    await db
      .collection("sessions")
      .updateOne({ sessionId: "s-m-up" }, { $unset: { kept: "" } });
  });
  await updateCommand(order._id, {
    status: "done",
    note: "Stopped keeping this desk. Its conversation was left running because Claude Office cannot tell it runs in the window it opened.",
  });

  // Then the card shows the note and no Dismiss button
  await expect(panel.getByTestId("dismiss-outcome")).toContainText(
    "left running",
  );
  await expect(panel.getByTestId("dismiss-button")).toHaveCount(0);
});

test("Dismiss is disabled for an offline Mac, and for an out-of-date agent with the update text", async ({
  context,
  page,
}) => {
  // Given the office with an offline Mac and an out-of-date one
  await signInAsOwner(context);
  await page.goto("/");
  await waitForEmployees(page, 1);
  const panel = page.getByTestId("details-panel");

  // When the owner selects the kept employee of the offline Mac
  await page.locator('[data-company-name="down"]').click();
  await clickEmployee(page, await employeeLabelled(page, "Kept on Down Mac"));

  // Then Dismiss is disabled
  await expect(panel.getByTestId("dismiss-button")).toBeDisabled();

  // When the owner selects the kept employee of the out-of-date Mac
  await page.locator('[data-company-name="old"]').click();
  await clickEmployee(page, await employeeLabelled(page, "Kept on Old Mac"));

  // Then Dismiss is disabled and the card says to update the agent
  await expect(panel.getByTestId("dismiss-button")).toBeDisabled();
  await expect(panel.getByTestId("dismiss-note")).toContainText(
    "Update this Mac's agent",
  );
});

test("Dismiss on a working employee opens a pop-up with the strong warning, and Cancel sends nothing", async ({
  context,
  page,
}) => {
  // Given the office on the online Mac's company
  await signInAsOwner(context);
  await page.goto("/");
  await page.locator('[data-company-name="up"]').click();
  await waitForEmployees(page, 3);
  const popup = page.getByRole("dialog", { name: "Dismiss employee" });

  // When the owner presses Dismiss on the working employee
  await clickEmployee(page, await employeeLabelled(page, "Busy on Up Mac"));
  await page.getByTestId("dismiss-button").click();

  // Then the pop-up warns that dismissing stops its work
  await expect(popup).toContainText(
    "It is working right now; dismissing stops it.",
  );

  // When the owner cancels
  await popup.getByRole("button", { name: "Cancel" }).click();

  // Then the pop-up closes and no order exists
  await expect(popup).toBeHidden();
  expect(await readCommands()).toHaveLength(0);
});

test("Dismiss on an idle employee opens a pop-up naming the Mac without the strong warning, and Escape sends nothing", async ({
  context,
  page,
}) => {
  // Given the office on the online Mac's company
  await signInAsOwner(context);
  await page.goto("/");
  await page.locator('[data-company-name="up"]').click();
  await waitForEmployees(page, 3);
  const popup = page.getByRole("dialog", { name: "Dismiss employee" });

  // When the owner presses Dismiss on the idle employee
  await clickEmployee(page, await employeeLabelled(page, "Kept on Up Mac"));
  await page.getByTestId("dismiss-button").click();

  // Then the pop-up names the Mac with no strong warning
  await expect(popup).toContainText(
    "still open in a Terminal window on Up Mac",
  );
  await expect(popup).not.toContainText("dismissing stops it");

  // When the owner presses Escape
  await page.keyboard.press("Escape");

  // Then the pop-up closes and no order exists
  await expect(popup).toBeHidden();
  expect(await readCommands()).toHaveLength(0);
});
