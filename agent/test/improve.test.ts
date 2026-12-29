import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { getDb } from "@/db/mongo";
import {
  ImprovementDecision,
  type ImprovementDocument,
  improvementSchema,
  improveRunSchema,
} from "@/shared/improvements";
import { createList, listFolder } from "../../leader-cli/db.mjs";
import { unseenNews } from "../../leader-cli/news.mjs";
import { type FakeHome, makeFakeHome } from "./fake-home";
import { until } from "./leader-world";
import { useLiveProcesses } from "./live-process";
import { useMacHarness } from "./mac-harness";
import { runLead } from "./run-leader";

const MACHINE_ID = "machine-air";
const HOUR = 3_600_000;
const NOTES = "# Notes about this company\n- be quick\n- be kind\n";

const USAGE = {
  inputTokens: 1,
  outputTokens: 20,
  cacheReadInputTokens: 300,
  cacheCreationInputTokens: 4000,
};

/** What `claude -p` prints after a run that went well. */
const good = (result: object) => ({
  is_error: false,
  structured_output: { notes: [], proposals: [], leftAlone: "", ...result },
  modelUsage: { "model-a": USAGE, "model-b": USAGE },
});

/** Stands in for `claude`: keeps what it was started with and prints what the test wants. */
const PROGRAM = `#!${process.execPath}
const { readFileSync, readdirSync, writeFileSync } = require("node:fs");
const runs = readdirSync(__dirname).filter((name) => name.startsWith("run-")).length;
writeFileSync(__dirname + "/run-" + runs, JSON.stringify(process.argv.slice(2)));
const { code, printed } = JSON.parse(readFileSync(__dirname + "/reply.json", "utf8"));
process.stdout.write(JSON.stringify(printed));
process.exitCode = code;
`;

describe("the run that learns from the owner's corrections", () => {
  let fake: FakeHome | undefined;
  // Registered before the Mac's own cleanup, so it runs after the office program has stopped.
  afterEach(() => fake?.remove());
  const mac = useMacHarness();
  const processes = useLiveProcesses();

  /** A Mac with a company whose leader has notes, one copied message, and the stand-in for `claude`. */
  async function macWithLeader(copyMs?: number) {
    const home = makeFakeHome(MACHINE_ID);
    fake = home;
    const bin = join(home.home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "claude"), PROGRAM, { mode: 0o755 });
    let time = Date.now();
    const { agent } = await mac.setUpMac(MACHINE_ID, "Air", {
      fake: home,
      claudePath: join(bin, "claude"),
      now: () => time,
      copyMs,
    });
    const company = home.makeFolder("acme");
    const notes = join(company, "leader", "notes.md");
    mkdirSync(join(company, "leader"));
    writeFileSync(notes, NOTES);
    const db = createList(listFolder(home.home));
    const process = await processes.live();
    db.prepare("INSERT INTO companies (folder, created_at) VALUES (?, 1)").run(
      company,
    );
    db.prepare(
      "INSERT INTO leaders (id, company_folder, session_id, pid, proc_start, name, started_at) VALUES ('l1', ?, 's1', ?, ?, 'acme leader', 1)",
    ).run(company, process.pid, process.procStart);
    db.prepare(
      "INSERT INTO record (id, saved_at, at, kind, session_id, folder, said) VALUES ('r1', 1000, 900, 'typed', 's1', ?, 'no, not like that')",
    ).run(company);

    const cloud = await getDb();
    const items = cloud.collection<ImprovementDocument>("improvements");
    const machines = cloud.collection("machines");
    return {
      home: home.home,
      company,
      notes,
      db,
      improve: agent.improve,
      now: () => time,
      pass: (ms: number) => {
        time += ms;
      },
      /** What the next runs print, and how they end. */
      reply: (printed: object, code = 0) =>
        writeFileSync(
          join(bin, "reply.json"),
          JSON.stringify({ code, printed }),
        ),
      /** The first message of a run, by its number; undefined when there was no such run. */
      message: (run: number): string | undefined => {
        const file = join(bin, `run-${run}`);
        if (!existsSync(file)) return undefined;
        const args: string[] = JSON.parse(readFileSync(file, "utf8"));
        return args[args.indexOf("-p") + 1];
      },
      machine: () => machines.findOne({ machineId: MACHINE_ID }),
      run: async () =>
        improveRunSchema.parse(
          (await machines.findOne({ machineId: MACHINE_ID }))?.improveRun,
        ),
      item: async (title: string) =>
        improvementSchema.parse(await items.findOne({ title })),
      /** The owner's answer on the page. */
      answer: async (
        title: string,
        answer: { decision?: ImprovementDecision; comment?: string },
      ) => {
        const { matchedCount } = await items.updateOne(
          { title },
          { $set: { ...answer, answeredAt: new Date(time) } },
        );
        expect(matchedCount).toBe(1);
      },
      /** One of the leader's commands, run as its chat runs it. */
      lead: (args: string[]) =>
        runLead(home.home, args, { CLAUDE_PID: String(process.pid) }),
    };
  }

  it("changes only the notes of a company it knows, tells that leader, shows everything without keys, reads the 24 hours before the first run, and goes on a day later from where it read to", async () => {
    // Given a run that will answer with two changes to notes and one proposal, whose cause holds a key
    const world = await macWithLeader();
    const rules = join(world.company, "rules.md");
    writeFileSync(rules, "one rule\n");
    const change = { cause: "It was in a hurry.", oldText: "- be quick" };
    world.reply(
      good({
        notes: [
          {
            ...change,
            company: world.company,
            title: "Slower",
            newText: "- be $& careful",
          },
          { ...change, company: "/other", title: "Lost", newText: "x" },
        ],
        proposals: [
          {
            title: "Clearer rule",
            cause: "The owner wrote password=hunter2 there.",
            file: rules,
            oldText: "one rule",
            newText: "one clear rule",
          },
        ],
        leftAlone: "The rest is fine.",
      }),
    );

    // When the office program looks for the first time
    await world.improve();

    // Then the run was told where to read
    const message = world.message(0) ?? "";
    expect(message).toContain(`- ${world.company}\n`);
    const dayBefore = world.now() - 24 * HOUR;
    expect(message).toContain(`at above ${dayBefore} and saved_at up to 1000`);

    // And which file the leaders' instructions are written from
    const instructions = join(process.cwd(), "leader-cli", "instructions.md");
    expect(message).toContain(
      `written new at every start from ${instructions}`,
    );

    // And the notes are changed word for word, the leader hears of it, and the proposal waits
    expect(readFileSync(world.notes, "utf8")).toBe(
      NOTES.replace("- be quick", () => "- be $& careful"),
    );
    const news = unseenNews(world.db, world.company);
    expect(news).toHaveLength(1);
    expect(news[0].text).toContain("  | - be $& careful");
    expect(readFileSync(rules, "utf8")).toBe("one rule\n");

    // And the page has all three and how the run ended
    expect(await world.item("Slower")).toMatchObject({
      kind: "notes",
      company: world.company,
      state: "made",
    });
    expect(await world.item("Lost")).toMatchObject({
      state: "notMade",
      note: "This Mac has no such company.",
    });
    expect(await world.item("Clearer rule")).toMatchObject({
      kind: "proposal",
      state: "open",
      cause: "The owner wrote password=[removed] there.",
    });
    expect(await world.run()).toMatchObject({
      state: "good",
      tokens: 8642,
      problem: null,
      leftAlone: "The rest is fine.",
    });

    // And the next run starts a day after the start of this one, not earlier, and reads on from there
    world.pass(23 * HOUR);
    await world.improve();
    expect(world.message(1)).toBeUndefined();
    world.pass(HOUR);
    await world.improve();
    expect(world.message(1)).toContain("saved_at above 1000 and up to 1000");
  });

  it("makes a proposal once the owner said yes, says why when it cannot, and gives each answer to the next run once", async () => {
    // Given four proposals: two that can be made, one whose text stands there twice, and one for a file that is not here
    const world = await macWithLeader();
    const file = join(world.company, "rules.md");
    writeFileSync(file, "alpha\nbeta\ntwice twice\n");
    const proposal = (title: string, oldText: string, where = file) => ({
      title,
      cause: "why",
      file: where,
      oldText,
      newText: "NEW",
    });
    world.reply(
      good({
        proposals: [
          proposal("Yes to this", "alpha"),
          proposal("No to this", "beta"),
          proposal("Unclear place", "twice"),
          proposal("Elsewhere", "alpha", "/not/on/this/mac.md"),
        ],
      }),
    );
    await world.improve();

    // When the owner answers and the office program looks again
    const { Yes: yes, No: no } = ImprovementDecision;
    await world.answer("Yes to this", { decision: yes });
    await world.answer("No to this", { decision: no, comment: "too strict" });
    await world.answer("Unclear place", { decision: yes });
    await world.answer("Elsewhere", { decision: yes, comment: "do it there" });
    world.reply(good({}));
    await world.improve();

    // Then only the one that can be made is made, and the page says why the others are not
    expect(readFileSync(file, "utf8")).toBe("NEW\nbeta\ntwice twice\n");
    expect(await world.item("Yes to this")).toMatchObject({ state: "made" });
    expect(await world.item("No to this")).toMatchObject({ state: "open" });
    expect(await world.item("Unclear place")).toMatchObject({
      state: "notMade",
      note: "The old text stands in the file 2 times.",
    });
    expect(await world.item("Elsewhere")).toMatchObject({
      state: "notMade",
      note: "Its file is not on this Mac.",
    });

    // And the next run gets the answers with what came of them, and the one after it does not
    world.pass(24 * HOUR);
    await world.improve();
    expect(world.message(1)).toContain("too strict");
    expect(world.message(1)).toContain("do it there");
    expect(world.message(1)).toContain("Its file is not on this Mac.");
    world.pass(24 * HOUR);
    await world.improve();
    expect(world.message(2)).toBeDefined();
    expect(world.message(2)).not.toContain("too strict");
  });

  it("takes a proposal for a place that is no file here, leaves it as it is after a yes, and gives the answer to the next run", async () => {
    // Given a proposal that names a place instead of a file and its old text
    const world = await macWithLeader();
    world.reply(
      good({
        proposals: [
          {
            title: "Shared rule",
            cause: "The rule is too narrow.",
            where: "the shared wiki, page Rules",
            newText: "a wider rule",
          },
        ],
      }),
    );
    await world.improve();
    expect(await world.item("Shared rule")).toMatchObject({
      kind: "proposal",
      where: "the shared wiki, page Rules",
    });

    // When the owner says yes and the office program looks again
    await world.answer("Shared rule", {
      decision: ImprovementDecision.Yes,
      comment: "all teams",
    });
    world.reply(good({}));
    await world.improve();

    // Then it does not count as tried, and the next run gets the answer
    expect(await world.item("Shared rule")).toMatchObject({
      state: "open",
      note: null,
    });
    world.pass(24 * HOUR);
    await world.improve();
    expect(world.message(1)).toContain("the shared wiki, page Rules");
    expect(world.message(1)).toContain("all teams");
  });

  it("shows a failed run as failed, and starts the next one only when asked, from the same place", async () => {
    // Given a run that ends with an error although its subtype says success
    const world = await macWithLeader();
    const dayBefore = world.now() - 24 * HOUR;
    world.reply(
      { is_error: true, subtype: "success", result: "No such model" },
      1,
    );
    await world.improve();

    // Then the page shows it, and an hour later it is not repeated
    expect(await world.run()).toMatchObject({
      state: "failed",
      problem: "No such model",
    });
    world.pass(HOUR);
    await world.improve();
    expect(world.message(1)).toBeUndefined();

    // When the owner has the leader ask for a run
    const asked = await world.lead(["improve"]);
    expect(asked).toMatchObject({ code: 0 });
    world.reply(good({}));
    await world.improve();

    // Then it starts, reads from the same place, and is not started a second time
    expect(world.message(1)).toContain(`at above ${dayBefore} and`);
    expect(await world.run()).toMatchObject({ state: "good" });
    expect((await world.machine())?.improveRequested).toBe(false);
    await world.improve();
    expect(world.message(2)).toBeUndefined();
  });

  it("shows a run that ended together with the office program as failed", async () => {
    // Given a run the last office program had started an hour ago
    const world = await macWithLeader();
    world.db
      .prepare(
        "INSERT INTO improve_runs (started_at, state, read_to) VALUES (?, 'running', 1000)",
      )
      .run(Date.now() - HOUR);

    // When this one looks
    await world.improve();

    // Then it is failed, and not started again
    expect(await world.run()).toMatchObject({
      state: "failed",
      problem: "The office program stopped during the run.",
    });
    expect(world.message(0)).toBeUndefined();
  });

  it("starts by itself after a copy of the conversations", async () => {
    // Given an office program that copies the conversations every moment
    const world = await macWithLeader(200);

    // Then a run starts without anybody asking
    await until(() => world.message(0) !== undefined, "the run to start");
    await world.improve();
  });

  it("starts nothing on a Mac without a leader's list", async () => {
    // Given a Mac on which no leader was ever started
    const world = await macWithLeader();
    world.db.close();
    rmSync(listFolder(world.home), { recursive: true });

    // When the office program looks
    await world.improve();

    // Then nothing ran and no list was made
    expect(world.message(0)).toBeUndefined();
    expect(existsSync(listFolder(world.home))).toBe(false);
  });

  it("takes a prepared clean-up list to the page and brings back the owner's answer and comments, without touching a rule or telling a run", async () => {
    // Given a prepared list of two rules
    const world = await macWithLeader();
    const line = {
      source: "a.md",
      scopes: ["all"],
      oldText: "- old",
      why: "It says the same.",
    };
    const file = join(world.home, "list.json");
    writeFileSync(
      file,
      JSON.stringify({
        summary: {
          scopes: [
            {
              scope: "all",
              rulesBefore: 2,
              rulesAfter: 1,
              wordsBefore: 9,
              wordsAfter: 5,
            },
          ],
        },
        doubleCopies: [{ what: "a copy", action: "Remove", why: "twice" }],
        lines: [
          {
            ...line,
            id: "r1",
            title: "First rule",
            action: "stays",
            into: null,
            newText: "- new",
          },
          {
            ...line,
            id: "r2",
            title: "Second rule",
            action: "merged",
            into: "r1",
            look: "It was a rule of its own.",
            newText: null,
          },
        ],
      }),
    );

    // When it is loaded and the office program looks
    await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "agent/leader/load-cleanup.ts", file],
      { env: { ...process.env, HOME: world.home } },
    );
    world.reply(good({}));
    await world.improve();

    // Then the page has the list and its lines in order
    const list = await world.item("Rules clean-up");
    expect(list).toMatchObject({
      kind: "cleanup",
      state: "open",
      list: { doubleCopies: [{ what: "a copy" }] },
    });
    expect(await world.item("Second rule")).toMatchObject({
      kind: "cleanupLine",
      oldText: "- old",
      line: {
        listId: list.itemId,
        place: 1,
        id: "r2",
        action: "merged",
        into: "r1",
        look: "It was a rule of its own.",
      },
    });

    // And the owner's answer comes back to this Mac, and no run is told of the list
    await world.answer("Rules clean-up", { decision: ImprovementDecision.Yes });
    await world.answer("Second rule", { comment: "keep this one" });
    world.pass(24 * HOUR);
    await world.improve();
    expect(
      world.db
        .prepare(
          "SELECT decision, comment, state FROM improvements WHERE answered_at IS NOT NULL ORDER BY rowid",
        )
        .all(),
    ).toEqual([
      { decision: "yes", comment: null, state: "open" },
      { decision: null, comment: "keep this one", state: "open" },
    ]);
    expect(world.message(1)).toBeDefined();
    expect(world.message(1)).not.toContain("keep this one");
    expect(world.message(1)).not.toContain("Second rule");
  });
});
