import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { createList, listFolder } from "../../leader-cli/db.mjs";
import { moment } from "../../leader-cli/log.mjs";
import { leaderHireMessage } from "../../src/shared/leader-hire.mjs";
import { firstMessage as leaderStartMessage } from "../leader/prepare";
import { choicePayload, leaderWorld, until } from "./leader-world";
import { useLiveProcesses } from "./live-process";
import { useMacHarness } from "./mac-harness";

const COPY_PATH = join(process.cwd(), "leader-cli", "copy.mjs");

/** One line of the copied record. */
interface Entry {
  kind: string;
  at: number;
  session_id: string;
  folder: string;
  call_id: string | null;
  said_before: string | null;
  asked: string | null;
  said: string;
}

type World = Awaited<ReturnType<typeof leaderWorld>>;

/** Runs the real copying program against a fake home. */
async function copy(home: string) {
  await promisify(execFile)(process.execPath, [COPY_PATH], {
    env: { ...process.env, HOME: home },
  });
}

/** Everything copied so far, oldest first. */
function entries({ db }: Pick<World, "db">): Entry[] {
  return db
    .prepare("SELECT * FROM record ORDER BY at, id")
    .all() as unknown as Entry[];
}

/** When every made-up conversation starts: an hour ago. */
const STARTED_AT = Date.now() - 3_600_000;

/** Writes the lines of one conversation in the form Claude Code saves them, one second apart. */
function lines(cwd: string) {
  let at = STARTED_AT;
  const line = (fields: object) => {
    at += 1000;
    return {
      cwd,
      uuid: randomUUID(),
      timestamp: new Date(at).toISOString(),
      ...fields,
    };
  };
  const user = (content: unknown, fields: object = {}) =>
    line({ type: "user", message: { role: "user", content }, ...fields });
  return {
    line,
    user,
    typed: (text: string, fields: object = {}) =>
      user(text, { origin: { kind: "human" }, ...fields }),
    says: (text: string) =>
      line({
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text }] },
      }),
    calls: (id: string, name: string, input: object) =>
      line({
        type: "assistant",
        message: {
          id: `msg_${id}`,
          role: "assistant",
          content: [{ type: "tool_use", id, name, input }],
        },
      }),
    result: (id: string, fields: object) =>
      user(
        [{ type: "tool_result", tool_use_id: id, content: "SECRET OUTPUT" }],
        fields,
      ),
    sends: (id: string, messageId: string) =>
      user([{ type: "tool_result", tool_use_id: id, content: [] }], {
        toolUseResult: { success: true, msg_id: messageId },
      }),
    /** The mark of a message from another session. */
    from: (messageId: string, body: string) => ({
      kind: "peer",
      msg_id: messageId,
      body,
    }),
  };
}

const BY_OWNER = {
  decision: "accept",
  source: "user_temporary",
  grantScope: "once",
};

describe("the record of what was said", () => {
  const processes = useLiveProcesses();

  it("holds the owner's answers and typed messages word for word, and nothing a program decided or wrote or that is older than a year", async () => {
    // Given a list made before there was a record, and an old conversation with answers, typed messages and lines of programs
    const world = await leaderWorld(processes);
    world.db.exec("DROP TABLE record");
    const cwd = join(world.company, "shop");
    const c = lines(cwd);
    const questions = [
      { question: "Which colour?", options: [{ label: "blue" }] },
    ];
    const sessionId = randomUUID();
    world.fake.addTranscript(sessionId, [
      { type: "mode", sessionId },
      c.typed("typed long ago", { timestamp: "2020-01-01T08:00:00Z" }),
      c.says("Two colours fit the logo."),
      c.calls("toolu_box", "AskUserQuestion", { questions }),
      c.result("toolu_box", {
        toolUseResult: {
          questions,
          answers: { "Which colour?": "blue, dark" },
        },
      }),
      c.calls("toolu_skipped", "AskUserQuestion", { questions }),
      c.result("toolu_skipped", {
        toolUseResult: "User rejected tool use",
        toolDenialKind: "user-rejected",
      }),
      c.calls("toolu_yes", "Bash", { command: "rm old.txt" }),
      c.result("toolu_yes", {
        toolUseResult: { stdout: "SECRET OUTPUT" },
        permissionDecision: BY_OWNER,
      }),
      c.calls("toolu_auto", "Bash", { command: "ls" }),
      c.result("toolu_auto", {
        toolUseResult: { stdout: "SECRET OUTPUT" },
        permissionDecision: { decision: "accept", source: "config" },
      }),
      c.calls("toolu_refused", "Bash", { command: "cd / && ls" }),
      c.result("toolu_refused", {
        toolUseResult: "Error: refused",
        toolDenialKind: "user-rejected",
        permissionDecision: { decision: "reject", source: "config" },
      }),
      c.says("The page is ready. Shall I go on with the footer?"),
      c.user("a job ended", { origin: { kind: "task-notification" } }),
      c.says("The job is done too."),
      ...[false, true].map((woken) =>
        c.typed(
          leaderStartMessage({
            folder: world.company,
            rights: {
              questions: true,
              permissions: true,
              plans: true,
              forms: true,
              next: true,
            },
            woken,
          }),
        ),
      ),
      c.typed("yes, and\nuse the short name"),
      c.line({
        type: "attachment",
        attachment: {
          type: "queued_command",
          prompt: [{ type: "text", text: "wait, not yet" }],
          origin: { kind: "human" },
        },
      }),
      c.typed("Summary of the conversation", { isCompactSummary: true }),
    ]);

    // When it is copied
    await copy(world.fake.home);

    // Then exactly the owner's own answers and words are there, each with all that the employee wrote since the owner last typed
    const wrote = [
      "Two colours fit the logo.",
      "The page is ready. Shall I go on with the footer?",
      "The job is done too.",
    ];
    const copied = entries(world);
    expect(
      copied.map((entry) => ({
        kind: entry.kind,
        call: entry.call_id,
        before: entry.said_before,
        asked: JSON.parse(entry.asked ?? "null"),
        said: entry.kind === "answer" ? JSON.parse(entry.said) : entry.said,
      })),
    ).toEqual([
      {
        kind: "answer",
        call: "toolu_box",
        before: wrote[0],
        asked: { tool: "AskUserQuestion", input: { questions } },
        said: { answers: { "Which colour?": "blue, dark" } },
      },
      {
        kind: "answer",
        call: "toolu_skipped",
        before: wrote[0],
        asked: { tool: "AskUserQuestion", input: { questions } },
        said: { toolDenialKind: "user-rejected" },
      },
      {
        kind: "answer",
        call: "toolu_yes",
        before: wrote[0],
        asked: { tool: "Bash", input: { command: "rm old.txt" } },
        said: { permissionDecision: BY_OWNER },
      },
      {
        kind: "typed",
        call: null,
        before: wrote.join("\n\n"),
        asked: null,
        said: "yes, and\nuse the short name",
      },
      {
        kind: "typed",
        call: null,
        before: null,
        asked: null,
        said: "wait, not yet",
      },
    ]);
    expect(copied[0]).toMatchObject({
      session_id: sessionId,
      folder: cwd,
      at: STARTED_AT + 4000,
    });

    // And when the conversation goes on and is copied again, only the new message is added
    appendFileSync(
      join(
        world.fake.home,
        ".claude/projects/-work-project",
        `${sessionId}.jsonl`,
      ),
      `${JSON.stringify(c.typed("now go on"))}\n`,
    );
    await copy(world.fake.home);
    expect(entries(world).map((entry) => entry.said)).toEqual([
      ...copied.map((entry) => entry.said),
      "now go on",
    ]);
  });

  it("holds every message of the leader with what the employee said before it, also one from before a /clear and the first message of a hire", async () => {
    // Given a leader that sent one message before a /clear and one after it, and an ordinary session that sent one too
    const world = await leaderWorld(processes);
    const own = lines(join(world.company, "leader"));
    world.fake.addTranscript(randomUUID(), [
      own.typed("tell Anna to run the tests"),
      own.calls("toolu_1", "SendMessage", { message: "run the tests" }),
      own.sends("toolu_1", "message-1"),
    ]);
    world.fake.addTranscript(world.leader.session_id, [
      own.calls("toolu_2", "SendMessage", { message: "then stop" }),
      own.sends("toolu_2", "message-2"),
    ]);
    const other = lines(world.company);
    world.fake.addTranscript(randomUUID(), [
      other.calls("toolu_3", "SendMessage", { message: "hello" }),
      other.sends("toolu_3", "message-3"),
    ]);
    // And all of that is copied before the busy employee receives any of it
    await copy(world.fake.home);

    // When an employee receives them, one of them while it works, and a hire starts with the leader's first message
    const anna = lines(world.company);
    const annaId = randomUUID();
    world.fake.addTranscript(annaId, [
      anna.says("The code is ready."),
      anna.user("<cross-session-message>run the tests", {
        origin: anna.from("message-1", "run the tests"),
      }),
      anna.says("All tests pass."),
      anna.user("<cross-session-message>hello", {
        origin: anna.from("message-3", "hello"),
      }),
      anna.says("I said hello back."),
      anna.line({
        type: "attachment",
        attachment: {
          type: "queued_command",
          prompt: "<cross-session-message>then stop",
          origin: anna.from("message-2", "then stop"),
        },
      }),
    ]);
    const hired = lines(world.company);
    const hiredId = randomUUID();
    const firstMessage = leaderHireMessage("acme leader", "write the page");
    world.fake.addTranscript(hiredId, [hired.typed(firstMessage)]);
    await copy(world.fake.home);

    // Then the leader's messages are there, each with the employee's words since the one before, and the ordinary session's is not
    const messages = entries(world).filter((entry) => entry.kind !== "typed");
    expect(
      messages.map(({ kind, session_id, said_before, said }) => ({
        kind,
        session_id,
        said_before,
        said,
      })),
    ).toEqual([
      {
        kind: "leader",
        session_id: hiredId,
        said_before: null,
        said: firstMessage,
      },
      {
        kind: "leader",
        session_id: annaId,
        said_before: "The code is ready.",
        said: "run the tests",
      },
      {
        kind: "leader",
        session_id: annaId,
        said_before: "All tests pass.\n\nI said hello back.",
        said: "then stop",
      },
    ]);
  });

  it("holds a message that a sub-agent of the leader sent like the leader's own, and not one from an ordinary session's sub-agent", async () => {
    // Given a leader and an ordinary session, each with a sub-agent that sent a message to an employee
    const world = await leaderWorld(processes);
    const ordinaryId = randomUUID();
    for (const [sessionId, cwd, messageId] of [
      [world.leader.session_id, join(world.company, "leader"), "message-1"],
      [ordinaryId, world.company, "message-2"],
    ] as const) {
      const own = lines(cwd);
      world.fake.addTranscript(sessionId, [own.says("My helper writes.")]);
      const helper = lines(cwd);
      world.fake.addTranscript(
        "agent-a1",
        [
          helper.calls("toolu_1", "SendMessage", { message: "go on" }),
          helper.sends("toolu_1", messageId),
        ],
        join("-work-project", sessionId, "subagents"),
      );
    }
    const anna = lines(world.company);
    const annaId = randomUUID();
    world.fake.addTranscript(annaId, [
      anna.says("Which one first?"),
      anna.user("<cross-session-message>the footer", {
        origin: anna.from("message-1", "the footer"),
      }),
      anna.user("<cross-session-message>hello", {
        origin: anna.from("message-2", "hello"),
      }),
    ]);

    // When the conversations are copied
    await copy(world.fake.home);

    // Then only the message of the leader's sub-agent is there
    expect(
      entries(world).map(({ kind, session_id, said_before, said }) => ({
        kind,
        session_id,
        said_before,
        said,
      })),
    ).toEqual([
      {
        kind: "leader",
        session_id: annaId,
        said_before: "Which one first?",
        said: "the footer",
      },
    ]);
  });
});

describe("what the leader reads in the record", () => {
  const processes = useLiveProcesses();

  it("shows the owner's answer beside the leader's guess, and what was said in the company in order of time", async () => {
    // Given an employee that asks a question, which the leader leaves to the owner with its guess
    const world = await leaderWorld(processes);
    world.fake.updateSession(world.leader.session_id, { status: "busy" });
    const anna = await world.addEmployee("Anna");
    const c = lines(world.company);
    const file = join(
      world.fake.home,
      ".claude/projects/-work-project",
      `${anna.sessionId}.jsonl`,
    );
    const questions = [
      { question: "Which colour?", options: [{ label: "blue" }] },
      { question: "Which size?", options: [{ label: "big" }] },
    ];
    world.fake.addTranscript(anna.sessionId, [
      c.typed("make the shop page"),
      c.says("Two colours fit the logo."),
      c.calls("toolu_box", "AskUserQuestion", { questions }),
    ]);
    const asked = world.ask(anna, {
      ...choicePayload(anna.sessionId, world.company, questions),
      transcript_path: file,
    });
    await until(
      () =>
        world.db
          .prepare("SELECT 1 FROM questions WHERE call_ids IS NOT NULL")
          .get() !== undefined,
      "the call to be found",
    );
    const left = await world.lead(
      ["leave", "1", "--situation", "The shop page is new."].concat([
        "--guess",
        "blue",
        "--sure",
        "80",
        "--why",
        "the logo is blue",
      ]),
    );
    expect(left.code).toBe(0);

    // When the owner answers one of its two questions at the employee and skips the other
    const answer = c.result("toolu_box", {
      toolUseResult: {
        questions,
        answers: { "Which colour?": "dark red" },
        annotations: { "Which size?": { unanswered: "skipped" } },
      },
      permissionDecision: BY_OWNER,
    });
    appendFileSync(
      file,
      [answer, c.says("The page is red now."), c.typed("good, now the footer")]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(""),
    );
    await asked.done;

    // Then the log says that the answer is not copied yet, and after the copy it shows it beside the guess
    expect((await world.lead(["log", "--id", "1"])).stdout).toContain(
      "not copied yet",
    );
    const bob = lines(join(world.company, "blog"));
    world.fake.addTranscript(randomUUID(), [bob.typed("write about the shop")]);
    const outside = lines(world.fake.makeFolder("other"));
    world.fake.addTranscript(randomUUID(), [outside.typed("not for acme")]);
    await copy(world.fake.home);
    const shown = (await world.lead(["log", "--id", "1"])).stdout;
    expect(shown).toContain('Situation: "The shop page is new."');
    expect(shown).toContain(
      'The leader\'s guess: "blue", how sure: "80", why: "the logo is blue"',
    );
    expect(shown).toContain('The owner\'s answer at the employee: "dark red"');
    expect(shown).toContain(
      'The owner\'s answer at the employee: "not answered (skipped)"',
    );
    expect(shown).not.toContain("not copied yet");

    // And also when the leader was gone before the owner answered
    world.db.exec(
      "UPDATE questions SET closed_reason = 'leader_gone', decided_by = 'nobody'",
    );
    const afterwards = (await world.lead(["log", "--id", "1"])).stdout;
    expect(afterwards).toContain(
      "its leader went away; it was answered at the employee",
    );
    expect(afterwards).toContain(
      'The owner\'s answer at the employee: "dark red"',
    );
    expect(afterwards).not.toContain("decided by nobody");

    // And the history of the employee has its texts, oldest first
    const ofAnna = await world.lead(["history", "Anna"]);
    expect(ofAnna.code).toBe(0);
    const places = [
      "make the shop page",
      "Two colours fit the logo.",
      "Which colour?",
      "dark red",
      "The page is red now.",
      "good, now the footer",
    ].map((text) => ofAnna.stdout.indexOf(text));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(ofAnna.stdout).not.toContain("write about the shop");

    // And without a name it has those of the whole company, and none from outside
    const all = (await world.lead(["history"])).stdout;
    expect(all).toContain("good, now the footer");
    expect(all).toContain("write about the shop");
    expect(all).not.toContain("not for acme");

    // And with a start time only what was said from then on, for one employee or for all
    world.db.exec(
      "UPDATE record SET at = at - 172800000 WHERE said = 'make the shop page'",
    );
    const yesterday = moment(Date.now() - 86_400_000);
    for (const who of [["Anna"], []]) {
      const later = await world.lead(["history", ...who, "--since", yesterday]);
      expect(later.code).toBe(0);
      expect(later.stdout).toContain("good, now the footer");
      expect(later.stdout).not.toContain("make the shop page");
    }
  });
});

describe("the office program and the record", () => {
  const mac = useMacHarness();

  it("copies the conversations soon after its start and again and again, while no leader runs", async () => {
    // Given a Mac with a leader's list and a conversation
    const c = lines("/work/acme");
    const sessionId = randomUUID();
    const { fake } = await mac.setUpMac("machine-air", "Air", {
      beforeStart: (home) => {
        createList(listFolder(home.home)).close();
        home.addTranscript(sessionId, [c.typed("the first message")]);
      },
      copyMs: 300,
    });
    const db = createList(listFolder(fake.home));
    const said = () => entries({ db }).map((entry) => entry.said);

    // When the office program has run for a moment, then the message is copied
    await until(() => said().length === 1, "the first copy");

    // And a message that comes later is copied too
    appendFileSync(
      join(fake.home, ".claude/projects/-work-project", `${sessionId}.jsonl`),
      `${JSON.stringify(c.typed("a later message"))}\n`,
    );
    await until(() => said().length === 2, "a later copy");
    expect(said()).toEqual(["the first message", "a later message"]);
    db.close();
  });
});
