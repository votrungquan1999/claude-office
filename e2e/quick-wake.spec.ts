import { expect, test } from "@playwright/test";
import {
  clearCommands,
  readCommands,
  seedFolders,
  seedSessions,
  signInAsOwner,
  waitForEmployees,
  withE2eDb,
} from "./helpers";

test.use({ viewport: { width: 1600, height: 1200 }, hasTouch: false });

/** Seeds a sleeper and an employee waiting for an answer on an online Mac, and a sleeper on an offline Mac and on an out-of-date one. */
async function seed() {
  await withE2eDb(async (db) => {
    const now = Date.now();
    await db.collection("machines").deleteMany({});
    await db.collection("machines").insertMany([
      {
        machineId: "m-up",
        machineName: "Up Mac",
        lastSeenAt: new Date(now),
        agentVersion: "0.5.0",
      },
      {
        machineId: "m-down",
        machineName: "Down Mac",
        lastSeenAt: new Date(now - 600_000),
        agentVersion: "0.5.0",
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
    const sleeper = (machineId: string, machineName: string, path: string) => ({
      sessionId: `s-${machineId}`,
      machineId,
      machineName,
      cwd: path,
      startCwd: path,
      deskName: `Asleep on ${machineName}`,
      state: "waitingForYou" as const,
      notRunning: true as const,
      hadPrompt: true,
    });
    await seedSessions(db.collection("sessions"), [
      sleeper("m-up", "Up Mac", "/work/up"),
      {
        sessionId: "s-asks",
        machineId: "m-up",
        machineName: "Up Mac",
        cwd: "/work/up",
        startCwd: "/work/up",
        deskName: "Asks on Up Mac",
        state: "waitingForYou",
        hadPrompt: true,
      },
      sleeper("m-down", "Down Mac", "/work/down"),
      sleeper("m-old", "Old Mac", "/work/old"),
    ]);
  });
  await clearCommands();
}

test.beforeEach(seed);

test("a sleeper's Everyone row offers Wake and one click sends one wake order, while a desk waiting for an answer offers none", async ({
  context,
  page,
}) => {
  // Given the owner looking at the Up Mac's company
  await signInAsOwner(context);
  await page.goto("/");
  await page.locator('[data-company-name="up"]').click();
  await waitForEmployees(page, 2);
  const row = (name: string) =>
    page
      .getByTestId("list-everyone")
      .getByTestId("list-row")
      .filter({ hasText: name });

  // Then the sleeper's row has Wake and the one waiting for an answer has none
  await expect(
    row("Asks on Up Mac").getByRole("button", { name: "Wake" }),
  ).toHaveCount(0);

  // When the owner presses Wake on the sleeper's row
  await row("Asleep on Up Mac").getByRole("button", { name: "Wake" }).click();

  // Then exactly one wake order goes out for it
  await expect.poll(async () => (await readCommands()).length).toBe(1);
  const [order] = await readCommands();
  expect(order).toMatchObject({
    kind: "wake",
    machineId: "m-up",
    sessionId: "s-m-up",
  });
});

test("a sleeper's Needs you copy offers Wake, which stays off while its order is on its way", async ({
  context,
  page,
}) => {
  // Given the owner looking at the Up Mac's company
  await signInAsOwner(context);
  await page.goto("/");
  await page.locator('[data-company-name="up"]').click();
  await waitForEmployees(page, 2);
  const wake = page
    .getByTestId("needs-you")
    .getByTestId("needs-row")
    .filter({ hasText: "Asleep on Up Mac" })
    .getByRole("button", { name: "Wake" });

  // When the owner presses Wake on the sleeper's Needs you copy
  await wake.click();

  // Then one wake order goes out and the button is off while the Mac has not taken it
  await expect.poll(async () => (await readCommands()).length).toBe(1);
  expect((await readCommands())[0]).toMatchObject({
    kind: "wake",
    sessionId: "s-m-up",
  });
  await expect(wake).toBeDisabled();
});

test("a sleeper's Wake is off on a Mac whose agent is out of date, and sends nothing", async ({
  context,
  page,
}) => {
  // Given the owner looking at the Old Mac's company
  await signInAsOwner(context);
  await page.goto("/");
  await page.locator('[data-company-name="old"]').click();
  await waitForEmployees(page, 1);

  // Then its sleeper's Wake is there but off
  await expect(
    page
      .getByTestId("list-everyone")
      .getByTestId("list-row")
      .filter({ hasText: "Asleep on Old Mac" })
      .getByRole("button", { name: "Wake" }),
  ).toBeDisabled();
  expect(await readCommands()).toEqual([]);
});
