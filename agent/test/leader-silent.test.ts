import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLeaderHookEntries } from "../setup/hook-entries";
import { leaderScriptPath } from "../setup/install-hooks";
import { makeFakeHome } from "./fake-home";
import { leaderWorld, permissionPayload } from "./leader-world";
import { useLiveProcesses } from "./live-process";
import { startHook } from "./run-hook";

/** Runs the settings entry for permission prompts exactly as Claude Code does: through a shell, with node on the path. */
function runEntry(home: string, callerPid: number, payload: object) {
  const { command } = buildLeaderHookEntries({
    script: leaderScriptPath(home),
  }).PermissionRequest.hooks[0];
  const hook = startHook(
    home,
    payload,
    {
      CLAUDE_PID: String(callerPid),
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      // A script that waits for a leader to start listening runs into the hang limit instead of ending a little later.
      OFFICE_WAIT_GAP_MS: "600000",
    },
    // A script that held the prompt would still run at this limit; one that let go is long gone.
    { command, hangLimitMs: 60_000 },
  );
  return { hook, done: hook.finish() };
}

describe("a session without a working leader gets its normal prompt at once", () => {
  const processes = useLiveProcesses();

  /** Opens an employee's conversation in a process of its own, with a session file as Claude Code writes one. */
  async function resumeElsewhere(
    world: Awaited<ReturnType<typeof leaderWorld>>,
    how: { args?: string[]; entrypoint?: string; employeeRuns?: boolean },
  ) {
    const anna = await world.addEmployee("Anna");
    if (!how.employeeRuns) await anna.kill();
    const other = await processes.live(how.args);
    world.fake.addSession({
      sessionId: anna.sessionId,
      cwd: world.company,
      pid: other.pid,
      procStart: other.procStart,
      name: "Anna",
      entrypoint: how.entrypoint ?? "cli",
    });
    return { pid: other.pid, sessionId: anna.sessionId };
  }

  /** Everything the list holds, so that "nothing was written" can be compared. */
  function snapshot(world: Awaited<ReturnType<typeof leaderWorld>>): string {
    return JSON.stringify(
      ["questions", "news", "log", "employees", "leaders", "companies"].map(
        (table) => world.db.prepare(`SELECT * FROM ${table}`).all(),
      ),
    );
  }

  it("on a Mac that never had a leader", async () => {
    // Given a Mac with the office link but no list at all
    const fake = makeFakeHome("machine-never");
    fake.linkOffice();
    const session = await processes.live();
    try {
      // When a session raises a prompt
      const result = await runEntry(
        fake.home,
        session.pid,
        permissionPayload(randomUUID(), fake.home),
      ).done;

      // Then nothing is printed, the exit is 0
      expect(result.code).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
    } finally {
      fake.remove();
    }
  });

  it.each([
    [
      "a session the leader was never given",
      async () => {
        const process = await processes.live();
        return { pid: process.pid, sessionId: randomUUID() };
      },
    ],
    [
      "an employee whose leader was closed",
      async (world: Awaited<ReturnType<typeof leaderWorld>>) => {
        const anna = await world.addEmployee("Anna");
        world.db.prepare("UPDATE leaders SET state = 'gone'").run();
        return { pid: anna.pid, sessionId: anna.sessionId };
      },
    ],
    [
      "an employee whose leader went home",
      async (world: Awaited<ReturnType<typeof leaderWorld>>) => {
        const anna = await world.addEmployee("Anna");
        await world.claude.kill();
        return { pid: anna.pid, sessionId: anna.sessionId };
      },
    ],
    [
      "an employee that was given back",
      async (world: Awaited<ReturnType<typeof leaderWorld>>) => {
        const anna = await world.addEmployee("Anna");
        const back = await world.lead(["give-back", "Anna"]);
        expect(back.code).toBe(0);
        return { pid: anna.pid, sessionId: anna.sessionId };
      },
    ],
    [
      "a claude -p run that resumed the conversation of an employee that sleeps",
      async (world: Awaited<ReturnType<typeof leaderWorld>>) => {
        const script = join(world.fake.home, "print-run.js");
        writeFileSync(script, "setInterval(() => {}, 1e6)");
        return resumeElsewhere(world, { args: [script, "-p"] });
      },
    ],
    [
      "an Agent SDK program that resumed the conversation of an employee that sleeps",
      async (world: Awaited<ReturnType<typeof leaderWorld>>) =>
        resumeElsewhere(world, { entrypoint: "sdk-ts" }),
    ],
    [
      "a second window on the conversation of an employee that runs",
      async (world: Awaited<ReturnType<typeof leaderWorld>>) =>
        resumeElsewhere(world, { employeeRuns: true }),
    ],
    [
      "an older conversation that the owner opened in an employee's window",
      async (world: Awaited<ReturnType<typeof leaderWorld>>) => {
        const anna = await world.addEmployee("Anna");
        const older = randomUUID();
        world.fake.addTranscript(anna.sessionId, [
          { type: "user", timestamp: "2026-12-25T10:00:00.000Z" },
        ]);
        world.fake.addTranscript(older, [
          { type: "user", timestamp: "2026-12-24T09:00:00.000Z" },
        ]);
        world.fake.updateSession(anna.sessionId, { sessionId: older });
        return { pid: anna.pid, sessionId: older };
      },
    ],
    [
      "a newer conversation that the owner opened in an employee's window",
      async (world: Awaited<ReturnType<typeof leaderWorld>>) => {
        const anna = await world.addEmployee("Anna");
        const newer = randomUUID();
        world.fake.addTranscript(anna.sessionId, [
          { type: "user", timestamp: "2026-12-25T10:00:00.000Z" },
        ]);
        world.fake.addTranscript(newer, [
          { type: "user", timestamp: "2026-12-25T11:00:00.000Z" },
        ]);
        world.fake.updateSession(anna.sessionId, { sessionId: newer });
        return { pid: anna.pid, sessionId: newer };
      },
    ],
  ])("for %s", async (_name, setup) => {
    // Given a listening leader and a session in one of the cases
    const world = await leaderWorld(processes);
    await world.listen();
    const caller = await setup(world);
    const before = snapshot(world);

    // When the session raises a prompt
    const result = await runEntry(
      world.fake.home,
      caller.pid,
      permissionPayload(caller.sessionId, world.company),
    ).done;

    // Then nothing is printed, the exit is 0, and the list is as it was
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(snapshot(world)).toBe(before);
  });

  it("while the same settings entry does hold the prompt of an employee whose leader listens", async () => {
    // Given a listening leader and its employee
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();

    // When the employee's prompt goes through the settings entry
    const asked = runEntry(
      world.fake.home,
      anna.pid,
      permissionPayload(anna.sessionId, world.company, "make test"),
    );
    await listening.heard;
    // A held script is one Node process; its memory is what each open question costs.
    const memoryKb = Number(
      execFileSync("ps", ["-o", "rss=", "-p", String(asked.hook.pid)], {
        encoding: "utf8",
      }).trim(),
    );
    expect(memoryKb).toBeGreaterThan(0);
    expect(memoryKb).toBeLessThan(150 * 1024);
    await world.lead([
      "answer",
      "1",
      "yes",
      "--why",
      "a test run",
      "--level",
      "not_severe",
      "--sure",
      "95",
    ]);

    // Then the script ran through the link and the shell, and the yes came back
    expect(
      JSON.parse((await asked.done).stdout).hookSpecificOutput.decision,
    ).toEqual({
      behavior: "allow",
    });
  });
});
