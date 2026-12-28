import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseChoiceOutput } from "./claude-contract";
import {
  choicePayload,
  leaderWorld,
  permissionPayload,
  settlesWithin,
  until,
} from "./leader-world";
import { useLiveProcesses } from "./live-process";

/** The leader's reasons, as every answer carries them. */
const WHY = ["--why", "the owner said so", "--sure", "90"];

/** One rule line in the owner's rules file. */
const RULE = "Publishing a package from this folder is fine";

describe("an answer to a question that needs the owner", () => {
  const processes = useLiveProcesses();

  /** A company with one employee asking to run a command; the question is left to the owner at the level when one is given. */
  async function asking(
    level?: string,
    command = "npm publish",
    env: Record<string, string> = {},
  ) {
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, command),
      env,
    );
    await listening.heard;
    // The leader is at work on it, however long a busy Mac takes for the rest of the test.
    world.fake.updateSession(world.leader.session_id, { status: "busy" });
    if (level) {
      const left = await world.lead([
        "leave",
        "1",
        "--level",
        level,
        "--guess",
        "Probably fine",
      ]);
      expect(left.code).toBe(0);
    }
    appendFileSync(join(world.company, "leader", "rules.md"), `${RULE}\n`);
    /** Answers question 1 with yes at a level, plus the extra words. */
    const yes = (answerLevel: string, ...extra: string[]) =>
      world.lead([
        "answer",
        "1",
        "yes",
        ...WHY,
        "--level",
        answerLevel,
        ...extra,
      ]);
    const row = () =>
      world.db.prepare("SELECT * FROM questions WHERE seq = 1").get() as Record<
        string,
        unknown
      >;
    return { world, asked, yes, row, anna };
  }

  it("answers all questions of a prompt with the owner's words, and refuses an answer that covers only one", async () => {
    // Given a prompt of two questions that is the owner's
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const questions = [
      {
        question: "Which size?",
        options: [{ label: "small" }, { label: "large" }],
      },
      {
        question: "Which colour?",
        options: [{ label: "red" }, { label: "blue" }],
      },
    ];
    const asked = world.ask(
      anna,
      choicePayload(anna.sessionId, world.company, questions),
    );
    await listening.heard;
    await world.lead([
      "leave",
      "1",
      "--level",
      "severe",
      "--mine",
      "1",
      "--guess",
      "small",
      "--guess",
      "red",
    ]);
    const args = [
      "--why",
      "owner",
      "--level",
      "severe",
      "--sure",
      "90",
      "--owner",
      "small and red",
      "--where",
      "chat",
    ];

    // When one pick is given, then both
    const one = await world.lead(["answer", "1", "choose", "small", ...args]);
    expect(await settlesWithin(asked.done, 500)).toBe(false);
    const both = await world.lead([
      "answer",
      "1",
      "choose",
      "small",
      "blue",
      ...args,
    ]);

    // Then the first is refused and the prompt gets the original questions with both answers
    expect(one.code).toBe(1);
    expect(both.code).toBe(0);
    const out = parseChoiceOutput((await asked.done).stdout);
    expect(out.hookSpecificOutput.decision.updatedInput.questions).toEqual(
      questions,
    );
    expect(out.hookSpecificOutput.decision.updatedInput.answers).toEqual({
      "Which size?":
        'small (picked by your leader from the owner\'s words: "small and red")',
      "Which colour?":
        'blue (picked by your leader from the owner\'s words: "small and red")',
    });
  });

  it("says the chat cannot deliver when the script has ended, with the link, and keeps the owner's words", async () => {
    // Given a question the owner holds whose script is killed
    const held = await asking("severe");
    held.world.fake.updateSession(held.anna.sessionId, {
      bridgeSessionId: "session_abc123",
    });
    held.asked.hook.kill("SIGKILL");
    await held.asked.done;

    // When the leader answers with the owner's words
    const answer = await held.yes(
      "severe",
      "--owner",
      "yes do it",
      "--where",
      "chat",
    );

    // Then it says nothing was sent, gives the link and the record keeps the words
    expect(answer.code).toBe(1);
    expect(answer.stdout).toContain("cannot deliver");
    expect(answer.stdout).not.toContain("handed in to the employee");
    expect(answer.stdout).toContain("https://claude.ai/code/session_abc123");
    expect(held.row()).toMatchObject({
      state: "closed",
      closed_reason: "script_killed",
      owner_words: "yes do it",
      owner_said_where: "chat",
    });
  });

  it("says the answer did not arrive when the script ends after the answer was stored, and closes the question", async () => {
    // Given a script that looks at the list so rarely that it cannot print in time
    const held = await asking("medium", "npm publish", {
      OFFICE_WAIT_POLL_MS: "60000",
    });

    // When it is killed between the stored answer and the hand-in
    const answering = held.yes("medium", "--owner", "yes", "--where", "chat");
    await until(() => held.row().state === "answered", "the stored answer");
    held.asked.hook.kill("SIGKILL");
    const answer = await answering;

    // Then the reply says so and the record does not stay on "answered"
    expect(answer.code).toBe(1);
    expect(answer.stdout).toContain("did not arrive");
    expect(answer.stdout).toContain("has ended");
    expect(held.row()).toMatchObject({
      state: "closed",
      closed_reason: "script_killed",
      handed_in_at: null,
    });
  });

  it("says how a closed question was closed and adds the owner's words to the record without changing the rest", async () => {
    // Given a question that an earlier version let go to the employee
    const held = await asking("severe");
    held.world.db
      .prepare(
        "UPDATE questions SET state = 'closed', closed_reason = 'let_go', decided_by = 'nobody', closed_at = ?",
      )
      .run(Date.now());
    await held.asked.done;
    const before = held.row();

    // When the leader answers with the owner's words
    const answer = await held.yes(
      "severe",
      "--owner",
      "yes",
      "--where",
      "chat",
    );

    // Then it says how it closed and only the words were added
    expect(answer.code).toBe(1);
    expect(answer.stdout).toContain("let go");
    expect(held.row()).toEqual({
      ...before,
      owner_words: "yes",
      owner_said_where: "chat",
      rev: (before.rev as number) + 1,
    });
  });

  it("does not say it was passed on when the list cannot be written", async () => {
    // Given a list that refuses to store an answer
    const held = await asking("medium");
    held.world.db.exec(
      "CREATE TRIGGER no_answers BEFORE UPDATE ON questions WHEN NEW.state = 'answered' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );

    // When the leader answers with the owner's words
    const answer = await held.yes(
      "medium",
      "--owner",
      "yes",
      "--where",
      "chat",
    );

    // Then nothing is handed in and the reply says so
    expect(answer.code).toBe(1);
    expect(answer.stdout).toContain("nothing was handed in");
    expect(held.row().state).toBe("with_owner");
    expect(held.asked.hook.stdoutSoFar()).toBe("");

    // And the same when already the level cannot be stored
    const open = await asking();
    open.world.db.exec(
      "CREATE TRIGGER no_level BEFORE UPDATE OF level ON questions BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    const second = await open.yes(
      "medium",
      "--owner",
      "yes",
      "--where",
      "chat",
    );
    expect(second.code).toBe(1);
    expect(second.stdout).toContain("nothing was handed in");
    expect(open.row().state).toBe("open");
  });

  it.each([
    ["every change", "BEFORE UPDATE ON questions"],
    ["only the owner's words", "BEFORE UPDATE OF owner_words ON questions"],
  ])(
    "says the list cannot be written, with the link, when the script has ended and the list refuses %s",
    async (_name, refused) => {
      // Given a question whose script has ended and a list that refuses the write
      const held = await asking();
      held.asked.hook.kill("SIGKILL");
      await held.asked.done;
      held.world.db.exec(
        `CREATE TRIGGER no_write ${refused} BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
      );

      // When the leader answers with the owner's words
      const answer = await held.yes(
        "medium",
        "--owner",
        "yes",
        "--where",
        "chat",
      );

      // Then the reply says the list cannot be written and where the owner can answer, with no error trace
      expect(answer.code).toBe(1);
      expect(answer.stdout).toContain("The list cannot be written");
      expect(answer.stdout).toContain(
        "The owner can answer question 1 at the employee",
      );
      expect(answer.stdout).not.toContain("disk full");
      expect(answer.stderr).not.toContain("disk full");
    },
  );

  it("does not send the owner to a prompt that is already answered when the list cannot keep their words", async () => {
    // Given a question that was answered and handed in, and a list that refuses to keep the owner's words
    const held = await asking();
    const first = await held.yes("not_severe");
    expect(first.code).toBe(0);
    held.world.db.exec(
      "CREATE TRIGGER no_words BEFORE UPDATE OF owner_words ON questions BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );

    // When the leader answers it again with the owner's words
    const answer = await held.yes(
      "medium",
      "--owner",
      "yes",
      "--where",
      "chat",
    );

    // Then the reply says how the question ended and that the words are not in the record
    expect(answer.code).toBe(1);
    expect(answer.stdout).toContain("already answered and handed in");
    expect(answer.stdout).toContain("the owner's words could not be kept");
    expect(answer.stdout).not.toContain("at the employee");
  });
});
