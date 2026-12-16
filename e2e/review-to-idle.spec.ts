import { expect, test } from "@playwright/test";
import { E2E_BASE_URL } from "./constants";
import {
  clickEmployee,
  seedFolders,
  seedOnlineMachine,
  seedSessions,
  signInAsOwner,
  waitForEmployees,
  withE2eDb,
} from "./helpers";

test.describe("moving a Review employee to Idle", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  test("from its card shows Idle on this device at once and on a phone after its next poll, with one request, while its Mac is offline", async ({
    browser,
    context,
    page,
  }) => {
    // Given a Review employee on a Mac with no sign of life, and a phone that already has the office open
    await withE2eDb(async (db) => {
      await seedFolders(db.collection("folders"), [
        { machineId: "air", path: "/Users/q/personal" },
      ]);
      await db.collection("machines").deleteMany({});
      await seedSessions(db.collection("sessions"), [
        {
          sessionId: "r1",
          machineId: "air",
          machineName: "Air",
          cwd: "/Users/q/personal",
          startCwd: "/Users/q/personal",
          state: "review",
          deskName: "Audit signup emails",
          stateSince: new Date(Date.now() - 18 * 60_000),
        },
      ]);
    });
    await signInAsOwner(context);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/office/sessions/review-seen"))
        requests.push(request.postData() ?? "");
    });
    const phoneContext = await browser.newContext({
      baseURL: E2E_BASE_URL,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    await signInAsOwner(phoneContext);
    const phone = await phoneContext.newPage();

    try {
      await phone.goto("/");
      // The Mac is offline, so the row's state word says so; its Idle button marks the Review
      const phoneIdle = phone
        .getByTestId("phone-lane-all")
        .getByTestId("list-row")
        .getByRole("button", { name: "Move to Idle" });
      await expect(phoneIdle).toBeVisible();
      await page.goto("/");
      await waitForEmployees(page, 1);
      const id = await page.evaluate(
        () => window.__officeTestHooks?.getCharacters()[0].id ?? -1,
      );
      await clickEmployee(page, id);
      const panel = page.getByTestId("details-panel");

      // When the owner presses Move to Idle on its card
      await panel.getByRole("button", { name: "Move to Idle" }).click();

      // Then this device shows it Idle at once, with one request
      const tab = page.getByTestId("company-tab");
      await expect(tab.getByLabel("0 review")).toBeVisible();
      await expect(tab.getByLabel("1 idle")).toBeVisible();
      await expect(
        panel.getByRole("button", { name: "Move to Idle" }),
      ).toHaveCount(0);
      expect(requests).toHaveLength(1);

      // And the phone shows it in Idle after its next poll
      await expect(phoneIdle).toHaveCount(0, { timeout: 15_000 });

      // And after a reload this device still shows it Idle, as every device does
      await page.reload();
      await expect(
        page.getByTestId("company-tab").getByLabel("1 idle"),
      ).toBeVisible();
    } finally {
      await withE2eDb(async (db) => {
        await seedFolders(db.collection("folders"), []);
        await db.collection("sessions").deleteMany({});
      });
      await phoneContext.close();
    }
  });

  test("puts the Review back with an alert when the server refuses the move", async ({
    context,
    page,
  }) => {
    // Given a Review employee and a server that refuses the move
    await withE2eDb(async (db) => {
      await seedFolders(db.collection("folders"), [
        { machineId: "air", path: "/Users/q/personal" },
      ]);
      await db.collection("machines").deleteMany({});
      await seedSessions(db.collection("sessions"), [
        {
          sessionId: "r1",
          machineId: "air",
          machineName: "Air",
          cwd: "/Users/q/personal",
          startCwd: "/Users/q/personal",
          state: "review",
          deskName: "Audit signup emails",
          stateSince: new Date(Date.now() - 18 * 60_000),
        },
      ]);
    });
    await signInAsOwner(context);
    await page.route("**/api/office/sessions/review-seen", (route) =>
      route.fulfill({ status: 500, body: "{}" }),
    );

    try {
      await page.goto("/");
      await waitForEmployees(page, 1);
      const id = await page.evaluate(
        () => window.__officeTestHooks?.getCharacters()[0].id ?? -1,
      );
      await clickEmployee(page, id);
      const panel = page.getByTestId("details-panel");

      // When the owner presses Move to Idle
      await panel.getByRole("button", { name: "Move to Idle" }).click();

      // Then the card says it did not go through, and the employee is in Review again
      await expect(panel.getByRole("alert")).toHaveText(
        "Could not move to Idle. Try again.",
      );
      const tab = page.getByTestId("company-tab");
      await expect(tab.getByLabel("1 review")).toBeVisible();
      await expect(tab.getByLabel("0 idle")).toBeVisible();
    } finally {
      await withE2eDb(async (db) => {
        await seedFolders(db.collection("folders"), []);
        await db.collection("sessions").deleteMany({});
      });
    }
  });
});

test.describe("moving a Waiting for you employee to Idle", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  test("from its card shows Idle at once and after a reload, and Move to Review brings Waiting for you back", async ({
    context,
    page,
  }) => {
    // Given an employee on an online Mac waiting for the owner's reply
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
          state: "waitingForYou",
          deskName: "Audit signup emails",
          stateSince: new Date(Date.now() - 18 * 60_000),
        },
      ]);
    });
    await seedOnlineMachine("air", "Air");
    await signInAsOwner(context);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/office/sessions/review-seen"))
        requests.push(request.postData() ?? "");
    });

    try {
      await page.goto("/");
      await waitForEmployees(page, 1);
      const id = await page.evaluate(
        () => window.__officeTestHooks?.getCharacters()[0].id ?? -1,
      );
      await clickEmployee(page, id);
      const panel = page.getByTestId("details-panel");
      await expect(panel.getByTestId("move-to-idle-note")).toHaveText(
        "Moving to Idle leaves its question for later. It stays in your list, in the same place.",
      );

      // When the owner presses Move to Idle on its card
      await panel.getByRole("button", { name: "Move to Idle" }).click();

      // Then it shows Idle at once, with one request, and still after a reload
      const tab = page.getByTestId("company-tab");
      await expect(tab.getByLabel("0 waiting for you")).toBeVisible();
      await expect(tab.getByLabel("1 idle")).toBeVisible();
      expect(requests).toHaveLength(1);
      await page.reload();
      await expect(
        page.getByTestId("company-tab").getByLabel("1 idle"),
      ).toBeVisible();

      // When the owner presses Move to Review on its card
      await waitForEmployees(page, 1);
      await clickEmployee(
        page,
        await page.evaluate(
          () => window.__officeTestHooks?.getCharacters()[0].id ?? -1,
        ),
      );
      await page
        .getByTestId("details-panel")
        .getByRole("button", { name: "Move to Review" })
        .click();

      // Then it is waiting for the owner again, and still after a reload
      await expect(
        page.getByTestId("company-tab").getByLabel("1 waiting for you"),
      ).toBeVisible();
      await page.reload();
      await expect(
        page.getByTestId("company-tab").getByLabel("1 waiting for you"),
      ).toBeVisible();
    } finally {
      await withE2eDb(async (db) => {
        await seedFolders(db.collection("folders"), []);
        await db.collection("sessions").deleteMany({});
        await db.collection("machines").deleteMany({});
      });
    }
  });
});

test.describe("the Idle quick action on a Waiting for you row", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  test("shows on its list row, its Needs you row and its phone row, and moves it to Idle", async ({
    browser,
    context,
    page,
  }) => {
    // Given an employee on an online Mac waiting for the owner's reply, and a phone with the office open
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
          state: "waitingForYou",
          deskName: "Audit signup emails",
          stateSince: new Date(Date.now() - 18 * 60_000),
        },
      ]);
    });
    await seedOnlineMachine("air", "Air");
    await signInAsOwner(context);
    const phoneContext = await browser.newContext({
      baseURL: E2E_BASE_URL,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    await signInAsOwner(phoneContext);
    const phone = await phoneContext.newPage();

    try {
      await phone.goto("/");
      const phoneIdle = phone
        .getByTestId("phone-lane-all")
        .getByTestId("list-row")
        .getByRole("button", { name: "Move to Idle" });
      await expect(phoneIdle).toBeVisible();
      await page.goto("/");
      await waitForEmployees(page, 1);
      await expect(
        page.getByTestId("needs-row").getByRole("button", {
          name: "Move to Idle",
        }),
      ).toBeVisible();
      const row = page.getByTestId("list-everyone").getByTestId("list-row");

      // When the owner presses Idle on its list row
      await row.getByRole("button", { name: "Move to Idle" }).click();

      // Then it is Idle here at once, and on the phone after its next poll
      const tab = page.getByTestId("company-tab");
      await expect(tab.getByLabel("0 waiting for you")).toBeVisible();
      await expect(tab.getByLabel("1 idle")).toBeVisible();
      await expect(phoneIdle).toHaveCount(0, { timeout: 15_000 });
    } finally {
      await withE2eDb(async (db) => {
        await seedFolders(db.collection("folders"), []);
        await db.collection("sessions").deleteMany({});
        await db.collection("machines").deleteMany({});
      });
      await phoneContext.close();
    }
  });
});

test.describe("moving an Idle employee to Review", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  test("has no Review quick action on its rows, and its card shows Review and Needs you at once and on a phone after its next poll, and moves it back and forth", async ({
    browser,
    context,
    page,
  }) => {
    // Given an Idle employee on a Mac that is online, and a phone that already has the office open
    await withE2eDb(async (db) => {
      await seedFolders(db.collection("folders"), [
        { machineId: "air", path: "/Users/q/personal" },
      ]);
      await db.collection("machines").deleteMany({});
      await seedSessions(db.collection("sessions"), [
        {
          sessionId: "i1",
          machineId: "air",
          machineName: "Air",
          cwd: "/Users/q/personal",
          startCwd: "/Users/q/personal",
          state: "idle",
          deskName: "Audit signup emails",
          stateSince: new Date(Date.now() - 18 * 60_000),
        },
      ]);
    });
    await seedOnlineMachine("air", "Air");
    await signInAsOwner(context);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/office/sessions/to-review"))
        requests.push(request.postData() ?? "");
    });
    const phoneContext = await browser.newContext({
      baseURL: E2E_BASE_URL,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    await signInAsOwner(phoneContext);
    const phone = await phoneContext.newPage();

    try {
      await phone.goto("/");
      const phoneRow = phone
        .getByTestId("phone-lane-all")
        .getByTestId("list-row");
      await expect(phoneRow).toBeVisible();
      await page.goto("/");
      await waitForEmployees(page, 1);
      const row = page.getByTestId("list-everyone").getByTestId("list-row");

      // Then neither its row nor its phone row offers Move to Review
      await expect(
        row.getByRole("button", { name: "Move to Review" }),
      ).toHaveCount(0);
      await expect(
        phoneRow.getByRole("button", { name: "Move to Review" }),
      ).toHaveCount(0);

      // When the owner presses Move to Review on its card
      const id = await page.evaluate(
        () => window.__officeTestHooks?.getCharacters()[0].id ?? -1,
      );
      await clickEmployee(page, id);
      const panel = page.getByTestId("details-panel");
      await panel.getByRole("button", { name: "Move to Review" }).click();

      // Then this device shows it in Review and in Needs you at once, with one request
      const tab = page.getByTestId("company-tab");
      await expect(tab.getByLabel("1 review")).toBeVisible();
      await expect(tab.getByLabel("0 idle")).toBeVisible();
      await expect(page.getByTestId("needs-row-name")).toHaveText(
        "Audit signup emails",
      );
      await expect(
        row.getByRole("button", { name: "Move to Idle" }),
      ).toBeVisible();
      expect(requests).toHaveLength(1);

      // And the phone shows it in Review after its next poll
      await expect(
        phoneRow.getByRole("button", { name: "Move to Idle" }),
      ).toBeVisible({ timeout: 15_000 });

      // When the owner moves it to Idle from its card, then to Review again
      await panel.getByRole("button", { name: "Move to Idle" }).click();
      await expect(tab.getByLabel("1 idle")).toBeVisible();
      await panel.getByRole("button", { name: "Move to Review" }).click();

      // Then it is in Review again, and still after a reload
      await expect(tab.getByLabel("1 review")).toBeVisible();
      expect(requests).toHaveLength(2);
      await page.reload();
      await expect(
        page.getByTestId("company-tab").getByLabel("1 review"),
      ).toBeVisible();
    } finally {
      await withE2eDb(async (db) => {
        await seedFolders(db.collection("folders"), []);
        await db.collection("sessions").deleteMany({});
        await db.collection("machines").deleteMany({});
      });
      await phoneContext.close();
    }
  });

  test("puts the Idle back with an alert when the server refuses the move", async ({
    context,
    page,
  }) => {
    // Given an Idle employee on an online Mac and a server that refuses the move
    await withE2eDb(async (db) => {
      await seedFolders(db.collection("folders"), [
        { machineId: "air", path: "/Users/q/personal" },
      ]);
      await seedSessions(db.collection("sessions"), [
        {
          sessionId: "i1",
          machineId: "air",
          machineName: "Air",
          cwd: "/Users/q/personal",
          startCwd: "/Users/q/personal",
          state: "idle",
          deskName: "Audit signup emails",
          stateSince: new Date(Date.now() - 18 * 60_000),
        },
      ]);
    });
    await seedOnlineMachine("air", "Air");
    await signInAsOwner(context);
    await page.route("**/api/office/sessions/to-review", (route) =>
      route.fulfill({ status: 500, body: "{}" }),
    );

    try {
      await page.goto("/");
      await waitForEmployees(page, 1);
      const id = await page.evaluate(
        () => window.__officeTestHooks?.getCharacters()[0].id ?? -1,
      );
      await clickEmployee(page, id);
      const panel = page.getByTestId("details-panel");

      // When the owner presses Move to Review
      await panel.getByRole("button", { name: "Move to Review" }).click();

      // Then the card says it did not go through, and the employee is Idle again
      await expect(panel.getByRole("alert")).toHaveText(
        "Could not move to Review. Try again.",
      );
      const tab = page.getByTestId("company-tab");
      await expect(tab.getByLabel("1 idle")).toBeVisible();
      await expect(tab.getByLabel("0 review")).toBeVisible();
    } finally {
      await withE2eDb(async (db) => {
        await seedFolders(db.collection("folders"), []);
        await db.collection("sessions").deleteMany({});
        await db.collection("machines").deleteMany({});
      });
    }
  });
});
