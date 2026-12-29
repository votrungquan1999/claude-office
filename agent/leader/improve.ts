import { type ChildProcess, execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { Db } from "mongodb";
import { z } from "zod";
import { listFile, listFolder, openList } from "../../leader-cli/db.mjs";
import { moment } from "../../leader-cli/log.mjs";
import { addLeaderNews } from "../../leader-cli/news.mjs";
import { quoteLines } from "../../leader-cli/questions.mjs";
import {
  ImprovementKind,
  ImprovementState,
  type ImproveRun,
  ImproveRunState,
} from "../../src/shared/improvements";
import { findClaude } from "../find-claude";
import { errorText } from "../helpers";
import {
  addItem,
  itemsForRun,
  makeApproved,
  publishItems,
  replaceOnce,
  takeAnswers,
} from "./improvements";
import { removeSecrets } from "./remove-secrets";

const INSTRUCTIONS = fileURLToPath(
  new URL("../../leader-cli/improve.md", import.meta.url),
);

/** What each leader's CLAUDE.md is written from. */
const LEADER_INSTRUCTIONS = fileURLToPath(
  new URL("../../leader-cli/instructions.md", import.meta.url),
);

/** A run starts by itself this long after the start of the last one, and one that still runs then is ended. */
const EVERY_MS = 24 * 3_600_000;

const changeFields = {
  title: z.string(),
  cause: z
    .string()
    .describe(
      "What happened and what caused it, in one or two short sentences",
    ),
  oldText: z
    .string()
    .describe(
      "The words as they stand now, copied exactly; in a file they stand there only once",
    ),
  newText: z.string().describe("What stands there instead"),
};

/** What a run answers. */
const resultSchema = z.object({
  notes: z
    .array(
      z.object({
        company: z.string().describe("The company folder, as given"),
        ...changeFields,
      }),
    )
    .describe("Changes in a leader's own notes.md, made at once"),
  proposals: z
    .array(
      z.object({
        company: z
          .string()
          .optional()
          .describe(
            "The company folder; left out when it is for more than one",
          ),
        ...changeFields,
        file: z
          .string()
          .optional()
          .describe(
            "The full path of the file to change; left out when no file here holds it",
          ),
        where: z
          .string()
          .optional()
          .describe("Without a file: where it must be changed"),
        oldText: changeFields.oldText.optional(),
      }),
    )
    .describe("Changes anywhere else, made after the owner's yes"),
  leftAlone: z
    .string()
    .describe(
      "What you looked at and left as it is, and why: one short line for each, starting with '- '",
    ),
});

type Result = z.infer<typeof resultSchema>;

/** What `claude -p` prints at its end, also after most failures. */
const outputSchema = z.object({
  is_error: z.boolean(),
  structured_output: z.unknown().optional(),
  result: z.string().optional(),
  errors: z.array(z.string()).optional(),
  modelUsage: z
    .record(
      z.string(),
      z.object({
        inputTokens: z.number(),
        outputTokens: z.number(),
        cacheReadInputTokens: z.number(),
        cacheCreationInputTokens: z.number(),
      }),
    )
    .optional(),
});

interface RunRow {
  id: number;
  started_at: number;
  ended_at: number | null;
  state: ImproveRunState;
  read_to: number;
  tokens: number | null;
  problem: string | null;
  left_alone: string | null;
}

/** What a finished `claude -p` came to. */
interface Outcome {
  result?: Result;
  tokens: number | null;
  problem: string | null;
}

/**
 * Reads what a run printed; it went well only when the program ended well and the answer has the asked form.
 * @param failed - How the program failed, or null.
 * @param stdout - Its output.
 * @param stderr - Its error output.
 * @returns The result, or the problem, with the tokens it used when it said so.
 */
function readOutcome(
  failed: { code?: unknown; signal?: unknown } | null,
  stdout: string,
  stderr: string,
): Outcome {
  let printed: unknown;
  try {
    printed = JSON.parse(stdout);
  } catch {
    // It ended before it could print its result.
  }
  const output = outputSchema.safeParse(printed).data;
  const tokens = output?.modelUsage
    ? Object.values(output.modelUsage)
        .flatMap((usage) => Object.values(usage))
        .reduce((sum, count) => sum + count, 0)
    : null;
  if (failed || !output || output.is_error) {
    const said =
      output?.errors?.join("; ") || output?.result || stderr.trim() || "";
    const ended = failed?.signal ?? failed?.code ?? "no readable result";
    return { tokens, problem: said || `Claude Code ended with ${ended}.` };
  }
  const result = resultSchema.safeParse(output.structured_output);
  return result.success
    ? { tokens, problem: null, result: result.data }
    : { tokens, problem: "Its answer did not have the asked form." };
}

/**
 * Makes a change in the notes of a company's leader, tells that leader, and keeps the item.
 * @param db - The list.
 * @param companies - The company folders of this Mac.
 * @param change - The company and the texts; the file is always that company's own notes.
 * @param now - Epoch milliseconds.
 */
function changeNotes(
  db: DatabaseSync,
  companies: string[],
  change: Result["notes"][number],
  now: number,
): void {
  const company = companies.find((folder) => folder === change.company);
  const file = company && join(company, "leader", "notes.md");
  const problem = company
    ? replaceOnce({ ...change, file })
    : "This Mac has no such company.";
  addItem(db, {
    kind: ImprovementKind.Notes,
    content: { ...change, file },
    state: problem ? ImprovementState.NotMade : ImprovementState.Made,
    note: problem,
    now,
  });
  const leader = db
    .prepare(
      "SELECT id, company_folder FROM leaders WHERE company_folder = ? AND state = 'active'",
    )
    .get(change.company) as { id: string; company_folder: string } | undefined;
  if (problem || !leader) return;
  addLeaderNews(db, {
    leader,
    kind: "notes",
    text: [
      `The office changed your notes.md: ${change.title}. What caused it: ${change.cause}`,
      "  It said:",
      ...quoteLines(change.oldText),
      "  It says now:",
      ...quoteLines(change.newText),
    ].join("\n"),
    now,
  });
}

/** The last run, whatever came of it. */
function lastRun(db: DatabaseSync): RunRow | undefined {
  return db
    .prepare("SELECT * FROM improve_runs ORDER BY id DESC LIMIT 1")
    .get() as RunRow | undefined;
}

/**
 * Says which entries of the record a run reads: those saved since the last one that a good run read, else those of the 24 hours before the first run.
 * @param db - The list.
 * @param to - The last `saved_at` it reads.
 * @param now - Epoch milliseconds.
 * @returns The condition, for the run's first message.
 */
function entriesToRead(db: DatabaseSync, to: number, now: number): string {
  const { last_read, first_start } = db
    .prepare(
      "SELECT MAX(CASE WHEN state = ? THEN read_to END) AS last_read, MIN(started_at) AS first_start FROM improve_runs",
    )
    .get(ImproveRunState.Good) as {
    last_read: number | null;
    first_start: number | null;
  };
  if (last_read !== null) {
    return `saved_at above ${last_read} and up to ${to} (epoch milliseconds; the last run read up to ${moment(last_read)})`;
  }
  // By when it was said: the first copy saves weeks of conversations at one moment.
  const from = (first_start ?? now) - EVERY_MS;
  return `at above ${from} and saved_at up to ${to} (epoch milliseconds; no run read any before, so this one starts at ${moment(from)})`;
}

/** The first message of a run: its instructions and the facts of this Mac. */
function firstMessage(options: {
  home: string;
  companies: string[];
  entries: string;
  items: ReturnType<typeof itemsForRun>;
}): string {
  const { home, companies, entries, items } = options;
  const list = (facts: object[]) =>
    facts.length ? JSON.stringify(facts, null, 1) : "none";
  return [
    readFileSync(INSTRUCTIONS, "utf8"),
    "## Facts of this run",
    `The company folders:\n${companies.map((folder) => `- ${folder}`).join("\n")}`,
    `The CLAUDE.md in each leader's folder is written new at every start from ${LEADER_INSTRUCTIONS}, so a change to the leaders' instructions belongs in that file.`,
    `Read the entries of ${listFile(listFolder(home))} with ${entries}.`,
    `What the owner answered since the last run, with what came of it:\n${list(items.answered)}`,
    `What still waits for the owner's answer:\n${list(items.open)}`,
  ].join("\n\n");
}

/**
 * The part of the office program that learns from the owner's corrections: once a day, or when the owner asks, it starts a new Claude Code run that reads what was said and answers with changes, and it makes the changes that are allowed.
 * @param options - The home folder, the office's database, this Mac, the claude binary when it is known, the clock, and where a failure is written.
 * @returns `look` does what is due now, `idle` waits for the run that is on, `stop` ends it.
 */
export function createImprover(options: {
  home: string;
  cloud: Db;
  machineId: string;
  claudePath?: string;
  now: () => number;
  log: (message: string) => void;
}) {
  const { home, cloud, machineId, now, log } = options;
  const machines = cloud.collection("machines");
  let running: { child: ChildProcess; ended: Promise<void> } | undefined;
  let looking = false;
  let stopped = false;

  /** Does something with this Mac's list and closes it; nothing on a Mac without one. */
  const withList = async (
    step: (db: DatabaseSync) => void | Promise<void>,
  ): Promise<void> => {
    const db = openList(listFolder(home));
    if (!db) return;
    try {
      await step(db);
    } finally {
      db.close();
    }
  };

  /** Writes the items and how the last run stands to the office's database. */
  const publish = async (db: DatabaseSync) => {
    await publishItems(db, cloud, machineId);
    const run = lastRun(db);
    if (!run) return;
    const improveRun: ImproveRun = {
      state: run.state,
      startedAt: new Date(run.started_at),
      endedAt: run.ended_at === null ? null : new Date(run.ended_at),
      tokens: run.tokens,
      problem: removeSecrets(run.problem),
      leftAlone: removeSecrets(run.left_alone),
    };
    await machines.updateOne({ machineId }, { $set: { improveRun } });
  };

  /** Notes how a run ended. */
  const saveEnd = (
    db: DatabaseSync,
    runId: number,
    { result, tokens, problem }: Outcome,
  ) => {
    db.prepare(
      "UPDATE improve_runs SET state = ?, ended_at = ?, tokens = ?, problem = ?, left_alone = ? WHERE id = ?",
    ).run(
      result ? ImproveRunState.Good : ImproveRunState.Failed,
      now(),
      tokens,
      problem,
      result?.leftAlone ?? null,
      runId,
    );
  };

  /** Starts a run in a program of its own, so the office goes on meanwhile. */
  const start = (db: DatabaseSync, companies: string[]) => {
    const { read_to } = db
      .prepare("SELECT COALESCE(MAX(saved_at), 0) AS read_to FROM record")
      .get() as { read_to: number };
    const entries = entriesToRead(db, read_to, now());
    const runId = Number(
      db
        .prepare(
          "INSERT INTO improve_runs (started_at, state, read_to) VALUES (?, ?, ?)",
        )
        .run(now(), ImproveRunState.Running, read_to).lastInsertRowid,
    );
    const claude = options.claudePath ?? findClaude(home);
    if (!claude) {
      const problem = "Claude Code was not found on this Mac.";
      saveEnd(db, runId, { tokens: null, problem });
      return;
    }
    const items = itemsForRun(db);
    const { $schema: _, ...answerForm } = z.toJSONSchema(resultSchema);
    const { promise: ended, resolve: end } = Promise.withResolvers<void>();
    const child = execFile(
      claude,
      [
        "-p",
        firstMessage({ home, companies, entries, items }),
        "--permission-mode",
        "auto",
        // Nobody sits at this run, so what would ask is refused.
        "--permission-prompts",
        "none",
        "--strict-mcp-config",
        "--output-format",
        "json",
        "--json-schema",
        JSON.stringify(answerForm),
        // With the owner's own "verbose" on, a list of events is printed instead of one result.
        "--settings",
        '{"verbose":false}',
      ],
      {
        cwd: listFolder(home),
        env: {
          NODE_ENV: process.env.NODE_ENV,
          HOME: home,
          USER: process.env.USER,
          PATH: process.env.PATH,
          // Otherwise Claude Code ends sub-agents that still work 10 minutes after the last turn.
          CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0",
        },
        timeout: EVERY_MS,
        maxBuffer: Number.POSITIVE_INFINITY,
      },
      (failed, stdout, stderr) => {
        running = undefined;
        if (stopped) return end();
        const outcome = readOutcome(failed, stdout, stderr);
        void withList(async (list) => {
          list.exec("BEGIN IMMEDIATE");
          try {
            for (const change of outcome.result?.notes ?? []) {
              changeNotes(list, companies, change, now());
            }
            for (const content of outcome.result?.proposals ?? []) {
              const kind = ImprovementKind.Proposal;
              addItem(list, { kind, content, now: now() });
            }
            if (outcome.result) items.markGiven(list);
            saveEnd(list, runId, outcome);
            list.exec("COMMIT");
          } catch (error) {
            list.exec("ROLLBACK");
            throw error;
          }
          await publish(list);
        })
          .catch((error: unknown) =>
            log(`saving an improving run failed: ${errorText(error)}`),
          )
          .finally(end);
      },
    );
    child.stdin?.end();
    running = { child, ended };
  };

  /** Takes the owner's answers, makes what they said yes to, starts a run when one is due or asked for, and publishes what changed. */
  const look = async () => {
    if (looking || stopped) return;
    looking = true;
    try {
      await withList(async (db) => {
        if (!running) {
          db.prepare(
            "UPDATE improve_runs SET state = ?, ended_at = ?, problem = ? WHERE state = ?",
          ).run(
            ImproveRunState.Failed,
            now(),
            "The office program stopped during the run.",
            ImproveRunState.Running,
          );
        }
        await takeAnswers(db, cloud, machineId);
        makeApproved(db);
        const companies = db
          .prepare("SELECT folder FROM companies ORDER BY folder")
          .all()
          .map((company) => String(company.folder));
        const machine = await machines.findOne(
          { machineId },
          { projection: { improveRequested: 1 } },
        );
        const asked = machine?.improveRequested === true;
        const last = lastRun(db);
        const due = !last || now() - last.started_at >= EVERY_MS;
        if (!running && !stopped && companies.length > 0 && (asked || due)) {
          // Turned off first, so one press never starts two runs.
          if (asked) {
            await machines.updateOne(
              { machineId },
              { $set: { improveRequested: false } },
            );
          }
          start(db, companies);
        }
        await publish(db);
      });
    } catch (error) {
      log(`looking for improvements failed: ${errorText(error)}`);
    } finally {
      looking = false;
    }
  };

  return {
    look,
    idle: async () => running?.ended,
    stop: () => {
      stopped = true;
      running?.child.kill();
    },
  };
}
