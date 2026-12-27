import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { remoteLink } from "../../leader-cli/sessions.mjs";
import { remoteControlUrl } from "../../src/office/remoteControl";
import {
  choicePayload,
  leaderWorld,
  permissionPayload,
  settlesWithin,
} from "./leader-world";
import { useLiveProcesses } from "./live-process";

/** How long a held script is watched to prove it does not end. */
const HELD_MS = 1500;

describe("a question the leader leaves to the owner", () => {
  const processes = useLiveProcesses();

  it("stays held after its thinking time is over, while the leader answers another employee", async () => {
    // Given two employees; the first one asks something severe and the leader leaves it to the owner
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const bob = await world.addEmployee("Bob");
    const listening = await world.listen();
    const annaAsks = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "git push origin main"),
    );
    await listening.heard;
    const left = await world.lead([
      "leave",
      "1",
      "--level",
      "severe",
      "--guess",
      "Probably fine, it is the release branch",
    ]);
    expect(left.code).toBe(0);

    // When its thinking time lies in the past and the second employee asks and gets an answer
    world.db
      .prepare("UPDATE questions SET think_until = ?")
      .run(Date.now() - 60_000);
    const secondListening = await world.listen();
    const bobAsks = world.ask(
      bob,
      permissionPayload(bob.sessionId, world.company, "touch other"),
    );
    await secondListening.heard;
    const answer = await world.lead([
      "answer",
      "2",
      "yes",
      "--why",
      "harmless",
      "--level",
      "not_severe",
      "--sure",
      "95",
    ]);
    expect(answer.code).toBe(0);
    expect((await bobAsks.done).stdout).toContain('"behavior":"allow"');

    // Then the first question is still held, with the owner, and its script printed nothing
    expect(await settlesWithin(annaAsks.done, HELD_MS)).toBe(false);
    expect(annaAsks.hook.stdoutSoFar()).toBe("");
    expect(
      world.db
        .prepare(
          "SELECT state, owner_reason, level FROM questions WHERE seq = 1",
        )
        .get(),
    ).toMatchObject({
      state: "with_owner",
      owner_reason: "left",
      level: "severe",
    });
  });

  it("gives the leader the text for the owner: who asks, the link to the employee and the guess", async () => {
    // Given an employee with Remote Control that is at its prompt
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.fake.updateSession(anna.sessionId, {
      status: "waiting",
      bridgeSessionId: "session_abc123",
    });
    const listening = await world.listen();
    world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "git push origin main"),
    );
    await listening.heard;

    // When the leader leaves its question to the owner
    const left = await world.lead([
      "leave",
      "1",
      "--level",
      "severe",
      "--guess",
      "Yes, push it; it is the release branch",
    ]);

    // Then the reply has who asks, where, the link and the guess
    expect(left.code).toBe(0);
    expect(left.stdout).toContain("Anna");
    expect(left.stdout).toContain(world.company);
    expect(left.stdout).toContain("https://claude.ai/code/session_abc123");
    expect(left.stdout).toContain("Yes, push it; it is the release branch");

    // And it does not say that the question may be invisible at the employee
    expect(left.stdout).not.toContain("may not show at the employee");
  });

  it("tells the owner to open the session on the Mac when there is no link, and that a question with no prompt on screen may not show at the employee", async () => {
    // Given an employee without Remote Control whose status is not at a prompt
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.fake.updateSession(anna.sessionId, { status: "busy" });
    const listening = await world.listen();
    world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "git push origin main"),
    );
    await listening.heard;

    // When the leader leaves its question to the owner
    const left = await world.lead([
      "leave",
      "1",
      "--level",
      "medium",
      "--guess",
      "Looks fine",
    ]);

    // Then there is no link, but the name, the folder and where to go
    expect(left.code).toBe(0);
    expect(left.stdout).not.toContain("https://");
    expect(left.stdout).toContain("Anna");
    expect(left.stdout).toContain(world.company);
    expect(left.stdout).toContain("open the session on the Mac");

    // And the text says that it may not show at the employee
    expect(left.stdout).toContain("It may not show at the employee");

    // And the question is held all the same
    expect(world.db.prepare("SELECT state FROM questions").get()).toMatchObject(
      { state: "with_owner" },
    );
  });

  it("keeps a whole prompt open when one of its questions is the owner's, and the text names that one and lists the suggestions for the others", async () => {
    // Given a prompt with a deploy question and two small ones
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.fake.updateSession(anna.sessionId, { status: "waiting" });
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      choicePayload(anna.sessionId, world.company, [
        {
          question: "Which button colour?",
          options: [{ label: "blue" }, { label: "green" }],
        },
        {
          question: "Deploy to production now?",
          options: [{ label: "yes" }, { label: "later" }],
        },
        {
          question: "Which font?",
          options: [{ label: "serif" }, { label: "sans" }],
        },
      ]),
    );
    await listening.heard;

    // When the leader leaves it with one guess per question and says the second one is the owner's
    const left = await world.lead([
      "leave",
      "1",
      "--level",
      "severe",
      "--mine",
      "2",
      "--guess",
      "blue",
      "--guess",
      "later, the tests are not green yet",
      "--guess",
      "sans",
    ]);

    // Then the text names the owner's question and gives the suggestions for the others
    expect(left.code).toBe(0);
    expect(left.stdout).toContain("Deploy to production now?");
    expect(left.stdout).toContain("later, the tests are not green yet");
    expect(left.stdout).toContain("Which button colour?");
    expect(left.stdout).toContain("blue");
    expect(left.stdout).toContain("Which font?");
    expect(left.stdout).toContain("sans");

    // And the whole prompt stays open and unanswered
    expect(await settlesWithin(asked.done, 500)).toBe(false);
    const row = world.db
      .prepare("SELECT state, answer_json, parts FROM questions")
      .get() as { state: string; answer_json: string | null; parts: string };
    expect(row).toMatchObject({ state: "with_owner", answer_json: null });
    expect(
      JSON.parse(row.parts).map((part: { guess: string }) => part.guess),
    ).toEqual(["blue", "later, the tests are not green yet", "sans"]);
  });

  it("stays held after the employee is given back, and can still be told about again", async () => {
    // Given a question with the owner and another one the leader has not decided
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const owners = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "git push origin main"),
    );
    await listening.heard;
    await world.lead([
      "leave",
      "1",
      "--level",
      "severe",
      "--guess",
      "Looks fine",
    ]);
    const second = await world.listen();
    const undecided = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "touch other"),
    );
    await second.heard;

    // When the leader gives the employee back
    const gaveBack = await world.lead(["give-back", "Anna"]);
    expect(gaveBack.code).toBe(0);

    // Then the undecided question goes back to the owner at the employee, and the one with the owner stays held
    expect(await settlesWithin(undecided.done, 5000)).toBe(true);
    expect((await undecided.done).stdout).toBe("");
    expect(await settlesWithin(owners.done, HELD_MS)).toBe(false);
    expect(
      world.db
        .prepare("SELECT seq, state, closed_reason FROM questions ORDER BY seq")
        .all(),
    ).toMatchObject([
      { seq: 1, state: "with_owner", closed_reason: null },
      { seq: 2, state: "closed", closed_reason: "given_back" },
    ]);
  });

  it("ends its script without output when the leader closes, and the owner's prompt at the employee stays", async () => {
    // Given a question with the owner
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "git push origin main"),
    );
    await listening.heard;
    await world.lead([
      "leave",
      "1",
      "--level",
      "severe",
      "--guess",
      "Looks fine",
    ]);
    expect(await settlesWithin(asked.done, 500)).toBe(false);

    // When the leader's process ends
    await world.claude.kill();

    // Then the script ends without output and the question is closed as leader gone
    const result = await asked.done;
    expect(result).toMatchObject({ code: 0, stdout: "" });
    expect(
      world.db.prepare("SELECT state, closed_reason FROM questions").get(),
    ).toMatchObject({ state: "closed", closed_reason: "leader_gone" });
  });

  it("is not left to the owner in the chat when its script has ended: the leader is told where the owner can answer", async () => {
    // Given a question the leader has heard, whose script was killed
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    world.fake.updateSession(anna.sessionId, {
      bridgeSessionId: "session_abc123",
    });
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "git push origin main"),
    );
    await listening.heard;
    asked.hook.kill("SIGKILL");
    await asked.done;

    // When the leader leaves it to the owner
    const left = await world.lead([
      "leave",
      "1",
      "--level",
      "severe",
      "--guess",
      "Looks fine",
    ]);

    // Then it is refused with the link, never offers an answer in the chat, and the question is closed
    expect(left.code).toBe(1);
    expect(left.stdout).toContain("https://claude.ai/code/session_abc123");
    expect(left.stdout).not.toContain("may not show at the employee");
    expect(
      world.db.prepare("SELECT state, closed_reason FROM questions").get(),
    ).toMatchObject({ state: "closed", closed_reason: "script_killed" });
  });

  it("keeps what the leader thought each time it left the question, and the owner's rules whenever they changed", async () => {
    // Given an employee that asks two questions in one prompt, and one rule of the owner
    const world = await leaderWorld(processes);
    const rules = join(world.company, "leader", "rules.md");
    writeFileSync(rules, "Always allow ls\n");
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    world.ask(
      anna,
      choicePayload(anna.sessionId, world.company, [
        { question: "Which colour?", options: [{ label: "blue" }] },
        { question: "Which size?", options: [{ label: "big" }] },
      ]),
    );
    await listening.heard;

    // When the leader leaves it with its notes, again with another guess after the rules changed, and once without notes
    const first = await world.lead([
      "leave",
      "1",
      "--situation",
      "She builds the shop page.",
      "--guess",
      "blue",
      "--sure",
      "80",
      "--why",
      "the logo is blue",
      "--guess",
      "big",
    ]);
    writeFileSync(rules, "Always allow ls\nNever red\n");
    const second = await world.lead(["leave", "1", "--guess", "dark blue"]);
    const third = await world.lead(["leave", "1"]);

    // Then every time is kept as it was said
    expect([first.code, second.code, third.code]).toEqual([0, 0, 0]);
    const kept = (kind: string) =>
      world.db
        .prepare("SELECT detail FROM log WHERE kind = ? ORDER BY id")
        .all(kind)
        .map((row) => JSON.parse((row as { detail: string }).detail));
    expect(kept("leave")).toMatchObject([
      {
        situation: "She builds the shop page.",
        guesses: [
          { guess: "blue", sure: "80", why: "the logo is blue" },
          { guess: "big" },
        ],
      },
      { guesses: [{ guess: "dark blue" }] },
      { guesses: [] },
    ]);

    // And the rules are kept once per text, not once per command
    expect(kept("rules")).toEqual([
      { text: "Always allow ls\n" },
      { text: "Always allow ls\nNever red\n" },
    ]);
  });
});

describe("the link to an employee's session", () => {
  it("is built by the leader's commands exactly as the office page builds it", () => {
    // Given ids with spaces, path and query characters, accents, and none
    const ids = [
      "session_abc123",
      "  session_padded  ",
      "a b",
      "ü/ber",
      "q?x",
      "h#x",
      "",
      "   ",
      undefined,
    ];

    // When both builders get each id
    for (const id of ids) {
      // Then they agree, including on the ids that get no link
      expect(remoteLink(id) ?? null).toBe(remoteControlUrl(id));
    }
  });
});
