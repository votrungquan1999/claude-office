import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseChoiceOutput, parsePermissionOutput } from "./claude-contract";
import { derivedFrom } from "./fake-home";
import {
  answerWithChangeBeforeWrite,
  choicePayload,
  leaderWorld,
  permissionPayload,
  settlesWithin,
  until,
} from "./leader-world";
import { useLiveProcesses } from "./live-process";

/** The leader's reasons, as every answer carries them. */
const WHY = ["--why", "the owner said so", "--sure", "90"];

/** How long a held script is watched to prove it does not end. */
const HELD_MS = 800;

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

  it("is refused at level medium without the owner's words or a rule, and the script still holds the question", async () => {
    // Given an open question
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "npm publish"),
    );
    await listening.heard;

    // When the leader answers yes at level medium with neither
    const refused = await world.lead([
      "answer",
      "1",
      "yes",
      ...WHY,
      "--level",
      "medium",
    ]);

    // Then it is refused, nothing is printed and the question is still open
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain("owner's");
    expect(await settlesWithin(asked.done, HELD_MS)).toBe(false);
    expect(asked.hook.stdoutSoFar()).toBe("");
    expect(world.db.prepare("SELECT state FROM questions").get()).toMatchObject(
      { state: "open" },
    );
  });

  it("takes the owner's words for a severe question that is open or the owner's, and keeps the words, where they were said and the level", async () => {
    // Given a severe question the leader left to the owner, and another one never left
    const left = await asking("severe", "git push origin main");

    // When the leader answers without words, with a rule, with words and no place, and then with words and a place
    const bare = await left.yes("severe");
    const withRule = await left.yes("severe", "--rule", RULE);
    const noPlace = await left.yes("severe", "--owner", "yes, push it");
    expect(left.row().state).toBe("with_owner");
    const ok = await left.yes(
      "not_severe",
      "--owner",
      "yes, push it",
      "--where",
      "chat",
    );

    // Then only the last one is taken, the employee gets the yes and the record has the basis
    expect(bare.code).toBe(1);
    expect(withRule.code).toBe(1);
    expect(withRule.stdout).toContain("owner's own words");
    expect(noPlace.code).toBe(1);
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain("handed in");
    expect(parsePermissionOutput((await left.asked.done).stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow" },
      },
    });
    expect(left.row()).toMatchObject({
      state: "closed",
      closed_reason: "handed_in",
      decided_by: "owner_in_chat",
      owner_words: "yes, push it",
      owner_said_where: "chat",
      level: "severe",
      rule_text: null,
    });

    // And a severe question that was never left is refused without words too
    const open = await asking(undefined, "git push origin main");
    const refused = await open.yes("severe", "--rule", RULE);
    expect(refused.code).toBe(1);
    expect(open.row().state).toBe("open");
    const taken = await open.yes(
      "severe",
      "--owner",
      "go",
      "--where",
      "employee",
    );
    expect(taken.code).toBe(0);
    expect(open.row()).toMatchObject({ owner_said_where: "employee" });
  });

  it("takes a whole line of the rules file for medium and not severe questions, open or the owner's, never for a severe one, and keeps the rule text", async () => {
    // Given a medium question that is open and a not severe one that is the owner's
    const open = await asking();
    const owned = await asking("not_severe");

    // When rules that are not whole lines are tried, then the rule itself
    const partial = await open.yes("medium", "--rule", "Publishing a package");
    const header = await open.yes(
      "medium",
      "--rule",
      "One rule per line, in the owner's words.",
    );
    const severe = await (await asking()).yes("severe", "--rule", RULE);
    const spaced = await open.yes("medium", "--rule", `  ${RULE}  `);
    const ownedOk = await owned.yes("not_severe", "--rule", RULE);

    // Then only whole rule lines count, and the text is in the record
    expect(partial.code).toBe(1);
    expect(header.code).toBe(1);
    expect(severe.code).toBe(1);
    expect(spaced.code).toBe(0);
    expect(ownedOk.code).toBe(0);
    expect(open.row()).toMatchObject({
      decided_by: "rule",
      rule_text: RULE,
      level: "medium",
    });
    expect(owned.row()).toMatchObject({ decided_by: "rule", rule_text: RULE });
  });

  it("does not let the leader escape a refusal by naming a lower level, and a question that is the owner's by time takes a rule at medium and not at severe", async () => {
    // Given a question left as severe, one refused at severe and one left as medium
    const severe = await asking("severe");
    const refusedAtSevere = await asking();
    const medium = await asking("medium");
    const byTime = await asking();
    byTime.world.db
      .prepare(
        "UPDATE questions SET state = 'with_owner', owner_reason = 'ten_minutes'",
      )
      .run();

    // When the leader repeats with a rule and a lower level, or raises the level
    const lowerWithRule = await severe.yes("medium", "--rule", RULE);
    const lowerWithWords = await severe.yes(
      "medium",
      "--owner",
      "ok",
      "--where",
      "chat",
    );
    const first = await refusedAtSevere.yes("severe");
    const again = await refusedAtSevere.yes("medium", "--rule", RULE);
    const raised = await medium.yes("severe", "--rule", RULE);
    const timeSevere = await (async () => {
      const other = await asking();
      other.world.db
        .prepare(
          "UPDATE questions SET state = 'with_owner', owner_reason = 'ten_minutes'",
        )
        .run();
      return other.yes("severe", "--rule", RULE);
    })();
    const timeMedium = await byTime.yes("medium", "--rule", RULE);

    // Then the stored level wins everywhere
    expect(lowerWithRule.code).toBe(1);
    expect(lowerWithWords.code).toBe(0);
    expect(severe.row().level).toBe("severe");
    expect(first.code).toBe(1);
    expect(again.code).toBe(1);
    expect(refusedAtSevere.row()).toMatchObject({
      state: "open",
      level: "severe",
    });
    expect(raised.code).toBe(1);
    expect(medium.row()).toMatchObject({
      state: "with_owner",
      level: "severe",
    });
    expect(timeSevere.code).toBe(1);
    expect(timeMedium.code).toBe(0);
  });

  it("needs the owner's words or a rule for a not severe question that is the owner's, and for one the leader already refused once", async () => {
    // Given a not severe question the owner holds, and an employee asking again after a no
    const owned = await asking("not_severe");
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "rm -rf dist"),
    );
    await listening.heard;
    await world.lead([
      "answer",
      "1",
      "no",
      "Not that",
      ...WHY,
      "--level",
      "not_severe",
    ]);
    const second = await world.listen();
    const again = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "rm -rf dist"),
    );
    await second.heard;

    // When the leader answers both without words, then the second with the owner's
    const bareOwned = await owned.yes("not_severe");
    const bareAgain = await world.lead([
      "answer",
      "2",
      "yes",
      ...WHY,
      "--level",
      "not_severe",
    ]);
    const withWords = await world.lead([
      "answer",
      "2",
      "yes",
      ...WHY,
      "--level",
      "not_severe",
      "--owner",
      "fine this time",
      "--where",
      "chat",
    ]);

    // Then the bare answers are refused and the owner's words are taken
    expect(bareOwned.code).toBe(1);
    expect(bareAgain.code).toBe(1);
    expect(
      world.db.prepare("SELECT owner_only FROM questions WHERE seq = 2").get(),
    ).toEqual({ owner_only: 1 });
    expect(withWords.code).toBe(0);
    expect((await again.done).stdout).toContain('"behavior":"allow"');
  });

  it("needs the owner again when an employee repeats what the owner refused in the chat", async () => {
    // Given a command the owner refused in the leader's chat
    const { world, anna, asked } = await asking("not_severe");
    const refused = await world.lead([
      "answer",
      "1",
      "no",
      "Do not publish",
      ...WHY,
      "--level",
      "not_severe",
      "--owner",
      "no, do not publish",
      "--where",
      "chat",
    ]);
    expect(refused.code).toBe(0);
    await asked.done;

    // When the employee asks for the same again and the leader says yes on its own
    const listening = await world.listen();
    const again = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "npm publish"),
    );
    await listening.heard;
    const alone = await world.lead([
      "answer",
      "2",
      "yes",
      ...WHY,
      "--level",
      "not_severe",
    ]);

    // Then the yes is refused and the employee still waits
    expect(alone.code).toBe(1);
    expect(alone.stdout).toContain("needs the owner");
    expect(await settlesWithin(again.done, HELD_MS)).toBe(false);
  });

  it("needs the owner again after their no in the chat even when that no never reached the employee", async () => {
    // Given the owner's no, stored in the list, whose script was killed before it could print it
    const { world, anna, asked, row } = await asking(
      "not_severe",
      "npm publish",
      { OFFICE_WAIT_POLL_MS: "60000" },
    );
    const refusing = world.lead([
      "answer",
      "1",
      "no",
      "Do not publish",
      ...WHY,
      "--level",
      "not_severe",
      "--owner",
      "no, do not publish",
      "--where",
      "chat",
    ]);
    await until(() => row().state === "answered", "the stored answer");
    asked.hook.kill("SIGKILL");
    expect((await refusing).stdout).toContain("did not arrive");

    // When the employee asks for the same again and the leader says yes on its own
    const listening = await world.listen();
    const again = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "npm publish"),
    );
    await listening.heard;
    const alone = await world.lead([
      "answer",
      "2",
      "yes",
      ...WHY,
      "--level",
      "not_severe",
    ]);

    // Then the yes is refused and the employee still waits
    expect(alone.code).toBe(1);
    expect(alone.stdout).toContain("needs the owner");
    expect(await settlesWithin(again.done, HELD_MS)).toBe(false);
  });

  it("needs the owner for an equal prompt that was already open when the owner refused the first one", async () => {
    // Given two open prompts of one employee for the same command
    const { world, anna } = await asking();
    const listening = await world.listen();
    const second = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "npm publish"),
    );
    await listening.heard;

    // When the owner refuses the first and the leader says yes to the second on its own
    const refused = await world.lead([
      "answer",
      "1",
      "no",
      "Do not publish",
      ...WHY,
      "--level",
      "not_severe",
      "--owner",
      "no, do not publish",
      "--where",
      "chat",
    ]);
    expect(refused.code).toBe(0);
    const alone = await world.lead([
      "answer",
      "2",
      "yes",
      ...WHY,
      "--level",
      "not_severe",
    ]);

    // Then the yes is refused and the employee still waits
    expect(alone.code).toBe(1);
    expect(alone.stdout).toContain("needs the owner");
    expect(await settlesWithin(second.done, HELD_MS)).toBe(false);
  });

  it("needs the owner again after their no in the chat when the employee's window was cleared in between", async () => {
    // Given a command the owner refused in the leader's chat, and a /clear in that employee's window after it
    const { world, anna, asked } = await asking();
    const refused = await world.lead([
      "answer",
      "1",
      "no",
      "Do not publish",
      ...WHY,
      "--level",
      "not_severe",
      "--owner",
      "no, do not publish",
      "--where",
      "chat",
    ]);
    expect(refused.code).toBe(0);
    await asked.done;
    const cleared = randomUUID();
    world.fake.addTranscript(cleared, [derivedFrom(cleared, anna.sessionId)]);
    world.fake.updateSession(anna.sessionId, { sessionId: cleared });

    // When the employee asks for the same again and the leader says yes on its own
    const listening = await world.listen();
    const again = world.ask(
      anna,
      permissionPayload(cleared, world.company, "npm publish"),
    );
    await listening.heard;
    const alone = await world.lead([
      "answer",
      "2",
      "yes",
      ...WHY,
      "--level",
      "not_severe",
    ]);

    // Then the yes is refused and the employee still waits
    expect(alone.code).toBe(1);
    expect(alone.stdout).toContain("needs the owner");
    expect(await settlesWithin(again.done, HELD_MS)).toBe(false);
  });

  it("does not count a rule while the right is off, but takes the owner's words", async () => {
    // Given a question the owner holds and the right to answer permissions switched off
    const held = await asking("medium");
    held.world.db.prepare("UPDATE companies SET right_permissions = 0").run();

    // When the leader answers with a rule, then with the owner's words
    const rule = await held.yes("medium", "--rule", RULE);
    const words = await held.yes("medium", "--owner", "yes", "--where", "chat");

    // Then only the words are taken
    expect(rule.code).toBe(1);
    expect(words.code).toBe(0);
  });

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
      "Which size?": "small",
      "Which colour?": "blue",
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
    // Given a question let go to the employee
    const held = await asking("severe");
    await held.world.lead(["show-at-employee", "1"]);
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

describe("an answer written while the question changes under it", () => {
  const processes = useLiveProcesses();

  /** A held question with the owner's rule in place, and an answer of the leader that changes the list just before it is written. */
  async function changedBeforeWrite(
    args: string[],
    change: (db: import("node:sqlite").DatabaseSync) => void,
    write?: string,
  ) {
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "npm publish"),
    );
    await listening.heard;
    appendFileSync(join(world.company, "leader", "rules.md"), `${RULE}\n`);
    const reply = await answerWithChangeBeforeWrite(
      world,
      ["1", "yes", ...WHY, ...args],
      () => change(world.db),
      write,
    );
    return { world, asked, reply };
  }

  /** Asserts the answer was refused as changed and the question still waits unanswered. */
  async function expectRefused({
    world,
    asked,
    reply,
  }: Awaited<ReturnType<typeof changedBeforeWrite>>) {
    expect(reply.code).toBe(1);
    expect(reply.text).toContain("changed while you answered");
    expect(
      world.db.prepare("SELECT answer_json, decided_by FROM questions").get(),
    ).toEqual({ answer_json: null, decided_by: null });
    expect(await settlesWithin(asked.done, HELD_MS)).toBe(false);
  }

  it("is not stored on a rule when the question has become severe in the meantime", async () => {
    // Given an answer on a rule at level medium, and a question that turns severe just before the write
    const result = await changedBeforeWrite(
      ["--level", "medium", "--rule", RULE],
      (db) => db.prepare("UPDATE questions SET level = 'severe'").run(),
    );

    // Then the answer is refused and nothing is stored
    await expectRefused(result);
  });

  it("is not stored on a rule, and does not lower the level, when the question becomes severe just before the level is stored", async () => {
    // Given an answer on a rule at level medium, and a question that turns severe before that level is written
    const result = await changedBeforeWrite(
      ["--level", "medium", "--rule", RULE],
      (db) => db.prepare("UPDATE questions SET level = 'severe'").run(),
      "UPDATE questions SET level",
    );

    // Then the answer is refused, nothing is stored and the question stays severe
    await expectRefused(result);
    expect(
      result.world.db.prepare("SELECT level FROM questions").get(),
    ).toEqual({ level: "severe" });
  });

  it("is not stored on the leader's own judgment when the question has become medium in the meantime", async () => {
    // Given an answer on the leader's own judgment at level not_severe, and a question that turns medium just before the write
    const result = await changedBeforeWrite(["--level", "not_severe"], (db) =>
      db.prepare("UPDATE questions SET level = 'medium'").run(),
    );

    // Then the answer is refused and nothing is stored
    await expectRefused(result);
  });

  it("is not stored on the leader's own judgment when the question has become the owner's in the meantime", async () => {
    // Given an answer on the leader's own judgment, and a question that is left to the owner just before the write
    const result = await changedBeforeWrite(["--level", "not_severe"], (db) =>
      db.prepare("UPDATE questions SET state = 'with_owner'").run(),
    );

    // Then the answer is refused and nothing is stored
    await expectRefused(result);
  });
});
