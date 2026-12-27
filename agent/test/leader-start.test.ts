import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { listFile, listFolder, openList } from "../../leader-cli/db.mjs";
import { parseStartArgs, startLeader } from "../leader/start";
import { derivedFrom, type FakeHome, makeFakeHome } from "./fake-home";
import { createFakeTerminal } from "./fake-terminal";
import { useLiveProcesses } from "./live-process";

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

/** A fake Mac with a trusted company folder and a window opener that behaves like a real Terminal: claude's pid lands in the launch record. */
async function macWithCompany() {
  const fake = makeFakeHome("machine-leader");
  homes.push(fake);
  const terminal = createFakeTerminal(fake);
  // Claude Code records real paths, and the temp folder sits behind a link on macOS.
  const company = realpathSync(fake.makeFolder("acme"));
  fake.trust(company, true);
  fake.linkOffice();
  const claudePath = join(fake.home, "bin-claude");
  writeFileSync(claudePath, "#!/bin/sh\n", { mode: 0o755 });
  return { fake, terminal, company, claudePath };
}

describe("starting a leader for a company", () => {
  const processes = useLiveProcesses();

  it("opens a window for a leader named after the company and keeps its list, folder and instructions private to the owner", async () => {
    // Given a company folder Claude trusts and a window that comes up with a live claude process
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const claude = await processes.live();
    const open = async (script: string) => {
      await terminal.open(script);
      terminal.attach([claude.pid]);
    };

    // When the owner starts a leader for it
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open,
      claudePath,
    });

    // Then the reply names the company's leader and the folder it took
    expect(result.ok).toBe(true);
    expect(result.message).toContain("acme leader");
    expect(result.message).toContain(company);
    expect(result.message).not.toContain("trust this folder");

    // And one window runs claude in auto mode under that name, with the first message kept out of the script
    const [script] = terminal.opened;
    const text = readFileSync(script, "utf8");
    expect(text).toContain(`cd '${join(company, "leader")}'`);
    expect(text).toMatch(
      /--remote-control --session-id [\w-]+ --name 'acme leader' --settings '{"agentPushNotifEnabled":true}' --permission-mode auto -- "\$msg"/,
    );
    const message = readFileSync(script.replace(/\.command$/, ".msg"), "utf8");
    expect(message).toContain(company);

    // And the list holds the company with all five rights on and one active leader with the window's process
    const folder = listFolder(fake.home);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, "leader.db")).mode & 0o777).toBe(0o600);
    const db = readList(fake.home);
    const rights = db
      .prepare(
        "SELECT right_questions q, right_permissions p, right_plans l, right_forms f, right_next n FROM companies WHERE folder = ?",
      )
      .get(company);
    expect({ ...rights }).toEqual({ q: 1, p: 1, l: 1, f: 1, n: 1 });
    const leader = db.prepare("SELECT * FROM leaders").get();
    expect(leader).toMatchObject({
      company_folder: company,
      name: "acme leader",
      state: "active",
      pid: claude.pid,
      proc_start: claude.procStart,
    });
    db.close();

    // And the leader's own folder holds its instructions with the command's full path, its two rule files and its notes about the company
    const own = readdirSync(join(company, "leader")).sort();
    expect(own).toEqual(["CLAUDE.md", "notes.md", "review.md", "rules.md"]);
    const instructions = readFileSync(
      join(company, "leader", "CLAUDE.md"),
      "utf8",
    );
    expect(instructions).toContain("lead.mjs");
    expect(instructions).not.toContain("<lead>");
    // Claude Code loads an imported file with the instructions only when the import stands outside backticks
    expect(instructions).toMatch(/^@notes\.md$/m);
    expect(existsSync(join(company, "CLAUDE.md"))).toBe(false);
  });

  it("names every right and whether it is on in the first message", async () => {
    // Given a company with a window that comes up
    const { fake, terminal, company, claudePath } = await macWithCompany();

    // When the owner starts a leader
    await startLeader({
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
      waitMs: 0,
    });

    // Then the first message says which rights are on
    const [script] = terminal.opened;
    const message = readFileSync(script.replace(/\.command$/, ".msg"), "utf8");
    expect(message).toContain(
      "questions on, permissions on, plans on, forms on, next instructions on",
    );
  });

  it("refuses to start before the office is set up on this Mac, and creates nothing", async () => {
    // Given a Mac where `npm run setup` never made the link, with settings of its own
    const { fake, terminal, company, claudePath } = await macWithCompany();
    rmSync(join(fake.home, ".claude", "claude-office"));
    const settings = join(fake.home, ".claude", "settings.json");
    writeFileSync(settings, '{"theme":"dark"}');

    // When the owner starts a leader
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
    });

    // Then it says to run setup first
    expect(result.ok).toBe(false);
    expect(result.message).toBe(
      "The office is not set up on this Mac yet: run npm run setup first, then start again.",
    );

    // And no window opened, no folder or list was made, and the settings are as they were
    expect(terminal.opened).toEqual([]);
    expect(existsSync(join(company, "leader"))).toBe(false);
    expect(existsSync(listFolder(fake.home))).toBe(false);
    expect(readFileSync(settings, "utf8")).toBe('{"theme":"dark"}');
  });

  it("adds the waiting entries to Claude's settings at the first start, after a backup, and leaves them alone later", async () => {
    // Given a Mac with settings of its own
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const claude = await processes.live();
    const open = async (script: string) => {
      await terminal.open(script);
      terminal.attach([claude.pid]);
    };
    const settings = join(fake.home, ".claude", "settings.json");
    const original = JSON.stringify({
      theme: "dark",
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "other-tool" }] }],
      },
    });
    writeFileSync(settings, original);

    // When the first leader starts
    await startLeader({ home: fake.home, folder: company, open, claudePath });

    // Then prompts, forms, the end of a turn and a sender check each have the waiting script with a time limit, beside the other tool's hook
    const { hooks, theme } = JSON.parse(readFileSync(settings, "utf8"));
    expect(theme).toBe("dark");
    expect(Object.keys(hooks).sort()).toEqual([
      "Elicitation",
      "PermissionRequest",
      "Stop",
      "UserPromptSubmit",
    ]);
    expect(hooks.Stop[0].hooks[0].command).toBe("other-tool");
    expect(hooks.Stop[1].hooks[0]).toMatchObject({ timeout: 60 });
    expect(hooks.PermissionRequest[0].hooks[0].command).toContain(
      join(
        fake.home,
        ".claude",
        "claude-office",
        "hooks",
        "claude-office-wait.mjs",
      ),
    );

    // And a backup of the settings from before sits beside them
    expect(
      readFileSync(`${settings}.backup-claude-office-leader`, "utf8"),
    ).toBe(original);

    // And a start with --replace changes no byte of the settings
    const after = readFileSync(settings, "utf8");
    claude.kill();
    const another = await processes.live();
    await startLeader({
      home: fake.home,
      folder: company,
      open: async (script) => {
        await terminal.open(script);
        terminal.attach([another.pid]);
      },
      claudePath,
      replace: true,
    });
    expect(readFileSync(settings, "utf8")).toBe(after);
  });

  it("stops before anything else when the settings cannot be changed", async () => {
    // Given settings that are not valid JSON
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const settings = join(fake.home, ".claude", "settings.json");
    writeFileSync(settings, "{ not json");

    // When the owner starts a leader
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
    });

    // Then it says so and creates nothing
    expect(result.ok).toBe(false);
    expect(result.message).toContain("settings.json is not valid JSON");
    expect(terminal.opened).toEqual([]);
    expect(existsSync(join(company, "leader"))).toBe(false);
    expect(existsSync(listFolder(fake.home))).toBe(false);
    expect(readFileSync(settings, "utf8")).toBe("{ not json");
  });

  it("refuses in one sentence, before the settings or the list change, when Claude's settings switch all hooks off", async () => {
    // Given settings with every hook switched off
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const settings = join(fake.home, ".claude", "settings.json");
    writeFileSync(settings, '{"disableAllHooks":true}');

    // When the owner starts a leader
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
    });

    // Then it says that no question would reach the leader until that is off
    expect(result).toEqual({
      ok: false,
      message: `${settings} has disableAllHooks on, so no question would reach a leader and no leader was started: switch it off, then start again.`,
    });

    // And nothing was created or changed
    expect(terminal.opened).toEqual([]);
    expect(existsSync(join(company, "leader"))).toBe(false);
    expect(existsSync(listFolder(fake.home))).toBe(false);
    expect(readFileSync(settings, "utf8")).toBe('{"disableAllHooks":true}');
  });

  it("refuses in one sentence, before the settings or the list change, when the company folder cannot be written", async () => {
    // Given a company folder the owner may not write to
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const settings = join(fake.home, ".claude", "settings.json");
    writeFileSync(settings, '{"theme":"dark"}');
    chmodSync(company, 0o555);

    // When the owner starts a leader
    let result: Awaited<ReturnType<typeof startLeader>>;
    try {
      result = await startLeader({
        home: fake.home,
        folder: company,
        open: terminal.open,
        claudePath,
      });
    } finally {
      chmodSync(company, 0o755);
    }

    // Then it says so in one sentence
    expect(result).toEqual({
      ok: false,
      message: `${company} cannot be written to, so no leader was started and nothing was changed: make it writable, then start again.`,
    });

    // And the settings, the list and the folder are as they were
    expect(terminal.opened).toEqual([]);
    expect(existsSync(listFolder(fake.home))).toBe(false);
    expect(existsSync(join(company, "leader"))).toBe(false);
    expect(readFileSync(settings, "utf8")).toBe('{"theme":"dark"}');
  });

  it("refuses in one sentence, before the settings or the list change, when leader is a plain file", async () => {
    // Given a company whose "leader" is a file
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const settings = join(fake.home, ".claude", "settings.json");
    writeFileSync(settings, '{"theme":"dark"}');
    writeFileSync(join(company, "leader"), "notes");

    // When the owner starts a leader
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
    });

    // Then it says so in one sentence
    expect(result).toEqual({
      ok: false,
      message: `${join(company, "leader")} is a file, so no leader was started and nothing was changed: rename it, then start again.`,
    });

    // And the file, the settings and the list are as they were
    expect(terminal.opened).toEqual([]);
    expect(existsSync(listFolder(fake.home))).toBe(false);
    expect(readFileSync(join(company, "leader"), "utf8")).toBe("notes");
    expect(readFileSync(settings, "utf8")).toBe('{"theme":"dark"}');
  });

  it.each([
    [
      "Claude Code was told not to trust it",
      (fake: FakeHome, path: string) => fake.trust(path, false),
    ],
    [
      "Claude Code has no answer for it",
      (fake: FakeHome) =>
        writeFileSync(
          join(fake.home, ".claude.json"),
          JSON.stringify({ machineID: "m", projects: {} }),
        ),
    ],
    [
      "the answers file is unreadable",
      (fake: FakeHome) =>
        writeFileSync(join(fake.home, ".claude.json"), "{ not json"),
    ],
  ])(
    "opens the window all the same and tells the owner to answer the trust question there when %s",
    async (_case, untrust) => {
      // Given a company folder Claude does not clearly trust
      const { fake, terminal, company, claudePath } = await macWithCompany();
      const claudeBefore = fake.readClaudeJson();
      untrust(fake, company);
      const changed = fake.readClaudeJson();

      // When the owner starts a leader for it
      const result = await startLeader({
        home: fake.home,
        folder: company,
        open: terminal.open,
        claudePath,
        waitMs: 0,
      });

      // Then the window opens and the reply says where the question must be answered
      expect(result.ok).toBe(true);
      expect(terminal.opened).toHaveLength(1);
      expect(result.message).toContain(
        "Claude may first ask in the new window whether you trust this folder: answer it there, the leader starts working only after that.",
      );

      // And Claude's own answers file is left as it was
      expect(fake.readClaudeJson()).toBe(changed);
      expect(changed).not.toBe(claudeBefore);
    },
  );

  it.each([false, true])(
    "refuses a second leader while the first one's process runs, naming it and its link, also with replace=%s",
    async (replace) => {
      // Given a company whose leader is running, with Remote Control connected
      const { fake, terminal, company, claudePath } = await macWithCompany();
      const claude = await processes.live();
      const open = async (script: string) => {
        await terminal.open(script);
        terminal.attach([claude.pid]);
      };
      await startLeader({ home: fake.home, folder: company, open, claudePath });
      const db = readList(fake.home);
      const first = db.prepare("SELECT * FROM leaders").get() as {
        session_id: string;
      };
      fake.addSession({
        sessionId: first.session_id,
        cwd: join(company, "leader"),
        pid: claude.pid,
        procStart: claude.procStart,
        bridgeSessionId: "session_leader1",
      });

      // When the owner starts another one
      const result = await startLeader({
        home: fake.home,
        folder: company,
        open,
        claudePath,
        replace,
      });

      // Then it is refused with the running leader's name and link, and no second window opens
      expect(result.ok).toBe(false);
      expect(result.message).toContain("acme leader");
      expect(result.message).toContain(
        "https://claude.ai/code/session_leader1",
      );
      expect(result.message).toContain("dismiss it on the office page first");
      expect(terminal.opened).toHaveLength(1);
      expect(db.prepare("SELECT state FROM leaders").all()).toEqual([
        { state: "active" },
      ]);
      db.close();
    },
  );

  it("refuses a start while the leader's window is closed and says how to go on, and with replace starts a new leader that keeps the company's employees and switched-off rights", async () => {
    // Given a company whose leader process is gone, with one employee and one right switched off
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const claude = await processes.live();
    const open = async (script: string) => {
      await terminal.open(script);
      terminal.attach([claude.pid]);
    };
    await startLeader({ home: fake.home, folder: company, open, claudePath });
    await claude.kill();
    const db = readList(fake.home);
    db.prepare("UPDATE companies SET right_forms = 0").run();
    db.prepare(
      "INSERT INTO employees (company_folder, session_id, name, taken_at) VALUES (?, 'emp-1', 'Bo', 1)",
    ).run(company);
    const reopen = async (script: string) => {
      await terminal.open(script);
      terminal.attach([(await processes.live()).pid]);
    };

    // When the owner starts again without and then with replace
    const plain = await startLeader({
      home: fake.home,
      folder: company,
      open: reopen,
      claudePath,
    });
    expect(plain.ok).toBe(false);
    expect(plain.message).toContain(
      "wake it (--wake), or start again with --replace",
    );
    expect(terminal.opened).toHaveLength(1);
    const replaced = await startLeader({
      home: fake.home,
      folder: company,
      open: reopen,
      claudePath,
      replace: true,
    });

    // Then the new leader is active, the old one is marked gone, and employees and rights stay
    expect(replaced.ok).toBe(true);
    expect(
      db
        .prepare("SELECT state FROM leaders ORDER BY started_at, state DESC")
        .all(),
    ).toEqual([{ state: "gone" }, { state: "active" }]);
    expect(
      db
        .prepare("SELECT session_id FROM employees WHERE state = 'member'")
        .all(),
    ).toEqual([{ session_id: "emp-1" }]);
    expect(db.prepare("SELECT right_forms f FROM companies").get()).toEqual({
      f: 0,
    });
    const message = readFileSync(
      terminal.opened[1].replace(/\.command$/, ".msg"),
      "utf8",
    );
    expect(message).toContain("forms off");

    // And the log has both starts and the replacement
    expect(db.prepare("SELECT kind FROM log ORDER BY id").all()).toEqual([
      { kind: "start" },
      { kind: "replace" },
      { kind: "start" },
    ]);
    db.close();
  });

  it("waits for the window to record claude's process and stores it at once", async () => {
    // Given a window whose claude process appears a moment after the window opens
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const claude = await processes.live();
    const open = async (script: string) => {
      await terminal.open(script);
      setTimeout(() => terminal.attach([claude.pid]), 150);
    };

    // When the owner starts a leader
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open,
      claudePath,
      waitMs: 5000,
      pollMs: 20,
    });

    // Then the process is stored when the start command returns
    expect(result.ok).toBe(true);
    const db = readList(fake.home);
    expect(db.prepare("SELECT pid, proc_start FROM leaders").get()).toEqual({
      pid: claude.pid,
      proc_start: claude.procStart,
    });
    db.close();
  });

  it.each([false, true])(
    "counts a leader whose process is not seen yet as running for a minute, then as gone, with replace=%s",
    async (replace) => {
      // Given a window that opened but whose claude process was never recorded
      const { fake, terminal, company, claudePath } = await macWithCompany();
      let clock = 1_000_000;
      const common = {
        home: fake.home,
        folder: company,
        open: terminal.open,
        claudePath,
        waitMs: 0,
        now: () => clock,
      };
      await startLeader(common);

      // When the owner starts again 30 seconds later
      clock += 30_000;
      const early = await startLeader({ ...common, replace });

      // Then it is refused as just starting, and no second window opens
      expect(early.ok).toBe(false);
      expect(early.message).toContain(
        "the leader of acme is just starting; look at its window, or try again in a minute",
      );
      expect(terminal.opened).toHaveLength(1);

      // And two minutes later the leader counts as gone
      clock += 120_000;
      const late = await startLeader({ ...common, replace });
      expect(late.ok).toBe(replace);
      if (!replace)
        expect(late.message).toContain(
          "wake it (--wake), or start again with --replace",
        );
    },
  );

  it.each(["session file", "launch record", "process table"])(
    "finds a leader's process through its %s when the start did not record it, and stores it",
    async (source) => {
      // Given a leader whose window opened but whose process was not recorded, long ago
      const { fake, terminal, company, claudePath } = await macWithCompany();
      let clock = 1_000_000;
      const common = {
        home: fake.home,
        folder: company,
        open: terminal.open,
        claudePath,
        waitMs: 0,
        now: () => clock,
      };
      await startLeader(common);
      const db = readList(fake.home);
      const { session_id: sessionId } = db
        .prepare("SELECT session_id FROM leaders")
        .get() as { session_id: string };
      // Only the process table case names the conversation on the command line, so no other source can stand in for the one tested.
      const claude =
        source === "process table"
          ? await processes.standIn({ sessionId })
          : await processes.live();
      if (source === "session file") {
        fake.addSession({
          sessionId,
          cwd: join(company, "leader"),
          pid: claude.pid,
          procStart: claude.procStart,
        });
      } else if (source === "launch record") {
        writeFileSync(
          join(fake.home, ".claude-office", "launch", `${sessionId}.pid`),
          `${claude.pid} ${claude.procStart}\n`,
        );
      }
      clock += 600_000;

      // When the owner starts again
      const result = await startLeader({ ...common, replace: true });

      // Then the leader counts as running, is not replaced, and its process is stored
      expect(result.ok).toBe(false);
      expect(result.message).toContain("is running");
      expect(db.prepare("SELECT pid, proc_start FROM leaders").get()).toEqual({
        pid: claude.pid,
        proc_start: claude.procStart,
      });
      db.close();
    },
  );

  it("refuses a missing folder and a leader's own folder, and creates nothing", async () => {
    // Given a company that already has a leader folder
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const common = {
      home: fake.home,
      open: terminal.open,
      claudePath,
      waitMs: 0,
    };
    const missing = join(fake.home, "work", "nowhere");

    // When the owner names a folder that does not exist
    const none = await startLeader({ ...common, folder: missing });

    // Then it is refused and no list exists yet
    expect(none.ok).toBe(false);
    expect(none.message).toContain(`${missing} does not exist`);
    expect(existsSync(join(listFolder(fake.home), "leader.db"))).toBe(false);

    // And a leader's own folder is refused too, with no second leader folder inside it
    await startLeader({ ...common, folder: company });
    const own = await startLeader({
      ...common,
      folder: join(company, "leader"),
    });
    expect(own.ok).toBe(false);
    expect(own.message).toContain("is a leader's own folder");
    expect(existsSync(join(company, "leader", "leader"))).toBe(false);
    expect(terminal.opened).toHaveLength(1);
  });

  it("refuses a company whose leader folder has a CLAUDE.md of somebody else, and changes and creates nothing", async () => {
    // Given a company with a leader folder of its own, on a Mac whose Claude settings have no leader entries
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const own = join(company, "leader");
    mkdirSync(own);
    writeFileSync(join(own, "CLAUDE.md"), "# Leader\n\nHow we lead.\n");
    const settings = join(fake.home, ".claude", "settings.json");
    writeFileSync(settings, '{"theme":"dark"}');

    // When the owner starts a leader
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
      waitMs: 0,
    });

    // Then it is refused in one sentence that names the file
    expect(result).toEqual({
      ok: false,
      message: `${join(own, "CLAUDE.md")} was not written by the office, so no leader was started and nothing was changed: rename that leader folder, then start again.`,
    });

    // And no window opened, no list exists, and the folder and the settings are as they were
    expect(terminal.opened).toEqual([]);
    expect(existsSync(listFolder(fake.home))).toBe(false);
    expect(readdirSync(own)).toEqual(["CLAUDE.md"]);
    expect(readFileSync(join(own, "CLAUDE.md"), "utf8")).toBe(
      "# Leader\n\nHow we lead.\n",
    );
    expect(readFileSync(settings, "utf8")).toBe('{"theme":"dark"}');
  });

  it.each<[string, (file: string) => void, boolean]>([
    ["nobody changed", () => {}, false],
    [
      "somebody edited",
      (file) =>
        writeFileSync(
          file,
          `Our own first line\n${readFileSync(file, "utf8")}More of our own\n`,
        ),
      false,
    ],
    [
      "somebody wrote anew, when the list knows the company's leader",
      (file) => writeFileSync(file, "stale"),
      true,
    ],
  ])(
    "replaces a CLAUDE.md of its own that %s",
    async (_name, change, keepsList) => {
      // Given a company whose leader wrote its instructions and is gone
      const { fake, terminal, company, claudePath } = await macWithCompany();
      const common = {
        home: fake.home,
        folder: company,
        open: terminal.open,
        claudePath,
        waitMs: 0,
      };
      await startLeader(common);
      const file = join(company, "leader", "CLAUDE.md");
      const written = readFileSync(file, "utf8");
      change(file);
      if (keepsList) {
        const db = readList(fake.home);
        db.prepare("UPDATE leaders SET state = 'gone'").run();
        db.close();
      } else {
        // Without the list only the file itself can say who wrote it.
        rmSync(listFolder(fake.home), { recursive: true });
      }

      // When the owner starts a leader again
      const result = await startLeader(common);

      // Then it starts, with the instructions as the office writes them
      expect(result.ok).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(written);
    },
  );

  it("refuses a CLAUDE.md of somebody else also on a Mac where other companies have leaders", async () => {
    // Given a Mac with a leader for one company, and another company with a leader folder of its own
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const common = {
      home: fake.home,
      open: terminal.open,
      claudePath,
      waitMs: 0,
    };
    await startLeader({ ...common, folder: company });
    const other = realpathSync(fake.makeFolder("other"));
    mkdirSync(join(other, "leader"));
    const file = join(other, "leader", "CLAUDE.md");
    writeFileSync(file, "How we lead.\n");

    // When the owner starts a leader for the other company
    const result = await startLeader({ ...common, folder: other });

    // Then it is refused, the file stays and the list does not know that company
    expect(result.ok).toBe(false);
    expect(result.message).toContain("was not written by the office");
    expect(readFileSync(file, "utf8")).toBe("How we lead.\n");
    expect(readdirSync(join(other, "leader"))).toEqual(["CLAUDE.md"]);
    expect(terminal.opened).toHaveLength(1);
    const db = readList(fake.home);
    expect(db.prepare("SELECT folder FROM companies").all()).toEqual([
      { folder: company },
    ]);
    db.close();
  });

  it("refuses a start while the leader of a folder inside or around it runs, and lets it through once that leader's process is gone", async () => {
    // Given a running leader for an inner folder of the company
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const inner = realpathSync(fake.makeFolder("acme/web"));
    fake.trust(inner, true);
    const claude = await processes.live();
    const open = async (script: string) => {
      await terminal.open(script);
      terminal.attach([claude.pid]);
    };
    const common = {
      home: fake.home,
      open,
      claudePath,
      waitMs: 500,
      pollMs: 20,
    };
    await startLeader({ ...common, folder: inner });

    // When the owner starts the leader of the folder around it, with replace too
    for (const replace of [false, true]) {
      const refused = await startLeader({
        ...common,
        folder: company,
        replace,
      });

      // Then it is refused, naming that leader and its folder
      expect(refused.ok).toBe(false);
      expect(refused.message).toContain("web leader");
      expect(refused.message).toContain(inner);
    }
    expect(terminal.opened).toHaveLength(1);

    // And once the inner leader's process is gone the start goes through
    await claude.kill();
    const through = await startLeader({
      ...common,
      folder: company,
      open: terminal.open,
      waitMs: 0,
    });
    expect(through.ok).toBe(true);
  });

  it("marks the new leader gone and removes its launch files when the window cannot be opened, so the next start goes through", async () => {
    // Given a Terminal that refuses to open the window
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const broken = async () => {
      throw new Error("Terminal is not allowed");
    };

    // When the owner starts a leader
    const failed = await startLeader({
      home: fake.home,
      folder: company,
      open: broken,
      claudePath,
      waitMs: 0,
    });

    // Then the start says so, nobody waits for the leader, and no script or message is left
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain("could not open a Terminal window");
    const db = readList(fake.home);
    expect(db.prepare("SELECT state FROM leaders").all()).toEqual([
      { state: "gone" },
    ]);
    db.close();
    expect(readdirSync(join(fake.home, ".claude-office", "launch"))).toEqual(
      [],
    );

    // And the next start is not refused
    const again = await startLeader({
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
      waitMs: 0,
    });
    expect(again.ok).toBe(true);
  });

  it("removes questions, news and log lines past their year at a start, and keeps employees and companies", async () => {
    // Given a list with old and fresh rows
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const common = {
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
      waitMs: 0,
    };
    const year = 365 * 24 * 3_600_000;
    const clock = 10 * year;
    await startLeader({ ...common, now: () => clock });
    const db = readList(fake.home);
    const question = db.prepare(
      "INSERT INTO questions (id, company_folder, employee_session_id, kind, created_at, expires_at) VALUES (?, ?, 'e', 'permission', 1, ?)",
    );
    question.run("old", company, clock - 1);
    question.run("fresh", company, clock + 1);
    const news = db.prepare(
      "INSERT INTO news (id, company_folder, kind, created_at, expires_at) VALUES (?, ?, 'turn', 1, ?)",
    );
    news.run("old", company, clock - 1);
    news.run("fresh", company, clock + 1);
    db.prepare(
      "INSERT INTO log (at, company_folder, kind) VALUES (?, ?, 'x')",
    ).run(clock - year - 1, company);
    db.prepare(
      "INSERT INTO log (at, company_folder, kind) VALUES (?, ?, 'x')",
    ).run(clock - 1000, company);
    db.prepare(
      "INSERT INTO employees (company_folder, session_id, taken_at) VALUES (?, 'old-employee', 1)",
    ).run(company);
    db.prepare("UPDATE leaders SET state = 'gone'").run();

    // When a leader starts
    await startLeader({ ...common, now: () => clock });

    // Then only the rows past their year are gone
    expect(db.prepare("SELECT id FROM questions").all()).toEqual([
      { id: "fresh" },
    ]);
    expect(db.prepare("SELECT id FROM news").all()).toEqual([{ id: "fresh" }]);
    expect(
      db.prepare("SELECT COUNT(*) n FROM log WHERE at < ?").get(clock - year),
    ).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) n FROM employees").get()).toEqual({
      n: 1,
    });
    expect(db.prepare("SELECT COUNT(*) n FROM companies").get()).toEqual({
      n: 1,
    });
    db.close();
  });

  it("wakes the leader of a company in its own conversation, in auto mode and under its name, with a message that makes it report", async () => {
    // Given a leader whose window was closed, with its conversation saved
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const first = await processes.live();
    const open = async (script: string) => {
      await terminal.open(script);
      terminal.attach([first.pid]);
    };
    await startLeader({ home: fake.home, folder: company, open, claudePath });
    const db = readList(fake.home);
    const { id, session_id: sessionId } = db
      .prepare("SELECT id, session_id FROM leaders")
      .get() as { id: string; session_id: string };
    fake.addTranscript(sessionId, [
      { type: "user", timestamp: "2026-12-25T10:00:00.000Z" },
    ]);
    await first.kill();
    writeFileSync(join(company, "leader", "CLAUDE.md"), "stale");
    const second = await processes.live();
    const reopen = async (script: string) => {
      await terminal.open(script);
      terminal.attach([second.pid]);
    };

    // When the owner wakes it
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open: reopen,
      claudePath,
      wake: true,
    });

    // Then one window resumes that conversation with the leader's name and auto mode, and no new leader exists
    expect(result.ok).toBe(true);
    const script = readFileSync(terminal.opened[1], "utf8");
    expect(script).toContain(
      `--resume ${sessionId} --remote-control --name 'acme leader' --settings '{"agentPushNotifEnabled":true}' --permission-mode auto -- "$msg"`,
    );
    const message = readFileSync(
      terminal.opened[1].replace(/\.command$/, ".msg"),
      "utf8",
    );
    expect(message).toContain("You were woken");
    expect(
      db.prepare("SELECT id, state, pid, proc_start FROM leaders").all(),
    ).toEqual([
      { id, state: "active", pid: second.pid, proc_start: second.procStart },
    ]);

    // And its instructions are written again
    expect(
      readFileSync(join(company, "leader", "CLAUDE.md"), "utf8"),
    ).toContain("# Leader");
    db.close();
  });

  it("refuses a wake when there is no leader, no saved conversation, a running leader or a running leader inside the folder", async () => {
    // Given a company without a leader
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const claude = await processes.live();
    const open = async (script: string) => {
      await terminal.open(script);
      terminal.attach([claude.pid]);
    };
    const common = {
      home: fake.home,
      folder: company,
      open,
      claudePath,
      wake: true,
      waitMs: 0,
    };

    // When the owner wakes it, then starts one whose conversation was never saved
    const none = await startLeader(common);
    expect(none.ok).toBe(false);
    expect(none.message).toContain("no leader");
    await startLeader({ ...common, wake: false, waitMs: 500, pollMs: 20 });

    // Then a running leader is not woken
    const running = await startLeader(common);
    expect(running.message).toContain("is running");

    // And once its process is gone, a leader with no saved conversation says what to do instead
    await claude.kill();
    const nothing = await startLeader(common);
    expect(nothing.ok).toBe(false);
    expect(nothing.message).toContain(
      "nothing to wake: start again with --replace",
    );

    // And a running leader of a folder inside the company refuses the wake by its name
    const inner = realpathSync(fake.makeFolder("acme/web"));
    const innerClaude = await processes.live();
    await startLeader({
      ...common,
      folder: inner,
      wake: false,
      waitMs: 500,
      pollMs: 20,
      open: async (script) => {
        await terminal.open(script);
        terminal.attach([innerClaude.pid]);
      },
    });
    const nested = await startLeader(common);
    expect(nested.ok).toBe(false);
    expect(nested.message).toContain("web leader");

    // And only the two starts opened a window
    expect(terminal.opened).toHaveLength(2);
  });

  it("lets only one of two wakes at once open a window, and puts the leader's record back when the window cannot be opened", async () => {
    // Given a leader with a saved conversation and no running process
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const first = await processes.live();
    const open = async (script: string) => {
      await terminal.open(script);
      terminal.attach([first.pid]);
    };
    await startLeader({ home: fake.home, folder: company, open, claudePath });
    const db = readList(fake.home);
    const before = db
      .prepare("SELECT session_id, pid, proc_start, started_at FROM leaders")
      .get() as { session_id: string };
    fake.addTranscript(before.session_id, [
      { type: "user", timestamp: "2026-12-25T10:00:00.000Z" },
    ]);
    await first.kill();
    const wake = {
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
      wake: true,
      waitMs: 0,
    };

    // When the owner wakes it twice at once
    const [a, b] = await Promise.all([startLeader(wake), startLeader(wake)]);

    // Then exactly one window opened, and the log has one wake
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(terminal.opened).toHaveLength(2);
    expect(db.prepare("SELECT kind FROM log ORDER BY id").all()).toEqual([
      { kind: "start" },
      { kind: "wake" },
    ]);

    // And a wake whose window cannot be opened leaves the record as it was
    db.prepare(
      "UPDATE leaders SET pid = ?, proc_start = ?, started_at = 1",
    ).run(first.pid, first.procStart);
    const broken = await startLeader({
      ...wake,
      open: async () => {
        throw new Error("no Terminal");
      },
    });
    expect(broken.ok).toBe(false);
    expect(
      db.prepare("SELECT pid, proc_start, started_at FROM leaders").get(),
    ).toEqual({ pid: first.pid, proc_start: first.procStart, started_at: 1 });
    db.close();
  });

  it.each([false, true])(
    "refuses in a sentence and opens no window when another start command gets in between its check and its write, with wake=%s",
    async (wake) => {
      // Given a company whose leader has a saved conversation and no running process
      const { fake, terminal, company, claudePath } = await macWithCompany();
      const claude = await processes.live();
      await startLeader({
        home: fake.home,
        folder: company,
        open: async (script) => {
          await terminal.open(script);
          terminal.attach([claude.pid]);
        },
        claudePath,
      });
      await claude.kill();
      const db = readList(fake.home);
      const { session_id: sessionId } = db
        .prepare("SELECT session_id FROM leaders")
        .get() as { session_id: string };
      fake.addTranscript(sessionId, [
        { type: "user", timestamp: "2026-12-25T10:00:00.000Z" },
      ]);
      // What the other command writes once this one has checked the list: the clock is read first for the check, then for the writes.
      const rival = () => {
        if (wake) {
          db.prepare("UPDATE leaders SET pid = NULL, started_at = 5").run();
          return;
        }
        db.prepare("UPDATE leaders SET state = 'gone'").run();
        db.prepare(
          "INSERT INTO leaders (id, company_folder, session_id, name, started_at) VALUES ('rival', ?, 'rival-session', 'acme leader', 5)",
        ).run(company);
      };
      let reads = 0;

      // When the owner wakes or replaces it while the other command does the same
      const result = await startLeader({
        home: fake.home,
        folder: company,
        open: terminal.open,
        claudePath,
        wake,
        replace: !wake,
        waitMs: 0,
        now: () => {
          reads += 1;
          if (reads === 2) rival();
          return 5;
        },
      });

      // Then it is refused as just starting and only the other command's leader is active
      expect(result.ok).toBe(false);
      expect(result.message).toContain("the leader of acme is just starting");
      expect(terminal.opened).toHaveLength(1);
      expect(
        db
          .prepare("SELECT session_id FROM leaders WHERE state = 'active'")
          .all(),
      ).toEqual([{ session_id: wake ? sessionId : "rival-session" }]);
      db.close();
    },
  );

  it.each([
    ["a start", {}],
    ["a replacement", { replace: true }],
    ["a wake", { wake: true }],
  ])(
    "refuses %s while the leader runs in a window the owner opened again by hand",
    async (_case, options) => {
      // Given a leader whose window was closed and whose conversation runs again in a process the list does not know
      const { fake, terminal, company, claudePath } = await macWithCompany();
      const first = await processes.live();
      const common = {
        home: fake.home,
        folder: company,
        open: async (script: string) => {
          await terminal.open(script);
          terminal.attach([first.pid]);
        },
        claudePath,
      };
      await startLeader(common);
      const db = readList(fake.home);
      const { session_id: sessionId } = db
        .prepare("SELECT session_id FROM leaders")
        .get() as { session_id: string };
      fake.addTranscript(sessionId, [
        { type: "user", timestamp: "2026-12-25T10:00:00.000Z" },
      ]);
      await first.kill();
      const again = await processes.live();
      fake.addSession({
        sessionId,
        cwd: join(company, "leader"),
        pid: again.pid,
        procStart: again.procStart,
        entrypoint: "cli",
      });

      // When the owner runs the start command
      const result = await startLeader({ ...common, ...options });

      // Then it is refused as running, and no second window opens
      expect(result.ok).toBe(false);
      expect(result.message).toContain("is running");
      expect(terminal.opened).toHaveLength(1);
      db.close();
    },
  );

  it("waits while another start command is making the list", async () => {
    // Given another program in the middle of making the list, which lets go of it half a second later
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const folder = listFolder(fake.home);
    mkdirSync(folder, { recursive: true });
    const rival = spawn(
      process.execPath,
      [
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
         const db = new DatabaseSync(process.argv[1]);
         db.exec("BEGIN IMMEDIATE");
         console.log("held");
         setTimeout(() => db.exec("COMMIT"), 500);`,
        listFile(folder),
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const ended = new Promise((resolve) => rival.on("close", resolve));
    await new Promise((resolve) => rival.stdout.once("data", resolve));

    // When the owner starts a leader
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
      waitMs: 0,
    });
    await ended;

    // Then the leader starts and is on the list
    expect(result.ok).toBe(true);
    const db = readList(fake.home);
    expect(db.prepare("SELECT name FROM leaders").all()).toEqual([
      { name: "acme leader" },
    ]);
    db.close();
  });

  it("starts while another start command has made the list file but not its tables", async () => {
    // Given a list file without tables
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const folder = listFolder(fake.home);
    mkdirSync(folder, { recursive: true });
    const half = new DatabaseSync(listFile(folder));
    half.exec("PRAGMA journal_mode = WAL");
    half.close();

    // When the owner starts a leader
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
      waitMs: 0,
    });

    // Then the leader starts and is on the list
    expect(result.ok).toBe(true);
    const db = readList(fake.home);
    expect(db.prepare("SELECT name FROM leaders").all()).toEqual([
      { name: "acme leader" },
    ]);
    db.close();
  });

  it("follows a leader through /clear: a second start names its link, and a wake opens the conversation it had last", async () => {
    // Given a running leader whose owner typed /clear, which gives it a new conversation
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const claude = await processes.live();
    const common = {
      home: fake.home,
      folder: company,
      open: async (script: string) => {
        await terminal.open(script);
        terminal.attach([claude.pid]);
      },
      claudePath,
      waitMs: 0,
    };
    await startLeader(common);
    const db = readList(fake.home);
    const { session_id: before } = db
      .prepare("SELECT session_id FROM leaders")
      .get() as { session_id: string };
    db.close();
    const cleared = randomUUID();
    fake.addTranscript(cleared, [derivedFrom(cleared, before)]);
    fake.addSession({
      sessionId: cleared,
      cwd: join(company, "leader"),
      pid: claude.pid,
      procStart: claude.procStart,
      bridgeSessionId: "session_cleared",
    });

    // When the owner starts another leader, and wakes this one once its window is closed
    const second = await startLeader(common);
    fake.addTranscript(cleared, [
      derivedFrom(cleared, before),
      { type: "user", timestamp: "2026-12-25T11:00:00.000Z" },
    ]);
    await claude.kill();
    const woken = await startLeader({
      ...common,
      open: terminal.open,
      wake: true,
    });

    // Then the refusal carries the link, and the window resumes the new conversation
    expect(second.ok).toBe(false);
    expect(second.message).toContain("https://claude.ai/code/session_cleared");
    expect(woken.ok).toBe(true);
    expect(readFileSync(terminal.opened[1], "utf8")).toContain(
      `--resume ${cleared} `,
    );
  });

  it("tells the owner to answer the trust question in the window when it wakes a leader in a folder Claude does not trust", async () => {
    // Given a leader with a saved conversation in a folder Claude has no answer for
    const { fake, terminal, company, claudePath } = await macWithCompany();
    const first = await processes.live();
    await startLeader({
      home: fake.home,
      folder: company,
      open: async (script) => {
        await terminal.open(script);
        terminal.attach([first.pid]);
      },
      claudePath,
    });
    const db = readList(fake.home);
    const { session_id: sessionId } = db
      .prepare("SELECT session_id FROM leaders")
      .get() as { session_id: string };
    fake.addTranscript(sessionId, [
      { type: "user", timestamp: "2026-12-25T10:00:00.000Z" },
    ]);
    await first.kill();
    db.close();
    fake.trust(company, false);

    // When the owner wakes it
    const result = await startLeader({
      home: fake.home,
      folder: company,
      open: terminal.open,
      claudePath,
      wake: true,
      waitMs: 0,
    });

    // Then the window opens and the reply says where the question is answered
    expect(result.ok).toBe(true);
    expect(result.message).toContain("whether you trust this folder");
  });
});

describe("the start command's arguments", () => {
  it("reads a relative folder against the folder npm was run from, and the two options", () => {
    // Given npm run in a company's parent folder, which npm itself leaves for the repo folder
    const args = ["acme", "--replace"];

    // When the arguments are read
    const parsed = parseStartArgs(args, "/work");

    // Then the folder is resolved there and only the named option is on
    expect(parsed).toEqual({
      folder: "/work/acme",
      replace: true,
      wake: false,
    });
    expect(parseStartArgs(["/abs/acme", "--wake"], "/work")).toEqual({
      folder: "/abs/acme",
      replace: false,
      wake: true,
    });
    expect(parseStartArgs([], "/work")).toEqual({
      error: expect.stringContaining("name the company folder"),
    });
    expect(parseStartArgs(["a", "--wake", "--replace"], "/work")).toEqual({
      error: expect.stringContaining("not both"),
    });
    expect(parseStartArgs(["a", "--nope"], "/work")).toEqual({
      error: expect.stringContaining("--nope"),
    });
  });

  it("reads a trial folder against the folder the command was typed in, with or without a wake or a replacement", () => {
    // When the arguments name a trial folder, in any position
    // Then it is made a full path and the other options still count
    expect(parseStartArgs(["acme", "--trial", "check"], "/work")).toEqual({
      folder: "/work/acme",
      replace: false,
      wake: false,
      trial: "/work/check",
    });
    expect(
      parseStartArgs(["--wake", "--trial", "/abs/check", "acme"], "/work"),
    ).toEqual({
      folder: "/work/acme",
      replace: false,
      wake: true,
      trial: "/abs/check",
    });
    expect(parseStartArgs(["acme", "--trial"], "/work")).toEqual({
      error: expect.stringContaining("--trial needs a folder"),
    });
  });
});
