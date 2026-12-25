import { describe, expect, it } from "vitest";
import { logCommand } from "../../leader-cli/log.mjs";
import { choicePayload, leaderWorld, permissionPayload } from "./leader-world";
import { useLiveProcesses } from "./live-process";

/** The leader's reason and level for an answer, the same for every case here. */
const WHY = ["--why", "the employee asked for it", "--level", "not_severe"];

type World = Awaited<ReturnType<typeof leaderWorld>>;
type Employee = Awaited<ReturnType<World["addEmployee"]>>;

/** Has an employee ask a question and the leader answer it, the way the chat does, and waits until the employee has its answer. */
async function decide(
  world: World,
  employee: Employee,
  payload: object,
  answer: string[],
) {
  const listening = await world.listen();
  const asked = world.ask(employee, payload);
  await listening.heard;
  const given = await world.lead(["answer", String(nextSeq(world)), ...answer]);
  expect(given.code).toBe(0);
  await asked.done;
}

/** The number of the question that is waiting for an answer. */
function nextSeq(world: World): number {
  return (
    world.db
      .prepare("SELECT seq FROM questions WHERE state = 'open' ORDER BY seq")
      .get() as { seq: number }
  ).seq;
}

/** A multiple-choice prompt with one question and the options given. */
function pick(
  world: World,
  employee: Employee,
  question: string,
  ...labels: string[]
) {
  return choicePayload(employee.sessionId, world.company, [
    { question, options: labels.map((label) => ({ label })) },
  ]);
}

/** Writes a decided question straight into the list, for the cases a real flow cannot reach in a test. */
function seedDecision(world: World, seq: number, row: Record<string, unknown>) {
  const values = {
    id: `seeded-${seq}`,
    seq,
    company_folder: world.company,
    employee_session_id: "gone",
    employee_name: "Ben",
    kind: "permission",
    state: "closed",
    parts: JSON.stringify([{ question: "Run ls?", guess: "", answer: "" }]),
    created_at: 1000,
    ...row,
  };
  const names = Object.keys(values);
  world.db
    .prepare(
      `INSERT INTO questions (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    )
    .run(...(Object.values(values) as never[]));
}

describe("what the leader decided", () => {
  const processes = useLiveProcesses();

  it("lists the small choices first, newest first, and only counts the other decisions", async () => {
    // Given two small choices and one permission the leader answered
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    await decide(
      world,
      anna,
      pick(world, anna, "Which colour?", "blue (Recommended)", "red"),
      ["choose", "blue (Recommended)", ...WHY, "--sure", "80", "--small"],
    );
    await decide(
      world,
      anna,
      permissionPayload(anna.sessionId, world.company),
      ["yes", ...WHY, "--sure", "90"],
    );
    await decide(
      world,
      anna,
      pick(world, anna, "Which title?", "Plain (Recommended)", "Fancy"),
      ["choose", "Plain (Recommended)", ...WHY, "--sure", "80", "--small"],
    );

    // When the owner asks what was decided
    const shown = await world.lead(["log"]);

    // Then the small choices come one line each, newest first, and the permission is only counted
    expect(shown.code).toBe(0);
    const lines = shown.stdout.split("\n");
    const title = lines.findIndex((line) => line.includes("Which title?"));
    const colour = lines.findIndex((line) => line.includes("Which colour?"));
    expect(title).toBeGreaterThan(-1);
    expect(colour).toBeGreaterThan(title);
    expect(lines[title]).toContain("Anna");
    expect(lines[title]).toContain("Plain (Recommended)");
    expect(shown.stdout).toContain("1 other decision: lead log --all");
    expect(shown.stdout).not.toContain("touch made-by-test");
  });

  it("shows the same decisions again with --all, as often as asked, and counts newer ones", async () => {
    // Given a small choice and a permission, and the owner has asked once
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    await decide(
      world,
      anna,
      pick(world, anna, "Which colour?", "blue (Recommended)", "red"),
      ["choose", "blue (Recommended)", ...WHY, "--sure", "80", "--small"],
    );
    await decide(
      world,
      anna,
      permissionPayload(anna.sessionId, world.company),
      ["yes", "--why", "safe listing", "--level", "not_severe", "--sure", "90"],
    );
    await world.lead(["log"]);

    // When another decision is made and the leader asks for the details twice
    await decide(
      world,
      anna,
      pick(world, anna, "Which title?", "Plain (Recommended)", "Fancy"),
      ["choose", "Plain (Recommended)", ...WHY, "--sure", "80", "--small"],
    );
    const first = await world.lead(["log", "--all"]);
    const second = await world.lead(["log", "--all"]);

    // Then both times it shows the two decisions the last plain log covered, small one included, and only counts the newer one
    expect(second.stdout).toBe(first.stdout);
    expect(first.stdout).toContain("Which colour?");
    expect(first.stdout).toContain("safe listing");
    expect(first.stdout).not.toContain("Which title?");
    expect(first.stdout).toContain("1 newer decision: lead log");
  });

  it("says who decided each one: the leader, a rule, the owner with the quote and the place, nobody, or that it was closed at the employee", async () => {
    // Given a leader decision, a no on the owner's words, and seeded decisions by a rule, at the employee and by nobody
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    await decide(
      world,
      anna,
      permissionPayload(anna.sessionId, world.company, "ls"),
      [
        "yes",
        "--why",
        "plain listing",
        "--level",
        "not_severe",
        "--sure",
        "95",
      ],
    );
    await decide(
      world,
      anna,
      permissionPayload(anna.sessionId, world.company, "rm old"),
      [
        "no",
        "too risky",
        "--why",
        "deletes files",
        "--level",
        "medium",
        "--sure",
        "70",
        "--owner",
        "no deleting please",
        "--where",
        "chat",
      ],
    );
    seedDecision(world, 90, {
      state: "answered",
      decided_by: "rule",
      rule_text: "Always allow ls",
      answered_at: 5000,
      reason: "rule fits",
      level: "medium",
    });
    seedDecision(world, 91, {
      decided_by: "at_employee",
      closed_reason: "settled_at_employee",
      closed_at: 6000,
    });
    seedDecision(world, 92, {
      decided_by: "nobody",
      closed_reason: "right_off",
      closed_at: 7000,
    });

    // When the leader asks for the details
    const shown = await world.lead(["log", "--all"]);

    // Then each decision names who decided
    const text = shown.stdout;
    expect(text).toMatch(/Question 1 .*by the leader\./);
    expect(text).toMatch(
      /by the owner, in the leader's chat: "no deleting please"/,
    );
    expect(text).toMatch(
      /Question 90 .*by the leader, by the owner's rule "Always allow ls"/,
    );
    expect(text).toMatch(
      /Question 91 .*closed at the employee, not by the leader.*the answer is not known/,
    );
    expect(text).toMatch(
      /Question 92 .*by nobody: the switch for it went off; the leader gave no guess/,
    );
    expect(text).toContain('Answer: "no", with the words "too risky"');
    expect(text).toContain('Reason: "plain listing"');
    expect(text).toContain("Level: not_severe, sure 95%");
    // And none of them is called newer, since the owner never asked before
    expect(text).not.toContain("newer");
  });

  it("cuts long text at 200 characters, shows the whole decision with --id, and says plainly when nothing was decided", async () => {
    // Given no decisions yet
    const world = await leaderWorld(processes);

    // When the leader asks
    const empty = await world.lead(["log"]);

    // Then one plain line says so
    expect(empty.stdout.trim()).toBe("No decisions since the start.");

    // And given a decision with a very long question and very long words of the owner
    const long = `${"x".repeat(250)}END`;
    const words = `${"w".repeat(250)}LAST`;
    seedDecision(world, 5, {
      decided_by: "owner_in_chat",
      owner_words: words,
      owner_said_where: "chat",
      answered_at: 9000,
      state: "answered",
      parts: JSON.stringify([{ question: long, guess: "", answer: "yes" }]),
    });

    // When the details are asked for, and then the one decision by number
    const cut = await world.lead(["log", "--last", "5"]);
    const whole = await world.lead(["log", "--id", "5"]);

    // Then the list cuts it and points to --id, and --id shows it whole
    expect(cut.stdout).toContain(`"${"x".repeat(200)}..."`);
    expect(cut.stdout).toContain(`"${"w".repeat(200)}..."`);
    expect(cut.stdout).toContain("lead log --id 5");
    expect(whole.stdout).toContain(long);
    expect(whole.stdout).toContain(words);
  });

  it("covers only what is new on the second ask, counts older ones, and keeps the order of equal times stable", async () => {
    // Given two decisions with the same time, asked about once
    const world = await leaderWorld(processes);
    seedDecision(world, 1, {
      decided_by: "leader",
      answered_at: 1000,
      state: "answered",
      small: 1,
      parts: JSON.stringify([{ question: "First?", guess: "", answer: "a" }]),
    });
    seedDecision(world, 2, {
      decided_by: "leader",
      answered_at: 1000,
      state: "answered",
      small: 1,
      parts: JSON.stringify([{ question: "Second?", guess: "", answer: "b" }]),
    });
    const first = await world.lead(["log"]);

    // Then equal times show in one fixed order, the later id first
    expect(first.stdout.indexOf("Second?")).toBeLessThan(
      first.stdout.indexOf("First?"),
    );

    // When a new small choice is decided and the leader asks again
    await new Promise((resolve) => setTimeout(resolve, 20));
    seedDecision(world, 3, {
      decided_by: "leader",
      answered_at: Date.now(),
      state: "answered",
      small: 1,
      parts: JSON.stringify([{ question: "Third?", guess: "", answer: "c" }]),
    });
    const second = await world.lead(["log"]);

    // Then only the new one is listed, and the two earlier ones are only counted
    expect(second.stdout).toContain("Third?");
    expect(second.stdout).not.toContain("First?");
    expect(second.stdout).toContain("2 older decisions");
  });

  it("never shows an answer that did not reach the employee as the decision", async () => {
    // Given a small choice whose answer was stored when the prompt was settled at the employee
    const world = await leaderWorld(processes);
    seedDecision(world, 1, {
      kind: "choice",
      decided_by: "at_employee",
      closed_reason: "settled_at_employee",
      answered_at: 5000,
      closed_at: 6000,
      small: 1,
      reason: "it is the recommended one",
      sure: 80,
      level: "not_severe",
      parts: JSON.stringify([
        { question: "Which colour?", guess: "", answer: "blue" },
      ]),
    });

    // When the owner asks, first for the list and then for the details
    const list = await world.lead(["log"]);
    const details = await world.lead(["log", "--all"]);

    // Then it is no small choice of the leader, and the details say that its answer did not arrive
    expect(list.stdout).toContain("No small choices");
    expect(list.stdout).toContain("1 other decision: lead log --all");
    expect(details.stdout).toContain(
      'Answered in this chat, but it did not arrive: "blue"',
    );
    expect(details.stdout).not.toContain("Reason:");
  });

  it("says of a question that is still open that it is not decided yet", async () => {
    // Given a question the leader has and one the owner has
    const world = await leaderWorld(processes);
    const undecided = { created_at: Date.now(), closed_at: null };
    seedDecision(world, 1, { ...undecided, state: "open" });
    seedDecision(world, 2, { ...undecided, state: "with_owner" });

    // When the leader looks each of them up by its number
    const mine = await world.lead(["log", "--id", "1"]);
    const theirs = await world.lead(["log", "--id", "2"]);

    // Then neither has a decision or somebody who made it
    expect(mine.stdout).toContain("not decided yet, it is the leader's");
    expect(theirs.stdout).toContain("not decided yet, it is the owner's");
    expect(mine.stdout + theirs.stdout).not.toContain("nobody");
  });

  it("refuses what it does not know and then leaves the period as it was", async () => {
    // Given a small choice the owner has not asked about
    const world = await leaderWorld(processes);
    seedDecision(world, 1, {
      decided_by: "leader",
      answered_at: 1000,
      small: 1,
      closed_reason: "handed_in",
      closed_at: 1000,
      parts: JSON.stringify([{ question: "First?", guess: "", answer: "a" }]),
    });

    // When the leader mistypes an option or leaves out its number
    const wrong = [
      await world.lead(["log", "--al"]),
      await world.lead(["log", "--id"]),
      await world.lead(["log", "--last", "many"]),
    ];

    // Then each is refused with the ways to use it, and the next plain log still lists the choice
    for (const reply of wrong) {
      expect(reply.code).toBe(1);
      expect(reply.stdout).toContain("Use: log");
    }
    expect((await world.lead(["log"])).stdout).toContain("First?");
  });

  it("gives each question of a prompt with several small choices its own line", async () => {
    // Given one prompt with two questions, the first a long one
    const world = await leaderWorld(processes);
    seedDecision(world, 1, {
      kind: "choice",
      decided_by: "leader",
      answered_at: 1000,
      state: "answered",
      small: 1,
      parts: JSON.stringify([
        { question: `Which ${"very ".repeat(30)}title?`, answer: "Plain" },
        { question: "Which colour?", answer: "blue" },
      ]),
    });

    // When the owner asks
    const shown = await world.lead(["log"]);

    // Then the second question stands next to its own choice
    expect(shown.stdout).toMatch(/"Which very .*\.\.\." chose "Plain"/);
    expect(shown.stdout).toMatch(/"Which colour\?" chose "blue"/);
  });

  it("shows with --today only what this company decided since midnight, and leaves the period as it was", async () => {
    // Given decisions one minute before and after midnight, and one of another company
    const world = await leaderWorld(processes);
    const midnight = new Date(2026, 11, 25).getTime();
    const decision = (seq: number, question: string, at: number) =>
      seedDecision(world, seq, {
        decided_by: "leader",
        answered_at: at,
        state: "answered",
        small: 1,
        parts: JSON.stringify([{ question, guess: "", answer: "a" }]),
        ...(question === "Elsewhere?" ? { company_folder: "/other" } : {}),
      });
    decision(1, "Yesterday?", midnight - 60_000);
    decision(2, "Today?", midnight + 60_000);
    decision(3, "Elsewhere?", midnight + 60_000);
    const ctx = {
      db: world.db,
      leader: { ...world.leader, company_folder: world.company },
      now: midnight + 3_600_000,
    };

    // When the leader asks for today at one in the morning
    const today = logCommand(ctx, ["--today"]);

    // Then only the decision after midnight is there, and a plain log still covers both
    expect(today.text).toContain("Today?");
    expect(today.text).not.toContain("Yesterday?");
    expect(today.text).not.toContain("Elsewhere?");
    expect(logCommand(ctx, []).text).toContain("Yesterday?");
  });

  it("says when the employee is not known to have taken an answer, and why a question became the owner's", async () => {
    // Given an answer that was handed in without a result, on a question the leader did not decide in time
    const world = await leaderWorld(processes);
    seedDecision(world, 1, {
      decided_by: "owner_in_chat",
      owner_words: "yes",
      owner_said_where: "chat",
      owner_reason: "ten_minutes",
      closed_reason: "handed_in",
      answered_at: 5000,
      closed_at: 5001,
    });

    // When the leader asks for the details
    const shown = await world.lead(["log", "--all"]);

    // Then both are said
    expect(shown.stdout).toContain("Handed in, not confirmed");
    expect(shown.stdout).toContain(
      "It became the owner's because the leader did not decide it in 10 minutes.",
    );
  });

  it("says why a helper's question went to the employee when the leader did not decide it in time", async () => {
    // Given a question of an employee's helper that the leader has heard and not decided
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const listening = await world.listen();
    const asked = world.ask(
      anna,
      permissionPayload(anna.sessionId, world.company, "make", {
        agent_id: "helper-1",
      }),
    );
    await listening.heard;

    // When its time is over and the leader asks for the details
    world.db
      .prepare("UPDATE questions SET think_until = ?")
      .run(Date.now() - 1000);
    await asked.done;
    const shown = await world.lead(["log", "--all"]);

    // Then nobody decided it, and the reason is there
    expect(shown.stdout).toContain("decided by nobody");
    expect(shown.stdout).toContain(
      "It became the owner's because the leader did not decide it in 10 minutes.",
    );
  });
});
