import { randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openList } from "../../leader-cli/db.mjs";
import { startLeader } from "../leader/start";
import { parsePermissionOutput } from "./claude-contract";
import { type FakeHome, makeFakeHome } from "./fake-home";
import { createFakeTerminal } from "./fake-terminal";
import { FAST, permissionPayload, until } from "./leader-world";
import { useLiveProcesses } from "./live-process";
import { startHook } from "./run-hook";

const homes: FakeHome[] = [];
afterEach(() => {
  for (const fake of homes.splice(0)) fake.remove();
});

describe("a trial start for the checks with real sessions", () => {
  const processes = useLiveProcesses();

  /** The list a trial keeps, which must exist by then. */
  function readTrialList(trial: string) {
    const db = openList(trial);
    if (!db) throw new Error("the trial list does not exist");
    return db;
  }

  /** A fake Mac with a trusted company, a window opener, and a folder for the trial. */
  async function mac({ linked }: { linked: boolean }) {
    const fake = makeFakeHome("machine-trial");
    homes.push(fake);
    const terminal = createFakeTerminal(fake);
    const company = realpathSync(fake.makeFolder("acme"));
    fake.trust(company, true);
    if (linked) fake.linkOffice();
    const claudePath = join(fake.home, "bin-claude");
    writeFileSync(claudePath, "#!/bin/sh\n", { mode: 0o755 });
    const claude = await processes.live();
    const open = async (script: string) => {
      await terminal.open(script);
      terminal.attach([claude.pid]);
    };
    const trial = join(fake.home, "trial");
    return { fake, terminal, company, claudePath, open, trial, claude };
  }

  it("keeps the Mac's own settings and list as they were, and puts both into the trial folder", async () => {
    // Given a Mac with settings of its own
    const { fake, company, claudePath, open, trial } = await mac({
      linked: true,
    });
    const settings = join(fake.home, ".claude", "settings.json");
    writeFileSync(settings, '{"theme":"dark"}');

    // When a leader is started as a trial
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open,
      claudePath,
      trial,
    });

    // Then the Mac's settings are the same bytes and it has no list
    expect(result.ok).toBe(true);
    expect(readFileSync(settings, "utf8")).toBe('{"theme":"dark"}');
    expect(existsSync(join(fake.home, ".claude-office", "leader"))).toBe(false);

    // And the trial folder holds the list and the settings entries, which name that folder
    expect(existsSync(join(trial, "leader.db"))).toBe(true);
    const trialSettings = readFileSync(join(trial, "settings.json"), "utf8");
    expect(trialSettings).toContain("claude-office-wait.mjs");
    expect(trialSettings).toContain(`--list '${trial}'`);
    expect(statSync(trial).mode & 0o777).toBe(0o700);
    expect(result.message).toContain(
      `claude --settings ${join(trial, "settings.json")}`,
    );
  });

  it("answers an employee's prompt through the trial's own settings entry and the commands CLAUDE.md names, on a Mac without the office link", async () => {
    // Given a trial start on a Mac that never ran setup
    const { fake, company, claudePath, open, trial } = await mac({
      linked: false,
    });
    await startLeader({
      home: fake.home,
      folder: company,
      open,
      claudePath,
      trial,
    });
    const list = readTrialList(trial);
    const leader = list.prepare("SELECT * FROM leaders").get() as {
      session_id: string;
      pid: number;
    };
    fake.addSession({
      sessionId: leader.session_id,
      cwd: join(company, "leader"),
      pid: leader.pid,
      procStart: list.prepare("SELECT proc_start FROM leaders").get()
        ?.proc_start as string,
      name: "acme leader",
    });
    const employee = await processes.live();
    const employeeId = randomUUID();
    fake.addSession({
      sessionId: employeeId,
      cwd: company,
      pid: employee.pid,
      procStart: employee.procStart,
      name: "Anna",
      entrypoint: "cli",
    });

    /** Runs one shell command as a session of the fake Mac would, with the named session as its caller. */
    const shell = (command: string, callerPid: number) =>
      startHook(
        fake.home,
        "",
        { CLAUDE_PID: String(callerPid), ...FAST },
        { command, hangLimitMs: Number.POSITIVE_INFINITY },
      );
    // The command exactly as the leader's instructions name it
    const instructions = readFileSync(
      join(company, "leader", "CLAUDE.md"),
      "utf8",
    );
    const lead = /`([^`]+)`, called `lead` below/.exec(instructions)?.[1];
    if (!lead) throw new Error("CLAUDE.md names no command");
    // And the prompt entry exactly as the trial's settings file holds it
    const entry = JSON.parse(readFileSync(join(trial, "settings.json"), "utf8"))
      .hooks.PermissionRequest[0].hooks[0].command as string;

    // When the leader takes Anna over, listens, and Anna raises a prompt
    const taken = shell(`${lead} take-over Anna`, leader.pid);
    const takenResult = await taken.finish();
    expect(takenResult.stdout).toContain("Anna");
    const listening = shell(`${lead} wait`, leader.pid);
    const listeningDone = listening.finish();
    await until(
      () =>
        (
          list.prepare("SELECT listener_pid FROM leaders").get() as {
            listener_pid: number | null;
          }
        ).listener_pid !== null,
      "the leader to listen",
    );
    const prompt = startHook(
      fake.home,
      permissionPayload(employeeId, company, "npm test"),
      { CLAUDE_PID: String(employee.pid), ...FAST },
      { command: entry, hangLimitMs: Number.POSITIVE_INFINITY },
    );
    const promptDone = prompt.finish();
    expect((await listeningDone).stdout).toContain("npm test");
    const answered = await shell(
      `${lead} answer 1 yes --why "a test" --level not_severe --sure 90`,
      leader.pid,
    ).finish();

    // Then the employee gets the yes
    expect(answered.stdout).toContain("Answered question 1");
    expect(
      parsePermissionOutput((await promptDone).stdout).hookSpecificOutput
        .decision.behavior,
    ).toBe("allow");
  });

  it("opens the leader's window with the trial's settings file, at a start and at a wake, and an ordinary start names neither folder", async () => {
    // Given a Mac with the office link
    const { fake, terminal, company, claudePath, open, trial, claude } =
      await mac({ linked: true });
    const settings = join(trial, "settings.json");

    // When a trial leader starts, its window closes and it is woken
    await startLeader({
      home: fake.home,
      folder: company,
      open,
      claudePath,
      trial,
    });
    const instructions = readFileSync(
      join(company, "leader", "CLAUDE.md"),
      "utf8",
    );
    const started = readFileSync(terminal.opened[0], "utf8");
    const list = readTrialList(trial);
    const sessionId = (
      list.prepare("SELECT session_id FROM leaders").get() as {
        session_id: string;
      }
    ).session_id;
    list.close();
    fake.addTranscript(sessionId, [
      { type: "user", timestamp: "2026-12-25T10:00:00.000Z" },
    ]);
    await claude.kill();
    const second = await processes.live();
    await startLeader({
      home: fake.home,
      folder: company,
      open: async (script) => {
        await terminal.open(script);
        terminal.attach([second.pid]);
      },
      claudePath,
      trial,
      wake: true,
    });
    const woken = readFileSync(terminal.opened[1], "utf8");

    // Then both windows run claude with that settings file, and the instructions carry the list folder
    expect(started).toContain(`--settings '${settings}'`);
    expect(woken).toContain(`--settings '${settings}'`);
    expect(instructions).toContain("--list");

    // And an ordinary start of another company names neither
    const other = realpathSync(fake.makeFolder("globex"));
    fake.trust(other, true);
    const third = await processes.live();
    await startLeader({
      home: fake.home,
      folder: other,
      open: async (script) => {
        await terminal.open(script);
        terminal.attach([third.pid]);
      },
      claudePath,
    });
    const ordinary = readFileSync(terminal.opened[2], "utf8");
    expect(ordinary).not.toContain("--settings");
    expect(
      readFileSync(join(other, "leader", "CLAUDE.md"), "utf8"),
    ).not.toContain("--list");
  });
});
