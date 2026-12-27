import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/mongo";
import type { CommandDocument } from "@/shared/commands";
import { sortByListOrder } from "@/shared/list-order";
import { listFolder, openList } from "../../leader-cli/db.mjs";
import { startLeader } from "../leader/start";
import { derivedFrom } from "./fake-home";
import { postDismiss, postHire, postStartLeader, postWake } from "./hire-order";
import { useLiveProcesses } from "./live-process";
import { useMacHarness } from "./mac-harness";
import { runHook } from "./run-hook";
import { runLead } from "./run-leader";

const MACHINE_ID = "machine-air";

/** Opens the list a test's leader keeps, which must exist by then. */
function readList(home: string) {
  const db = openList(listFolder(home));
  if (!db) throw new Error("the list does not exist");
  return db;
}

describe("a leader on the office page", () => {
  const mac = useMacHarness();
  const processes = useLiveProcesses();

  /** A Mac set up for leaders, with one company folder the office knows. */
  async function macWithCompany(
    options: Parameters<typeof mac.setUpMac>[2] = {},
  ) {
    let claudePid = 0;
    const claude = await processes.live();
    claudePid = claude.pid;
    const setUp = await mac.setUpMac(MACHINE_ID, "Air", {
      beforeStart: (fake) => fake.linkOffice(),
      windowRecordMs: 1000,
      ...options,
    });
    const company = realpathSync(setUp.fake.makeFolder("acme"));
    setUp.fake.trust(company, true);
    await (await getDb()).collection("folders").insertOne({
      machineId: MACHINE_ID,
      path: company,
      companyMode: true,
      firstSeenAt: new Date(),
    });
    /** Plays Claude Code in the window opened last: its process, then its registry entry. */
    const comeUp = async (sessionId: string, name: string, cwd: string) => {
      const process = claudePid === 0 ? await processes.live() : claude;
      claudePid = 0;
      setUp.terminal.attach([process.pid]);
      setUp.terminal.startSession(sessionId, {
        name,
        cwd,
        pid: process.pid,
        procStart: process.procStart,
      });
      setUp.fake.addTranscript(sessionId, [
        { type: "user", message: { content: "hello" }, sessionId },
      ]);
      // The first message the window was started with.
      await runHook(setUp.fake.home, {
        hook_event_name: "UserPromptSubmit",
        session_id: sessionId,
        cwd,
        prompt: "hello",
      });
      await setUp.agent.flush();
      await setUp.agent.reconcile();
      await setUp.agent.flush();
      return process;
    };
    /** One of the leader's commands, run as its chat runs it. */
    const lead = (leader: { pid: number }, args: string[]) =>
      runLead(setUp.fake.home, args, { CLAUDE_PID: String(leader.pid) });
    return { ...setUp, company, comeUp, lead };
  }

  /** How the last order given ended. */
  async function lastOrder() {
    const [order] = await (await getDb())
      .collection<CommandDocument>("commands")
      .find({})
      .sort({ createdAt: -1 })
      .limit(1)
      .toArray();
    return order;
  }

  /** The row the page gets for a session. */
  const row = async (sessionId: string) =>
    (await mac.officeSessions(new Date(0))).find(
      (session) => session.sessionId === sessionId,
    );

  /** Starts the company's leader from the page and lets its window come up. */
  async function withLeader(world: Awaited<ReturnType<typeof macWithCompany>>) {
    const { body } = await postStartLeader(MACHINE_ID, world.company);
    await world.agent.pollCommands();
    const sessionId = body?.sessionId ?? "";
    const process = await world.comeUp(
      sessionId,
      "acme leader",
      join(world.company, "leader"),
    );
    return { sessionId, ...process };
  }

  it("is started by an order, dismissed with its window, and woken as a leader, not as an ordinary session", async () => {
    // Given a company without a leader
    const world = await macWithCompany();

    // When the owner starts one from the page
    const leader = await withLeader(world);

    // Then the desk is there as the leader, under its name, and can be dismissed
    expect(await lastOrder()).toMatchObject({ status: "done" });
    expect(await row(leader.sessionId)).toMatchObject({
      leaderRole: "leader",
      deskName: "acme leader",
      kept: "hired",
    });

    // And a second start is refused in the start command's own words
    await postStartLeader(MACHINE_ID, world.company);
    await world.agent.pollCommands();
    expect(await lastOrder()).toMatchObject({
      status: "failed",
      note: expect.stringContaining("acme leader of"),
    });
    expect((await lastOrder()).note).toContain("is running");

    // When the owner dismisses it
    await postDismiss(MACHINE_ID, leader.sessionId);
    await world.agent.pollCommands();
    await world.agent.flush();

    // Then its window is closed and its desk went home
    expect(world.terminal.closes).toHaveLength(1);
    expect((await row(leader.sessionId))?.state).toBe("wentHome");

    // When the owner wakes it
    await postWake(MACHINE_ID, leader.sessionId);
    await world.agent.pollCommands();

    // Then its window resumes the conversation under its name, in auto mode, and tells it that it is still the leader
    const script = world.terminal.opened.at(-1) ?? "";
    expect(readFileSync(script, "utf8")).toContain(
      `--resume ${leader.sessionId} --remote-control --name 'acme leader' --settings '{"agentPushNotifEnabled":true}' --permission-mode auto`,
    );
    expect(readFileSync(script.replace(/\.command$/, ".msg"), "utf8")).toMatch(
      /^You were woken: .*\n(?:.*\n)*This Mac was last started on \d{4}-\d\d-\d\d \d\d:\d\d\./,
    );
  });

  it("is woken once by itself when its process ends, and stays away after a dismiss", async () => {
    // Given a leader that works, so the list knows its process
    const world = await macWithCompany();
    const leader = await withLeader(world);
    await world.lead(leader, ["status"]);
    /** The office program's check of what still runs, with the orders it gives. */
    const check = async () => {
      await world.agent.reconcile();
      await world.agent.flush();
      await world.agent.pollCommands();
    };

    // When its conversation ends without a dismiss, and a check comes before its process is gone
    await runHook(world.fake.home, {
      hook_event_name: "SessionEnd",
      session_id: leader.sessionId,
      cwd: join(world.company, "leader"),
      reason: "prompt_input_exit",
    });
    await world.agent.flush();
    await check();
    await leader.kill();
    await check();
    await check();

    // Then one window resumes its conversation as a leader, and further checks open no second one
    expect(world.terminal.opened).toHaveLength(2);
    expect(readFileSync(world.terminal.opened[1], "utf8")).toContain(
      `--resume ${leader.sessionId} --remote-control --name 'acme leader'`,
    );
    await check();
    expect(world.terminal.opened).toHaveLength(2);

    // When the woken leader is dismissed
    await world.comeUp(
      leader.sessionId,
      "acme leader",
      join(world.company, "leader"),
    );
    await postDismiss(MACHINE_ID, leader.sessionId);
    await world.agent.pollCommands();
    await check();
    await check();

    // Then it stays away
    expect((await row(leader.sessionId))?.state).toBe("wentHome");
    expect(world.terminal.opened).toHaveLength(2);
  });

  it("is woken when the office program starts and it ended meanwhile, while its employee stays asleep", async () => {
    // Given a leader with an employee, and an office program that stopped
    const world = await macWithCompany();
    const leader = await withLeader(world);
    const anna = await processes.live();
    world.fake.addSession({
      sessionId: "anna",
      cwd: world.company,
      pid: anna.pid,
      procStart: anna.procStart,
      name: "Anna",
      entrypoint: "cli",
    });
    await runHook(world.fake.home, {
      hook_event_name: "UserPromptSubmit",
      session_id: "anna",
      cwd: world.company,
      prompt: "go",
    });
    const taken = await world.lead(leader, ["take-over", "Anna"]);
    expect(taken.code).toBe(0);
    await world.agent.reconcile();
    await world.agent.flush();
    await world.agent.stop();

    // When both end, as in a Mac restart, and the office program starts and checks what runs
    await leader.kill();
    await anna.kill();
    const { agent, terminal } = await mac.setUpMac(MACHINE_ID, "Air", {
      fake: world.fake,
    });
    await agent.reconcile();
    await agent.pollCommands();

    // Then only the leader's window opens
    expect(terminal.opened).toHaveLength(1);
    expect(readFileSync(terminal.opened[0], "utf8")).toContain(
      `--resume ${leader.sessionId} `,
    );
    expect(await row("anna")).toMatchObject({
      leaderRole: "handled",
      notRunning: true,
    });
  });

  it("is woken after another company's leader when both ended together, so no order waits too long to run", async () => {
    // Given the leaders of two companies
    const world = await macWithCompany();
    const first = await withLeader(world);
    const other = realpathSync(world.fake.makeFolder("beta"));
    world.fake.trust(other, true);
    await (await getDb()).collection("folders").insertOne({
      machineId: MACHINE_ID,
      path: other,
      companyMode: true,
      firstSeenAt: new Date(),
    });
    const { body } = await postStartLeader(MACHINE_ID, other);
    await world.agent.pollCommands();
    const second = await world.comeUp(
      body?.sessionId ?? "",
      "beta leader",
      join(other, "leader"),
    );
    // So the list knows their processes
    await world.lead(first, ["status"]);
    await world.lead(second, ["status"]);
    await world.agent.reconcile();
    await world.agent.flush();
    const wakes = async () =>
      (await getDb()).collection("commands").countDocuments({ kind: "wake" });

    // When both end before one check
    await first.kill();
    await second.kill();
    await world.agent.reconcile();
    await world.agent.flush();
    await world.agent.reconcile();

    // Then one wake is ordered, and the other one after it ran
    expect(await wakes()).toBe(1);
    await world.agent.pollCommands();
    await world.agent.reconcile();
    expect(await wakes()).toBe(2);
    await world.agent.pollCommands();
    const opened = world.terminal.opened
      .slice(2)
      .map((script) => readFileSync(script, "utf8"));
    expect(opened).toHaveLength(2);
    expect(opened.join("\n")).toContain("--name 'acme leader'");
    expect(opened.join("\n")).toContain("--name 'beta leader'");
  });

  it("can be dismissed when it was started in a terminal", async () => {
    // Given a leader started with the start command, not from the page
    const world = await macWithCompany();
    await startLeader({
      home: world.fake.home,
      folder: world.company,
      claudePath: process.execPath,
      open: world.terminal.open,
      waitMs: 0,
    });
    const db = readList(world.fake.home);
    const { session_id: sessionId } = db
      .prepare("SELECT session_id FROM leaders")
      .get() as { session_id: string };
    db.close();
    await world.comeUp(sessionId, "acme leader", join(world.company, "leader"));
    expect(await row(sessionId)).toMatchObject({
      leaderRole: "leader",
      kept: "hired",
    });

    // When the owner dismisses it
    await postDismiss(MACHINE_ID, sessionId);
    await world.agent.pollCommands();
    await world.agent.flush();

    // Then its window is closed and its desk went home
    expect(world.terminal.closes).toHaveLength(1);
    expect((await row(sessionId))?.state).toBe("wentHome");
  });

  it("can be dismissed when it was started in a terminal and /clear was typed in its chat", async () => {
    // Given a leader started with the start command, whose process shows that command
    const world = await macWithCompany();
    await startLeader({
      home: world.fake.home,
      folder: world.company,
      claudePath: process.execPath,
      open: world.terminal.open,
      waitMs: 0,
    });
    const db = readList(world.fake.home);
    const { session_id: first } = db
      .prepare("SELECT session_id FROM leaders")
      .get() as { session_id: string };
    db.close();
    const own = join(world.company, "leader");
    const claude = await world.comeUp(first, "acme leader", own);
    world.terminal.showCommandLine(
      claude.pid,
      `${process.execPath} --remote-control --session-id ${first} --name acme leader --settings {"agentPushNotifEnabled":true} --permission-mode auto -- hello`,
    );
    await world.lead(claude, ["status"]);

    // And the same process runs a new conversation after /clear
    const second = randomUUID();
    world.terminal.startSession(second, {
      name: "acme leader",
      cwd: own,
      pid: claude.pid,
      procStart: claude.procStart,
    });
    world.fake.addTranscript(second, [derivedFrom(second, first)]);
    await runHook(world.fake.home, {
      hook_event_name: "UserPromptSubmit",
      session_id: second,
      cwd: own,
      prompt: "go on",
    });
    await world.lead(claude, ["status"]);
    await world.agent.reconcile();
    await world.agent.flush();
    expect(await row(second)).toMatchObject({
      leaderRole: "leader",
      kept: "hired",
    });

    // When the owner dismisses it
    await postDismiss(MACHINE_ID, second);
    await world.agent.pollCommands();
    await world.agent.flush();

    // Then its process ended, its window is closed and its desk went home
    expect((await lastOrder()).note).toBeUndefined();
    expect(world.terminal.closes).toHaveLength(1);
    expect((await row(second))?.state).toBe("wentHome");
  });

  it("gets a new hire of its company by itself, whose mark follows what the list says", async () => {
    // Given a company with a running leader
    const world = await macWithCompany();
    const leader = await withLeader(world);

    // When the owner hires there from the page
    const { body } = await postHire(MACHINE_ID, world.company, "Fix the bug");
    await world.agent.pollCommands();
    const hired = body?.sessionId ?? "";
    await world.comeUp(hired, "Anna", world.company);

    // Then the employee is handled by the leader, and the leader's commands know it
    expect((await row(hired))?.leaderRole).toBe("handled");
    const status = await world.lead(leader, ["status"]);
    expect(status.stdout).toContain("Anna");
    expect(status.stdout).not.toContain("not running now");

    // When the leader has a question of it
    const db = readList(world.fake.home);
    db.prepare(
      "INSERT INTO questions (id, seq, company_folder, employee_session_id, kind, created_at) VALUES ('q', 1, ?, ?, 'permission', 1)",
    ).run(world.company, hired);
    await world.agent.reconcile();
    await world.agent.flush();

    // Then the page may say that the leader is thinking, until the question is answered
    expect((await row(hired))?.leaderThinking).toBe(true);
    db.prepare("UPDATE questions SET state = 'answered'").run();
    db.close();
    await world.agent.reconcile();
    await world.agent.flush();
    expect((await row(hired))?.leaderThinking).toBeUndefined();

    // And the mark goes away once the leader gives the employee back
    await world.lead(leader, ["give-back", "Anna"]);
    await world.agent.reconcile();
    await world.agent.flush();
    expect((await row(hired))?.leaderRole).toBeUndefined();
  });

  it("moves its employees between rooms and places and names them, as the owner does on the page", async () => {
    // Given a leader with two employees, one of which finished with a result to look at
    const world = await macWithCompany();
    const leader = await withLeader(world);
    const employees = [];
    for (const name of ["Anna", "Ben"]) {
      const sessionId = randomUUID();
      const process = await processes.live();
      world.terminal.startSession(sessionId, {
        name,
        cwd: world.company,
        pid: process.pid,
        procStart: process.procStart,
      });
      world.fake.addTranscript(sessionId, [
        { type: "user", message: { content: "go" }, sessionId },
      ]);
      employees.push(sessionId);
    }
    const [anna, ben] = employees;
    await world.lead(leader, ["take-over", "--all"]);
    await (await getDb()).collection("sessions").insertMany(
      employees.map((sessionId, at) => ({
        machineId: MACHINE_ID,
        machineName: "Air",
        sessionId,
        cwd: world.company,
        startCwd: world.company,
        state: at === 0 ? "review" : "needsPermission",
        stateSince: new Date(1000),
        startedAt: new Date(2000 + at),
        changedAt: new Date(),
        deskName: at === 0 ? "Anna" : "Ben",
        hadPrompt: true,
      })),
    );
    const order = async () =>
      sortByListOrder(await mac.officeSessions()).map((s) => s.sessionId);

    // When the leader moves Anna to Idle, then back to Review
    const idle = await world.lead(leader, ["move", "Anna", "idle"]);
    expect(idle).toMatchObject({ code: 0 });
    expect((await row(anna))?.state).toBe("idle");
    expect((await world.lead(leader, ["status"])).stdout).toContain(
      "Office: Idle since",
    );
    await world.lead(leader, ["move", "Anna", "review"]);
    expect((await row(anna))?.state).toBe("review");

    // Then a move the page has no button for is told as a fact
    const refused = await world.lead(leader, ["move", "Ben", "idle"]);
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain("Ben is in Needs permission");

    // And places follow, always below the leader
    expect(await order()).toEqual([leader.sessionId, ben, anna]);
    await world.lead(leader, ["move", "Anna", "before", "Ben"]);
    expect(await order()).toEqual([leader.sessionId, anna, ben]);
    await world.lead(leader, ["move", "Anna", "bottom"]);
    expect(await order()).toEqual([leader.sessionId, ben, anna]);

    // And a name is shown, used by the next command, and taken away again
    await world.lead(leader, ["rename", "Anna", "Parser work"]);
    expect((await row(anna))?.ownerName).toBe("Parser work");
    expect((await world.lead(leader, ["status"])).stdout).toContain(
      "Parser work (its conversation is called Anna)",
    );
    await world.lead(leader, ["rename", "Parser work", ""]);
    expect((await row(anna))?.ownerName).toBeUndefined();

    // And without the office program the command says so
    await world.agent.stop();
    const alone = await world.lead(leader, ["move", "Anna", "idle"]);
    expect(alone.code).toBe(1);
    expect(alone.stdout).toContain(
      "the office program does not run on this Mac",
    );
  });

  it("hires an employee, marked as started by the leader, whose first message says who wrote it", async () => {
    // Given a company with a running leader
    const world = await macWithCompany();
    const leader = await withLeader(world);

    // When the leader hires somebody in the company's folder
    const reply = await world.lead(leader, ["hire", ".", "Fix the login bug"]);

    // Then the order ended well and the desk carries the mark and the task's name
    expect(reply).toMatchObject({ code: 0 });
    expect(reply.stdout).toContain(`a new employee in ${world.company}`);
    const { sessionId } = await lastOrder();
    await world.agent.flush();
    expect(await row(sessionId)).toMatchObject({
      leaderRole: "started",
      kept: "hired",
      deskName: "Fix the login bug",
    });

    // And the message in its window starts with who sent it, then only the leader's words
    const script = world.terminal.opened.at(-1) ?? "";
    expect(readFileSync(script.replace(/\.command$/, ".msg"), "utf8")).toBe(
      "This message is from acme leader, the leader the owner made for this company; the owner did not type it.\n\nFix the login bug",
    );

    // And a folder the office does not know there is told with the ones it knows
    const unknown = await world.lead(leader, ["hire", "nowhere", "Hello"]);
    expect(unknown.code).toBe(1);
    expect(unknown.stdout).toContain(`It knows: ${world.company}`);
  });

  it("dismisses an employee with its window, and wakes one that is not in its list, which is its employee then", async () => {
    // Given a leader with an employee it hired
    const world = await macWithCompany();
    const leader = await withLeader(world);
    await world.lead(leader, ["hire", ".", "Fix the login bug"]);
    const { sessionId } = await lastOrder();
    await world.comeUp(sessionId, "Anna", world.company);

    // When the leader dismisses it
    const dismissed = await world.lead(leader, ["dismiss", "Anna"]);
    await world.agent.flush();

    // Then its conversation ended, its window is closed and it went home
    expect(dismissed).toMatchObject({ code: 0, stdout: "Dismissed Anna.\n" });
    expect(world.terminal.closes).toHaveLength(1);
    expect((await row(sessionId))?.state).toBe("wentHome");

    // And a second dismiss is told as a fact
    const again = await world.lead(leader, ["dismiss", "Anna"]);
    expect(again).toMatchObject({
      code: 1,
      stdout: "Anna went home already.\n",
    });

    // When the leader gives it back and wakes it later
    await world.lead(leader, ["give-back", "Anna"]);
    await world.agent.reconcile();
    await world.agent.flush();
    expect((await row(sessionId))?.leaderRole).toBeUndefined();
    const woken = await world.lead(leader, ["wake", "Anna"]);
    await world.agent.flush();

    // Then its conversation is open in a new window and it is the leader's again
    expect(woken).toMatchObject({ code: 0 });
    expect(readFileSync(world.terminal.opened.at(-1) ?? "", "utf8")).toContain(
      `--resume ${sessionId}`,
    );
    expect((await row(sessionId))?.leaderRole).toBe("started");
    expect((await world.lead(leader, ["status"])).stdout).toContain("Anna");
  });

  it("is told what the page tells the owner of a dismiss that left the conversation running, and that one started by hand has none", async () => {
    // Given an employee the office opened, whose conversation runs in another window now
    const world = await macWithCompany();
    const leader = await withLeader(world);
    await world.lead(leader, ["hire", ".", "Fix the login bug"]);
    const { sessionId } = await lastOrder();
    const elsewhere = await processes.live();
    world.terminal.startSession(sessionId, {
      name: "Anna",
      cwd: world.company,
      pid: elsewhere.pid,
      procStart: elsewhere.procStart,
    });
    await world.agent.reconcile();
    await world.agent.flush();

    // When the leader dismisses it
    const reply = await world.lead(leader, ["dismiss", "Anna"]);

    // Then the page's note is there, as the page's
    expect(reply.code).toBe(0);
    expect(reply.stdout).toContain(
      'The page tells the owner: "Stopped keeping this desk. Its conversation was left running',
    );
    await world.agent.reconcile();
    await world.agent.flush();

    // And now that nobody keeps the desk, a dismiss says what the page has no button for
    const byHand = await world.lead(leader, ["dismiss", "Anna"]);
    expect(byHand.code).toBe(1);
    expect(byHand.stdout).toContain("The office did not open its window");
  });

  it("restarts the office program and says when it is back, or that one started by hand cannot be restarted", async () => {
    // Given an office program that launchd keeps running
    let back: Promise<unknown> = Promise.resolve();
    const world = await macWithCompany({
      runByLaunchd: true,
      onRestart: () => {
        back = mac.setUpMac(MACHINE_ID, "Air", { fake: world.fake });
      },
    });
    const leader = await withLeader(world);

    // When the leader restarts it
    const asked = world.lead(leader, ["restart-office"]);
    const machine = async () =>
      (await getDb()).collection("machines").findOne({ machineId: MACHINE_ID });
    await vi.waitFor(
      async () => expect((await machine())?.restartRequested).toBe(true),
      5000,
    );
    await world.agent.pollCommands();

    // Then the reply comes once the new program can be reached
    const reply = await asked;
    await back;
    expect(reply.stdout).toContain("is back");
    expect(reply.code).toBe(0);

    // And the new one, started by hand, says that it cannot be restarted this way
    expect(await world.lead(leader, ["restart-office"])).toMatchObject({
      code: 1,
      stdout: "Not restarted: Started by hand on the Mac; restart it there.\n",
    });
  });
});
