import { randomUUID } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listFolder, openList } from "../../leader-cli/db.mjs";
import { isShownEntry as leaderShows } from "../../leader-cli/sessions.mjs";
import { startLeader } from "../leader/start";
import { isShownEntry as officeShows } from "../registry";
import { derivedFrom, type FakeHome, makeFakeHome } from "./fake-home";
import { createFakeTerminal } from "./fake-terminal";
import { useLiveProcesses } from "./live-process";
import { runLead } from "./run-leader";

/** Opens the list a test's leader keeps, which must exist by then. */
function readList(home: string) {
  const db = openList(listFolder(home));
  if (!db) throw new Error("the list does not exist");
  return db;
}

const homes: FakeHome[] = [];
afterEach(() => {
  for (const fake of homes.splice(0)) fake.remove();
});

describe("handing employees to the leader and taking them back", () => {
  const processes = useLiveProcesses();

  /** A fake Mac with a company whose leader runs, and helpers to add running sessions and to run `lead` as the leader. */
  async function world() {
    const fake = makeFakeHome("machine-members");
    homes.push(fake);
    const terminal = createFakeTerminal(fake);
    const company = realpathSync(fake.makeFolder("acme"));
    fake.trust(company, true);
    fake.linkOffice();
    const claudePath = join(fake.home, "bin-claude");
    writeFileSync(claudePath, "#!/bin/sh\n", { mode: 0o755 });
    const claude = await processes.live();
    const open = async (script: string) => {
      await terminal.open(script);
      terminal.attach([claude.pid]);
    };
    await startLeader({ home: fake.home, folder: company, open, claudePath });
    const db = readList(fake.home);
    const leader = db.prepare("SELECT * FROM leaders").get() as {
      session_id: string;
    };
    fake.addSession({
      sessionId: leader.session_id,
      cwd: join(company, "leader"),
      pid: claude.pid,
      procStart: claude.procStart,
      name: "acme leader",
    });

    /** A running session in a folder, as Claude Code lists it. */
    const addSession = async (
      name: string,
      folder = company,
      extra: {
        status?: "idle" | "busy" | "waiting";
        bridgeSessionId?: string;
      } = {},
    ) => {
      const process = await processes.live();
      const sessionId = randomUUID();
      fake.addSession({
        sessionId,
        cwd: folder,
        pid: process.pid,
        procStart: process.procStart,
        name,
        entrypoint: "cli",
        ...extra,
      });
      return { sessionId, ...process };
    };
    const lead = (args: string[], env: Record<string, string> = {}) =>
      runLead(
        fake.home,
        args,
        { CLAUDE_PID: String(claude.pid), ...env },
        join(company, "leader"),
      );
    return { fake, db, company, claude, addSession, lead };
  }

  it("takes over a running employee by name, whatever its capitals and accents", async () => {
    // Given a company with a running leader and a running session named "Bùi Vân"
    const { db, addSession, lead } = await world();
    const employee = await addSession("Bùi Vân", undefined, {
      bridgeSessionId: "session_bui1",
    });

    // When the leader takes it over as "bui van"
    const result = await lead(["take-over", "bui van"]);

    // Then the reply says who joined, with its link
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Bùi Vân");
    expect(result.stdout).toContain("https://claude.ai/code/session_bui1");

    // And the list holds it as the company's employee, with its process and name
    expect(
      db
        .prepare(
          "SELECT session_id, pid, proc_start, name, state FROM employees",
        )
        .all(),
    ).toEqual([
      {
        session_id: employee.sessionId,
        pid: employee.pid,
        proc_start: employee.procStart,
        name: "Bùi Vân",
        state: "member",
      },
    ]);

    // And the log says who was taken over
    expect(
      db.prepare("SELECT detail FROM log WHERE kind = 'take-over'").all(),
    ).toEqual([{ detail: JSON.stringify({ employee: employee.sessionId }) }]);
    db.close();
  });

  it("reads a name of several words without quotes as one name", async () => {
    // Given one session whose name is the first word of another's
    const { db, addSession, lead } = await world();
    await addSession("Bo");
    const wanted = await addSession("Bo Li");

    // When the leader types the longer name without quotes, to take over and to give back
    await lead(["take-over", "Bo", "Li"]);
    await lead(["take-over", "Bo"]);
    const back = await lead(["give-back", "Bo", "Li"]);

    // Then each command means that very session
    expect(back.stdout).toContain("Gave Bo Li back");
    expect(
      db
        .prepare("SELECT session_id FROM employees WHERE state = 'given_back'")
        .all(),
    ).toEqual([{ session_id: wanted.sessionId }]);
    db.close();
  });

  it("asks for a name and changes nobody when none is given, also when there is only one it could mean", async () => {
    // Given one running session that is not an employee yet
    const { db, addSession, lead } = await world();
    await addSession("Ann");

    // When the leader names nobody, before and after that session is taken over
    const take = await lead(["take-over"]);
    const taken = db.prepare("SELECT COUNT(*) n FROM employees").get();
    await lead(["take-over", "Ann"]);
    const back = await lead(["give-back", " "]);

    // Then both are refused with the command's usage and nothing changed
    expect(take.code).toBe(1);
    expect(take.stdout).toContain("take-over <name | link | id>");
    expect(taken).toEqual({ n: 0 });
    expect(back.code).toBe(1);
    expect(back.stdout).toContain("give-back <name | link | id>");
    expect(db.prepare("SELECT state FROM employees").all()).toEqual([
      { state: "member" },
    ]);
    db.close();
  });

  it("never counts a session whose folder is not known as one of the company", async () => {
    // Given a session whose entry has no folder, while the leader's command runs inside the company
    const { fake, db, addSession, lead } = await world();
    const lost = await addSession("Lost");
    fake.updateSession(lost.sessionId, { cwd: undefined });

    // When the leader takes it over by name and with everyone
    const byName = await lead(["take-over", "Lost"]);
    await lead(["take-over", "--all"]);

    // Then it is refused and nobody joined
    expect(byName.code).toBe(1);
    expect(byName.stdout).toContain("an unknown folder");
    expect(db.prepare("SELECT COUNT(*) n FROM employees").get()).toEqual({
      n: 0,
    });
    db.close();
  });

  it("refuses a name that fits nobody or two sessions, a session of another company or another folder, and a caller that is no leader, and takes nobody", async () => {
    // Given a company with two sessions of the same name, a sibling folder that shares its prefix and a session on another company's list
    const { fake, db, addSession, lead } = await world();
    await addSession("Twin");
    await addSession("Twin");
    await addSession("Ann");
    const sibling = realpathSync(fake.makeFolder("acme2"));
    await addSession("Outsider", sibling);
    const other = await addSession("Other's");
    db.prepare(
      "INSERT INTO employees (company_folder, session_id, taken_at) VALUES ('/work/other', ?, 1)",
    ).run(other.sessionId);

    // When the leader asks for names that cannot be taken
    const nobody = await lead(["take-over", "Zed"]);
    const two = await lead(["take-over", "twin"]);
    const outside = await lead(["take-over", "Outsider"]);
    const another = await lead(["take-over", "Other's"]);
    const stranger = await runLead(fake.home, ["take-over", "Ann"], {
      CLAUDE_PID: "1",
    });

    // Then each is refused in a sentence that names what is wrong, and nobody is added
    expect(nobody.code).toBe(1);
    expect(nobody.stdout).toContain("No running session matches");
    expect(nobody.stdout).toContain("Ann");
    expect(two.code).toBe(1);
    expect(two.stdout.match(/- Twin/g)).toHaveLength(2);
    expect(outside.code).toBe(1);
    expect(outside.stdout).toContain(`works in ${sibling}`);
    expect(another.code).toBe(1);
    expect(another.stdout).toContain("/work/other");
    expect(stranger.code).toBe(1);
    expect(stranger.stdout).toContain("not a leader");
    expect(db.prepare("SELECT company_folder FROM employees").all()).toEqual([
      { company_folder: "/work/other" },
    ]);
    db.close();
  });

  it("says so when it does not know the folder of a session or employee whose name fits several", async () => {
    // Given two sessions of one name, one without a recorded folder, and two employees of one name without one
    const { fake, db, company, addSession, lead } = await world();
    await addSession("Twin");
    const lost = await addSession("Twin");
    fake.updateSession(lost.sessionId, { cwd: undefined });
    for (const id of ["pair-1", "pair-2"]) {
      db.prepare(
        "INSERT INTO employees (company_folder, session_id, name, taken_at) VALUES (?, ?, 'Pair', 1)",
      ).run(company, id);
    }

    // When the leader names them
    const taken = await lead(["take-over", "Twin"]);
    const back = await lead(["give-back", "Pair"]);

    // Then each list says that the folder is unknown
    expect(taken.stdout).toContain(`- Twin (${company}, started`);
    expect(taken.stdout).toContain("- Twin (an unknown folder, started");
    expect(
      back.stdout.match(/- Pair \(an unknown folder, id pair-/g),
    ).toHaveLength(2);
    db.close();
  });

  it("takes one of two employees of the same name by the start of its id, and gives back one alone", async () => {
    // Given two employees of the company named Twin, and one more Twin in another folder
    const { fake, db, company, addSession, lead } = await world();
    const first = await addSession("Twin", undefined, {
      bridgeSessionId: "session_twin1",
    });
    const second = await addSession("Twin", undefined, {
      bridgeSessionId: "session_twin2",
    });
    const sibling = realpathSync(fake.makeFolder("acme2"));
    await addSession("Twin", sibling);

    // When the leader names Twin
    const named = await lead(["take-over", "Twin"]);

    // Then both are listed with their short id and link, and nobody is taken
    expect(named.code).toBe(1);
    expect(named.stdout).toContain(`- Twin (${company}, started `);
    for (const one of [first, second]) {
      expect(named.stdout).toContain(`id ${one.sessionId.slice(0, 8)}`);
    }
    expect(named.stdout).toContain("https://claude.ai/code/session_twin1");
    expect(named.stdout).toContain("https://claude.ai/code/session_twin2");
    expect(named.stdout).not.toContain("acme2");
    expect(db.prepare("SELECT 1 FROM employees").all()).toEqual([]);

    // When it takes each by the start of its id
    const one = await lead(["take-over", first.sessionId.slice(0, 8)]);
    const two = await lead(["take-over", second.sessionId.slice(0, 12)]);

    // Then each joins alone
    expect(one.code).toBe(0);
    expect(two.code).toBe(0);
    expect(
      db.prepare("SELECT session_id FROM employees ORDER BY id").all(),
    ).toEqual([
      { session_id: first.sessionId },
      { session_id: second.sessionId },
    ]);

    // When it gives back by the name
    const back = await lead(["give-back", "Twin"]);

    // Then both are listed with their id and link, and nobody is given back
    expect(back.code).toBe(1);
    expect(back.stdout).toContain(`id ${first.sessionId.slice(0, 8)}`);
    expect(back.stdout).toContain("https://claude.ai/code/session_twin2");

    // When it gives one back by the start of its id
    const alone = await lead(["give-back", second.sessionId.slice(0, 8)]);

    // Then only that one goes back
    expect(alone.code).toBe(0);
    expect(
      db
        .prepare("SELECT session_id FROM employees WHERE state = 'member'")
        .all(),
    ).toEqual([{ session_id: first.sessionId }]);
    db.close();
  });

  it("takes the only session of a name that is inside the company although another of that name works elsewhere", async () => {
    // Given a "Main" inside the company and one in a sibling folder
    const { fake, db, addSession, lead } = await world();
    const inside = await addSession("Main");
    const sibling = realpathSync(fake.makeFolder("acme2"));
    await addSession("Main", sibling);

    // When the leader takes Main over
    const result = await lead(["take-over", "Main"]);

    // Then the one inside joins
    expect(result.code).toBe(0);
    expect(db.prepare("SELECT session_id FROM employees").all()).toEqual([
      { session_id: inside.sessionId },
    ]);
    db.close();
  });

  it("does not take a session inside the company whose name only contains the name of one that works elsewhere", async () => {
    // Given "Main" in a sibling folder and "Maintenance" inside the company
    const { fake, db, addSession, lead } = await world();
    const sibling = realpathSync(fake.makeFolder("acme2"));
    await addSession("Main", sibling);
    await addSession("Maintenance");

    // When the leader takes Main over
    const result = await lead(["take-over", "Main"]);

    // Then it says where Main works and nobody joins
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("Main works in");
    expect(db.prepare("SELECT 1 FROM employees").all()).toEqual([]);
    db.close();
  });

  it("takes nobody by the start of an id that fits two sessions or is under four characters", async () => {
    // Given two sessions whose ids begin alike
    const { fake, db, addSession, lead } = await world();
    const first = await addSession("Ann");
    const second = await addSession("Bob");
    fake.updateSession(first.sessionId, { sessionId: "abcd1111-0000" });
    fake.updateSession(second.sessionId, { sessionId: "abcd2222-0000" });

    // When the leader names the shared start, and the first three characters
    const shared = await lead(["take-over", "abcd"]);
    const short = await lead(["take-over", "abc"]);

    // Then neither takes anybody
    expect(shared.code).toBe(1);
    expect(shared.stdout).toContain("fits several");
    expect(short.code).toBe(1);
    expect(db.prepare("SELECT 1 FROM employees").all()).toEqual([]);
    db.close();
  });

  it.each([
    ["Đức", "duc"],
    ["Łukasz", "lukasz"],
    ["Søren", "soren"],
    ["Æther", "aether"],
  ])("finds %s when the leader writes %s", async (name, typed) => {
    // Given a running session whose name has a letter that does not decompose
    const { db, addSession, lead } = await world();
    const employee = await addSession(name);

    // When the leader takes it over by the plain spelling
    const result = await lead(["take-over", typed]);

    // Then it joins
    expect(result.code).toBe(0);
    expect(db.prepare("SELECT session_id FROM employees").all()).toEqual([
      { session_id: employee.sessionId },
    ]);
    db.close();
  });

  it("says so when the session is already the company's employee, and says that an open prompt stays the owner's when it waits at one", async () => {
    // Given a session that waits at a prompt
    const { db, addSession, lead } = await world();
    await addSession("Waiter", undefined, { status: "waiting" });

    // When the leader takes it over twice
    const first = await lead(["take-over", "Waiter"]);
    const second = await lead(["take-over", "Waiter"]);

    // Then the first reply warns about the prompt and the second changes nothing
    expect(first.stdout).toContain("that prompt stays the owner's");
    expect(second.stdout).toContain("already an employee");
    expect(db.prepare("SELECT COUNT(*) n FROM employees").get()).toEqual({
      n: 1,
    });
    db.close();
  });

  it("takes over every running employee of the company at once, but not the leader, a print run, an Agent SDK program, another company's employees, other folders or the leader of a folder inside", async () => {
    // Given running sessions of every kind around one company
    const { fake, db, company, addSession, lead } = await world();
    const ann = await addSession("Ann");
    const deep = await addSession(
      "Deep",
      realpathSync(fake.makeFolder("acme/app/deep")),
    );
    const printer = await processes.live(["-p", "setInterval(() => {}, 1e6)"]);
    fake.addSession({
      sessionId: "print-run",
      cwd: company,
      pid: printer.pid,
      procStart: printer.procStart,
      name: "Print run",
      entrypoint: "cli",
    });
    const sdk = await processes.live();
    fake.addSession({
      sessionId: "sdk-run",
      cwd: company,
      pid: sdk.pid,
      procStart: sdk.procStart,
      name: "Sdk run",
      entrypoint: "sdk-ts",
    });
    const taken = await addSession("Taken elsewhere");
    db.prepare(
      "INSERT INTO employees (company_folder, session_id, taken_at) VALUES ('/work/other', ?, 1)",
    ).run(taken.sessionId);
    await addSession("Elsewhere", realpathSync(fake.makeFolder("elsewhere")));
    const inner = await addSession(
      "web leader",
      realpathSync(fake.makeFolder("acme/web")),
    );
    db.prepare(
      "INSERT INTO leaders (id, company_folder, session_id, name, state, started_at) VALUES ('inner', ?, ?, 'web leader', 'active', 1)",
    ).run(join(company, "web"), inner.sessionId);

    // When the leader takes everyone over
    const result = await lead(["take-over", "--all"]);

    // Then only the two employees join
    expect(result.code).toBe(0);
    expect(
      db
        .prepare(
          "SELECT session_id FROM employees WHERE company_folder = ? ORDER BY name",
        )
        .all(company),
    ).toEqual([{ session_id: ann.sessionId }, { session_id: deep.sessionId }]);

    // And the reply lists them, names who was left out and why, and says that sleeping employees are not included
    expect(result.stdout).toContain("Ann");
    expect(result.stdout).toContain("Deep");
    expect(result.stdout).toContain("Taken elsewhere");
    expect(result.stdout).toContain("web leader");
    expect(result.stdout).toContain("sleeping employees are not included");
    expect(result.stdout).not.toContain("Print run");
    db.close();
  });

  it("keeps an employee and the leader through /clear: the same process with a new conversation stays theirs, and the leader is never taken for an employee", async () => {
    // Given an employee and the leader, both taken before the owner types /clear in each window
    const { fake, db, claude, addSession, lead } = await world();
    const ann = await addSession("Ann");
    await lead(["take-over", "Ann"]);
    const leaderBefore = (
      db.prepare("SELECT session_id FROM leaders").get() as {
        session_id: string;
      }
    ).session_id;
    fake.addTranscript("ann-after-clear", [
      derivedFrom("ann-after-clear", ann.sessionId),
    ]);
    fake.addTranscript("leader-after-clear", [
      derivedFrom("leader-after-clear", leaderBefore),
    ]);
    fake.updateSession(ann.sessionId, { sessionId: "ann-after-clear" });
    fake.updateSession(leaderBefore, { sessionId: "leader-after-clear" });

    // When the leader asks to take everyone over
    const result = await lead(["take-over", "--all"]);

    // Then the rows follow the new conversations and nobody new joins
    expect(result.code).toBe(0);
    expect(db.prepare("SELECT session_id, pid FROM employees").all()).toEqual([
      { session_id: "ann-after-clear", pid: ann.pid },
    ]);
    expect(db.prepare("SELECT session_id, pid FROM leaders").all()).toEqual([
      { session_id: "leader-after-clear", pid: claude.pid },
    ]);
    expect(result.stdout).toContain("Nobody new joined");
    db.close();
  });

  it("keeps an employee through two /clear in a row, when nobody looked in between", async () => {
    // Given an employee whose owner typed /clear twice, each time in a new conversation
    const { fake, db, addSession, lead } = await world();
    const ann = await addSession("Ann");
    await lead(["take-over", "Ann"]);
    fake.addTranscript("first-clear", [
      derivedFrom("first-clear", ann.sessionId),
    ]);
    fake.addTranscript("second-clear", [
      derivedFrom("second-clear", "first-clear"),
    ]);
    fake.updateSession(ann.sessionId, { sessionId: "second-clear" });

    // When the leader runs any command
    await lead(["take-over", "nobody-here"]);

    // Then the row follows to the last conversation
    expect(db.prepare("SELECT session_id FROM employees").all()).toEqual([
      { session_id: "second-clear" },
    ]);
    db.close();
  });

  it("does not move an employee's row to an older conversation that the owner opened in its window", async () => {
    // Given an employee whose window now shows a conversation older than its last record
    const { fake, db, company, addSession, lead } = await world();
    const ann = await addSession("Ann");
    await lead(["take-over", "Ann"]);
    fake.addTranscript(ann.sessionId, [
      { type: "user", timestamp: "2026-12-25T10:00:00.000Z" },
      { type: "assistant", timestamp: "2026-12-25T10:30:00.000Z" },
    ]);
    fake.addTranscript("older-conversation", [
      { type: "user", timestamp: "2026-12-24T09:00:00.000Z" },
    ]);
    fake.updateSession(ann.sessionId, { sessionId: "older-conversation" });

    // When the leader runs any command
    await lead(["take-over", "nobody-here"]);

    // Then the row stays on the conversation that was handed over
    expect(db.prepare("SELECT session_id FROM employees").all()).toEqual([
      { session_id: ann.sessionId },
    ]);

    // And when that conversation is opened in another window, the row gets that window's process
    const elsewhere = await processes.live();
    fake.addSession({
      sessionId: ann.sessionId,
      cwd: company,
      pid: elsewhere.pid,
      procStart: elsewhere.procStart,
      name: "Ann",
      entrypoint: "cli",
    });
    await lead(["take-over", "nobody-here"]);
    expect(db.prepare("SELECT session_id, pid FROM employees").all()).toEqual([
      { session_id: ann.sessionId, pid: elsewhere.pid },
    ]);
    db.close();
  });

  it("does not move an employee's row to a newer conversation that the owner opened in its window", async () => {
    // Given an employee whose window now shows a conversation that began after its last record
    const { fake, db, addSession, lead } = await world();
    const ann = await addSession("Ann");
    await lead(["take-over", "Ann"]);
    fake.addTranscript(ann.sessionId, [
      { type: "user", timestamp: "2026-12-25T10:00:00.000Z" },
    ]);
    fake.addTranscript("newer-conversation", [
      { type: "user", timestamp: "2026-12-25T11:00:00.000Z" },
    ]);
    fake.updateSession(ann.sessionId, { sessionId: "newer-conversation" });

    // When the leader runs any command
    await lead(["take-over", "nobody-here"]);

    // Then the row stays on the conversation that was handed over
    expect(db.prepare("SELECT session_id FROM employees").all()).toEqual([
      { session_id: ann.sessionId },
    ]);
    db.close();
  });

  it.each<[string, (oldId: string) => Array<object | string> | undefined]>([
    ["has no file yet", () => undefined],
    ["cannot be read", () => ['{"type":"derived-from","v":1,"sess']],
    [
      "came from the employee's in another way than /clear",
      (oldId) => [derivedFrom("other", oldId, "fork")],
    ],
    [
      "only holds the copied note of a conversation that did come from /clear",
      (oldId) => [derivedFrom("copied-from", oldId)],
    ],
    [
      "came through /clear from a conversation that is not the employee's",
      () => [derivedFrom("other", "a-stranger")],
    ],
  ])(
    "does not move an employee's row to a conversation that %s",
    async (_name, records) => {
      // Given an employee whose window now shows another conversation
      const { fake, db, addSession, lead } = await world();
      const ann = await addSession("Ann");
      await lead(["take-over", "Ann"]);
      const other = records(ann.sessionId);
      if (other) fake.addTranscript("other", other);
      fake.updateSession(ann.sessionId, { sessionId: "other" });

      // When the leader runs any command
      await lead(["take-over", "nobody-here"]);

      // Then the row stays on the conversation that was handed over
      expect(db.prepare("SELECT session_id FROM employees").all()).toEqual([
        { session_id: ann.sessionId },
      ]);
      db.close();
    },
  );

  it("follows an employee and the leader that sleep and wake in a new process", async () => {
    // Given an employee and the leader whose processes ended and whose conversations come back in new processes
    const { fake, db, claude, addSession, lead } = await world();
    const ann = await addSession("Ann");
    await lead(["take-over", "Ann"]);
    const leaderSession = (
      db.prepare("SELECT session_id FROM leaders").get() as {
        session_id: string;
      }
    ).session_id;
    fake.removeSession(ann.sessionId);
    fake.removeSession(leaderSession);
    await ann.kill();
    await claude.kill();
    const woken = await processes.live();
    const wokenLeader = await processes.live();
    fake.addSession({
      sessionId: ann.sessionId,
      cwd: join(fake.home, "work", "acme"),
      pid: woken.pid,
      procStart: woken.procStart,
      name: "Ann",
      entrypoint: "cli",
    });
    fake.addSession({
      sessionId: leaderSession,
      cwd: join(fake.home, "work", "acme", "leader"),
      pid: wokenLeader.pid,
      procStart: wokenLeader.procStart,
      name: "acme leader",
      entrypoint: "cli",
    });

    // When the woken leader runs a command
    const result = await runLead(fake.home, ["take-over", "--all"], {
      CLAUDE_PID: String(wokenLeader.pid),
      CLAUDE_CODE_SESSION_ID: leaderSession,
    });

    // Then the employee has its new process, the leader too, and nobody is added twice
    expect(result.code).toBe(0);
    expect(
      db.prepare("SELECT session_id, pid, proc_start FROM employees").all(),
    ).toEqual([
      {
        session_id: ann.sessionId,
        pid: woken.pid,
        proc_start: woken.procStart,
      },
    ]);
    expect(db.prepare("SELECT pid, proc_start FROM leaders").all()).toEqual([
      { pid: wokenLeader.pid, proc_start: wokenLeader.procStart },
    ]);
    db.close();
  });

  it("finds the process of a leader whose window opened too late for the start command, at the leader's first command", async () => {
    // Given a leader whose process the start command could not record
    const { db, claude, lead } = await world();
    const leader = db.prepare("SELECT session_id FROM leaders").get() as {
      session_id: string;
    };
    db.prepare("UPDATE leaders SET pid = NULL, proc_start = ''").run();

    // When the leader runs its first command
    const result = await lead(["take-over", "--all"], {
      CLAUDE_CODE_SESSION_ID: leader.session_id,
    });

    // Then the list knows its process, without which no question would ever reach it
    expect(result.code).toBe(0);
    expect(db.prepare("SELECT pid, proc_start FROM leaders").get()).toEqual({
      pid: claude.pid,
      proc_start: claude.procStart,
    });
    db.close();
  });

  it("lets an old leader that is woken lead again when the company has no other, and makes it an ordinary session when it has one", async () => {
    // Given a leader whose row was marked gone and that was woken in a new process, and a later leader that is active for the same company
    const { fake, db, company, claude, addSession } = await world();
    await addSession("Ann");
    const { session_id: sessionId } = db
      .prepare("SELECT session_id FROM leaders")
      .get() as { session_id: string };
    fake.removeSession(sessionId);
    await claude.kill();
    const woken = await processes.live();
    fake.addSession({
      sessionId,
      cwd: join(company, "leader"),
      pid: woken.pid,
      procStart: woken.procStart,
      name: "acme leader",
      entrypoint: "cli",
    });
    const lead = (args: string[]) =>
      runLead(fake.home, args, {
        CLAUDE_PID: String(woken.pid),
        CLAUDE_CODE_SESSION_ID: sessionId,
      });
    db.prepare("UPDATE leaders SET state = 'gone', ended_at = 5").run();
    db.prepare(
      "INSERT INTO leaders (id, company_folder, session_id, name, state, started_at) VALUES ('newer', ?, 'newer-session', 'acme leader', 'active', 9)",
    ).run(company);

    // When the old one runs a command while the newer one is active
    const refused = await lead(["take-over", "Ann"]);

    // Then it is told it is an ordinary session and takes nobody
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain("you are an ordinary session now");
    expect(db.prepare("SELECT COUNT(*) n FROM employees").get()).toEqual({
      n: 0,
    });

    // And once the newer one is gone, the old one leads again
    db.prepare("UPDATE leaders SET state = 'gone' WHERE id = 'newer'").run();
    const led = await lead(["take-over", "Ann"]);
    expect(led.code).toBe(0);
    expect(
      db.prepare("SELECT session_id FROM leaders WHERE state = 'active'").all(),
    ).toEqual([{ session_id: sessionId }]);
    expect(db.prepare("SELECT COUNT(*) n FROM employees").get()).toEqual({
      n: 1,
    });
    db.close();
  });

  it("gives an employee back by the name it shows now, and its undecided question becomes the owner's at once", async () => {
    // Given an employee that was renamed after it was taken, with one question the script holds and one the owner already holds
    const { fake, db, company, addSession, lead } = await world();
    const ann = await addSession("Ann");
    await lead(["take-over", "Ann"]);
    fake.updateSession(ann.sessionId, { name: "Annette" });
    const question = db.prepare(
      "INSERT INTO questions (id, company_folder, employee_session_id, kind, state, created_at) VALUES (?, ?, ?, 'permission', ?, 1)",
    );
    question.run("held", company, ann.sessionId, "open");
    question.run("owners", company, ann.sessionId, "with_owner");

    // When the leader gives it back by the new name
    const result = await lead(["give-back", "annette"]);

    // Then it is off the list and the reply says so
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Annette");
    expect(db.prepare("SELECT state FROM employees").all()).toEqual([
      { state: "given_back" },
    ]);

    // And the question the script held is closed as given back and decided by nobody, while the owner's stays held
    expect(
      db
        .prepare(
          "SELECT id, state, closed_reason, decided_by FROM questions ORDER BY id",
        )
        .all(),
    ).toEqual([
      {
        id: "held",
        state: "closed",
        closed_reason: "given_back",
        decided_by: "nobody",
      },
      {
        id: "owners",
        state: "with_owner",
        closed_reason: null,
        decided_by: null,
      },
    ]);
    db.close();
  });

  it("finds a sleeping employee from the list to give it back, and refuses a name that fits nobody, two employees or an employee of another company", async () => {
    // Given a sleeping employee, two employees of one name and an employee of another company
    const { db, company, addSession, lead } = await world();
    const sleeper = await addSession("Sleeper");
    await lead(["take-over", "Sleeper"]);
    await sleeper.kill();
    for (const id of ["twin-1", "twin-2"]) {
      db.prepare(
        "INSERT INTO employees (company_folder, session_id, name, taken_at) VALUES (?, ?, 'Twin', 1)",
      ).run(company, id);
    }
    db.prepare(
      "INSERT INTO employees (company_folder, session_id, name, taken_at) VALUES ('/work/other', 'far', 'Far', 1)",
    ).run();

    // When the leader gives back names that cannot be given back
    const nobody = await lead(["give-back", "Zed"]);
    const two = await lead(["give-back", "twin"]);
    const far = await lead(["give-back", "Far"]);

    // Then each is refused with the names it could mean, and nobody is given back
    expect(nobody.code).toBe(1);
    expect(nobody.stdout).toContain("Sleeper");
    expect(two.code).toBe(1);
    expect(two.stdout.match(/- Twin/g)).toHaveLength(2);
    expect(far.code).toBe(1);
    expect(
      db
        .prepare("SELECT COUNT(*) n FROM employees WHERE state = 'given_back'")
        .get(),
    ).toEqual({ n: 0 });

    // And the sleeping employee is given back by its stored name
    const back = await lead(["give-back", "Sleeper"]);
    expect(back.code).toBe(0);
    expect(
      db.prepare("SELECT name FROM employees WHERE state = 'given_back'").all(),
    ).toEqual([{ name: "Sleeper" }]);
    db.close();
  });
});

describe("which sessions the leader treats as employees", () => {
  it.each([
    [
      "a chat session",
      { kind: "interactive", entrypoint: "cli" },
      "claude --remote-control",
    ],
    ["a session with no entrypoint", { kind: "interactive" }, "claude"],
    [
      "an Agent SDK program",
      { kind: "interactive", entrypoint: "sdk-ts" },
      "claude",
    ],
    [
      "a print run of the CLI",
      { kind: "interactive", entrypoint: "sdk-cli" },
      "claude -p hi",
    ],
    [
      "a print run that registers as the editor",
      { kind: "interactive", entrypoint: "claude-vscode" },
      "claude --print hi",
    ],
    [
      "a message that says -p after the options",
      { kind: "interactive", entrypoint: "cli" },
      "claude -- -p",
    ],
    ["a background kind", { kind: "background", entrypoint: "cli" }, "claude"],
  ])("agrees with the office about %s", (_name, entry, args) => {
    expect(leaderShows(entry, args)).toBe(
      officeShows({ sessionId: "s", ...entry, args }),
    );
  });
});
