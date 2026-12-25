import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { releaseIfSwitchedOff } from "../../leader-cli/questions.mjs";
import {
  choicePayload,
  leaderWorld,
  permissionPayload,
  settlesWithin,
} from "./leader-world";
import { useLiveProcesses } from "./live-process";

describe("the owner's switches", () => {
  const processes = useLiveProcesses();

  it("shows all five switches, and says that plans, forms and next instructions are not built yet", async () => {
    // Given a company whose permissions switch is off
    const world = await leaderWorld(processes);
    world.db.prepare("UPDATE companies SET right_permissions = 0").run();

    // When the leader asks for the switches
    const shown = await world.lead(["rights"]);

    // Then each one is listed with its state, and three are marked as not built
    expect(shown.code).toBe(0);
    const lines = shown.stdout.split("\n");
    expect(lines).toContainEqual(expect.stringMatching(/^questions: on$/));
    expect(lines).toContainEqual(expect.stringMatching(/^permissions: off/));
    for (const name of ["plans", "forms", "next"]) {
      expect(lines).toContainEqual(
        expect.stringMatching(new RegExp(`^${name}: on.*not built yet`)),
      );
    }
  });

  it("switches one off on the owner's words, keeps the words in the log and leaves the others alone", async () => {
    // Given a company with every switch on
    const world = await leaderWorld(processes);

    // When the leader switches permissions off with the owner's words
    const changed = await world.lead([
      "rights",
      "permissions",
      "off",
      "--owner",
      "stop approving commands for now",
    ]);

    // Then only that switch is off, and the log holds the right, the value and the words
    expect(changed.code).toBe(0);
    expect(
      world.db
        .prepare(
          "SELECT right_questions q, right_permissions p, right_plans l, right_forms f, right_next n FROM companies",
        )
        .get(),
    ).toEqual({ q: 1, p: 0, l: 1, f: 1, n: 1 });
    const line = world.db
      .prepare("SELECT kind, detail FROM log WHERE kind = 'switch'")
      .get() as { kind: string; detail: string };
    expect(JSON.parse(line.detail)).toEqual({
      right: "permissions",
      value: "off",
      owner: "stop approving commands for now",
    });
  });

  it.each([
    ["without the owner's words", ["rights", "permissions", "off"]],
    ["with empty words", ["rights", "permissions", "off", "--owner", "  "]],
    [
      "for a switch that does not exist",
      ["rights", "money", "off", "--owner", "x"],
    ],
    [
      "to a value that is neither on nor off",
      ["rights", "permissions", "maybe", "--owner", "x"],
    ],
  ])("refuses a change %s and changes nothing", async (_name, args) => {
    // Given a company with every switch on
    const world = await leaderWorld(processes);

    // When the leader tries it
    const refused = await world.lead(args);

    // Then it is refused, no switch moved and nothing was logged
    expect(refused.code).toBe(1);
    expect(
      world.db
        .prepare(
          "SELECT right_questions + right_permissions + right_plans + right_forms + right_next AS on_count FROM companies",
        )
        .get(),
    ).toEqual({ on_count: 5 });
    expect(
      world.db.prepare("SELECT id FROM log WHERE kind = 'switch'").all(),
    ).toEqual([]);
  });

  it("gives an undecided question back to the employee when its switch goes off, and refuses a later answer to it", async () => {
    // Given a question the leader has heard and not decided
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company),
    );
    await listening.heard;

    // When the owner has the leader switch permissions off
    await world.lead(["rights", "permissions", "off", "--owner", "no more"]);

    // Then the waiting script ends without output, so the employee's own prompt stays
    const result = await asked.done;
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(
      world.db
        .prepare("SELECT state, closed_reason, decided_by FROM questions")
        .get(),
    ).toEqual({
      state: "closed",
      closed_reason: "right_off",
      decided_by: "nobody",
    });

    // And a yes from the leader afterwards is refused with the reason
    const late = await world.lead([
      "answer",
      "1",
      "yes",
      "--why",
      "fine",
      "--level",
      "not_severe",
      "--sure",
      "90",
    ]);
    expect(late.code).toBe(1);
    expect(late.stdout).toContain("the switch for it went off");
    expect(late.stdout).toContain("The owner can answer it at the employee");
  });

  it("keeps a question the owner holds when its switch goes off and still takes the owner's words for it", async () => {
    // Given a question left to the owner
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "npm publish"),
    );
    await listening.heard;
    await world.lead([
      "leave",
      "1",
      "--level",
      "medium",
      "--guess",
      "Probably fine",
    ]);

    // When permissions are switched off
    await world.lead(["rights", "permissions", "off", "--owner", "no more"]);

    // Then the script still holds it
    expect(await settlesWithin(asked.done, 800)).toBe(false);
    expect(world.db.prepare("SELECT state FROM questions").get()).toEqual({
      state: "with_owner",
    });

    // And the owner's words still answer it
    const answered = await world.lead([
      "answer",
      "1",
      "yes",
      "--why",
      "the owner said so",
      "--level",
      "medium",
      "--sure",
      "90",
      "--owner",
      "yes, publish it",
      "--where",
      "chat",
    ]);
    expect(answered.code).toBe(0);
    expect((await asked.done).stdout).toContain('"allow"');
  });

  it("holds only new questions after a switch goes on again, and never brings back the one it released", async () => {
    // Given a question released by a switch that went off
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const first = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "ls"),
    );
    await listening.heard;
    await world.lead(["rights", "permissions", "off", "--owner", "no more"]);
    await first.done;

    // When the switch goes on and the employee asks again
    await world.lead(["rights", "permissions", "on", "--owner", "ok again"]);
    const again = await world.listen();
    const second = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "pwd"),
    );
    await again.heard;

    // Then the new question is held for the leader and the old one stays closed
    expect(await settlesWithin(second.done, 800)).toBe(false);
    expect(
      world.db
        .prepare("SELECT seq, state, closed_reason FROM questions ORDER BY seq")
        .all(),
    ).toEqual([
      { seq: 1, state: "closed", closed_reason: "right_off" },
      { seq: 2, state: "open", closed_reason: null },
    ]);
  });

  it("gives an undecided multiple-choice question back when the questions switch goes off, while the permissions switch changes nothing for it", async () => {
    // Given a multiple-choice question the leader has not decided
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      choicePayload(anna.sessionId, world.company, [
        { question: "Which one?", options: [{ label: "A" }, { label: "B" }] },
      ]),
    );
    await listening.heard;

    // When permissions go off, then questions go off
    await world.lead(["rights", "permissions", "off", "--owner", "no more"]);
    const heldAfterPermissions = await settlesWithin(asked.done, 800);
    await world.lead(["rights", "questions", "off", "--owner", "no more"]);

    // Then it is held until the questions switch goes off, and then it ends without output
    expect(heldAfterPermissions).toBe(false);
    const result = await asked.done;
    expect(result.stdout).toBe("");
    expect(
      world.db.prepare("SELECT state, closed_reason FROM questions").get(),
    ).toEqual({ state: "closed", closed_reason: "right_off" });
  });
});

describe("the look at whether a question's switch went off", () => {
  const processes = useLiveProcesses();

  it("writes nothing while the switch is on, so another program holding the list does not block it", async () => {
    // Given a held question with its switch on, and another program that holds the list for writing
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    world.ask(anna, permissionPayload(anna.sessionId, world.company));
    await listening.heard;
    const question = world.db.prepare("SELECT * FROM questions").get() as {
      id: string;
      kind: string;
      state: string;
      company_folder: string;
    };
    world.db.exec("PRAGMA busy_timeout = 0");
    const other = new DatabaseSync(
      join(world.fake.home, ".claude-office", "leader", "leader.db"),
    );
    other.exec("BEGIN IMMEDIATE");
    try {
      // When the look is made
      const released = releaseIfSwitchedOff(world.db, question, Date.now());

      // Then it answers that nothing was released, without needing the list for writing
      expect(released).toBe(0);
    } finally {
      other.exec("ROLLBACK");
      other.close();
    }
  });
});
