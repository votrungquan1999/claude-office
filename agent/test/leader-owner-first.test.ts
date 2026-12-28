import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePermissionOutput } from "./claude-contract";
import { type FakeConversation, makeConversation } from "./fake-conversation";
import {
  leaderWorld,
  permissionPayload,
  settlesWithin,
  until,
} from "./leader-world";
import { useLiveProcesses } from "./live-process";

/** The leader's reasons, as every answer carries them. */
const WHY = ["--why", "looks fine", "--sure", "90", "--level", "not_severe"];

/** How long a held script is watched to prove it does not end. */
const HELD_MS = 700;

describe("a question the owner settles at the employee", () => {
  const processes = useLiveProcesses();

  /** A company with one employee and its conversation file. */
  async function company(name = "Anna") {
    const world = await leaderWorld(processes);
    // A busy leader counts as working, so the scripts hold their questions without a listening command.
    world.fake.updateSession(world.leader.session_id, { status: "busy" });
    const anna = await world.addEmployee(name);
    const conversation = makeConversation(
      join(
        world.fake.home,
        ".claude",
        "projects",
        "acme",
        `${anna.sessionId}.jsonl`,
      ),
    );
    const row = (seq: number) =>
      world.db
        .prepare("SELECT * FROM questions WHERE seq = ?")
        .get(seq) as Record<string, unknown>;
    /** Starts the script for a prompt; waits until it has found its calls in the file unless told not to. */
    const hold = async (
      seq: number,
      command: string,
      options: {
        conversation?: Pick<FakeConversation, "path">;
        extra?: Record<string, unknown>;
        found?: boolean;
        env?: Record<string, string>;
      } = {},
    ) => {
      const asked = world.ask(
        anna,
        permissionPayload(anna.sessionId, world.company, command, {
          transcript_path: (options.conversation ?? conversation).path,
          ...options.extra,
        }),
        options.env,
      );
      await until(() => row(seq) !== undefined, "the question");
      if (options.found !== false) {
        await until(() => row(seq).call_ids !== null, "the call to be found");
      }
      return asked;
    };
    return { world, anna, conversation, row, hold };
  }

  it("ends the script without output once the result of the question is in the conversation file", async () => {
    // Given a held question whose call is in the employee's conversation file
    const { conversation, row, hold } = await company();
    const callId = conversation.call("Bash", { command: "npm publish" });
    const asked = await hold(1, "npm publish");

    // When the owner answers it at the employee, so that its result is written
    conversation.result(callId);
    const ended = await asked.done;

    // Then the script printed nothing and the record says it was settled at the employee
    expect(ended.stdout).toBe("");
    expect(row(1)).toMatchObject({
      state: "closed",
      closed_reason: "settled_at_employee",
      decided_by: "at_employee",
    });
  });

  it("ends the script when the call and its result arrive in one write", async () => {
    // Given a held prompt whose message is not in the conversation file yet
    const { conversation, row, hold } = await company();
    const asked = await hold(1, "npm publish", { found: false });

    // When the owner answers it at the employee, so that the call and its result are written together
    conversation.inOneWrite(() => {
      conversation.result(
        conversation.call("Bash", { command: "npm publish" }),
      );
    });

    // Then the question is settled at the employee and the script printed nothing
    expect(await settlesWithin(asked.done, 5000)).toBe(true);
    expect((await asked.done).stdout).toBe("");
    expect(row(1)).toMatchObject({
      closed_reason: "settled_at_employee",
      decided_by: "at_employee",
    });
  });

  it("holds a prompt whose equal earlier call has its result already, also when that call's line is written again", async () => {
    // Given an equal call that was done before the prompt opened
    const { conversation, row, hold } = await company();
    const earlier = conversation.call("Bash", { command: "npm publish" });
    conversation.result(earlier);
    const asked = await hold(1, "npm publish", { found: false });

    // When the earlier call's line is written once more
    conversation.repeatCall(earlier);
    const early = await settlesWithin(asked.done, HELD_MS);
    const callsThen = row(1).call_ids;

    // Then the prompt stays held, until its own call and result are written
    expect(early).toBe(false);
    expect(callsThen).toBeNull();
    conversation.inOneWrite(() => {
      conversation.result(
        conversation.call("Bash", { command: "npm publish" }),
      );
    });
    expect(await settlesWithin(asked.done, 5000)).toBe(true);
    expect(row(1).closed_reason).toBe("settled_at_employee");
  });

  it("finds its call although the hook input has a field more than the file, and holds a prompt whose value differs", async () => {
    // Given a file with two calls, and prompts for them, one with an extra field and one with another command
    const { conversation, row, hold } = await company();
    const first = conversation.call("Bash", { command: "npm publish" });
    const asked = await hold(1, "npm publish", {
      extra: {
        tool_input: { command: "npm publish", run_in_background: false },
      },
    });
    const other = conversation.call("Bash", { command: "npm publish --tag x" });
    const differs = await hold(2, "npm publish", { found: false });

    // When both calls get their results
    conversation.result(first);
    conversation.result(other);

    // Then the first prompt is settled and the second, which fits no call, stays held with no call found
    expect((await asked.done).stdout).toBe("");
    expect(await settlesWithin(differs.done, HELD_MS)).toBe(false);
    expect(row(2)).toMatchObject({ state: "open", call_ids: null });
  });

  it("settles only the question whose result is there, while the session status changes and the other is still answered by the leader", async () => {
    // Given two questions of one employee from one message
    const { world, anna, conversation, row, hold } = await company();
    const publish = conversation.call("Bash", { command: "npm publish" }, "m1");
    conversation.call("Bash", { command: "git push" }, "m1");
    const first = await hold(1, "npm publish");
    const second = await hold(2, "git push");

    // When the owner answers the first at the employee and the status goes to busy
    world.fake.updateSession(anna.sessionId, { status: "busy" });
    conversation.result(publish);

    // Then the first closes and the second stays open until the leader answers it
    expect((await first.done).stdout).toBe("");
    expect(await settlesWithin(second.done, HELD_MS)).toBe(false);
    expect(row(2).state).toBe("open");
    const answered = await world.lead(["answer", "2", "yes", ...WHY]);
    expect(answered.code).toBe(0);
    expect(parsePermissionOutput((await second.done).stdout)).toMatchObject({
      hookSpecificOutput: { decision: { behavior: "allow" } },
    });
    expect(row(2)).toMatchObject({ closed_reason: "handed_in" });
  });

  it("settles only the answered one of two prompts whose message is written after the first answer", async () => {
    // Given two prompts from one message that is not in the conversation file yet
    const { world, conversation, row, hold } = await company();
    const first = await hold(1, "npm publish", { found: false });
    const second = await hold(2, "git push", { found: false });

    // When the owner answers the first at the employee, so that both calls and the first result are written together
    let publish = "";
    conversation.inOneWrite(() => {
      publish = conversation.call("Bash", { command: "npm publish" }, "m1");
      conversation.call("Bash", { command: "git push" }, "m1");
      conversation.result(publish);
    });
    conversation.repeatCall(publish);

    // Then the first closes without output and the second stays open until the leader answers it
    expect(await settlesWithin(first.done, 5000)).toBe(true);
    expect((await first.done).stdout).toBe("");
    expect(row(1).closed_reason).toBe("settled_at_employee");
    expect(await settlesWithin(second.done, HELD_MS)).toBe(false);
    expect(row(2).state).toBe("open");
    const answered = await world.lead(["answer", "2", "yes", ...WHY]);
    expect(answered.code).toBe(0);
    expect(row(2).closed_reason).toBe("handed_in");
  });

  it("keeps two equal questions of one message open until both have their result", async () => {
    // Given two equal calls in one message and a script for each
    const { conversation, row, hold } = await company();
    const one = conversation.call("Bash", { command: "npm test" }, "m1");
    const two = conversation.call("Bash", { command: "npm test" }, "m1");
    const first = await hold(1, "npm test");
    const second = await hold(2, "npm test");

    // When only one result is there, then both
    conversation.result(one);
    const early = await settlesWithin(first.done, HELD_MS);
    conversation.result(two);

    // Then neither closed early, and both close once both results are there
    expect(early).toBe(false);
    expect(row(1).state).toBe("open");
    expect((await first.done).stdout).toBe("");
    expect((await second.done).stdout).toBe("");
  });

  it.each([
    ["is written after the first one was found", false, 0],
    [
      "and then an older message's line are written after it was found",
      true,
      0,
    ],
    [
      "is written far behind it, and then an older message's line",
      true,
      400_000,
    ],
  ])(
    "stays open when an equal call of the same message %s",
    async (_name, repeated, between) => {
      // Given two equal calls in one message, of which only the first is in the file when the script looks
      const { conversation, row, hold } = await company();
      const older = conversation.call("Bash", { command: "ls" }, "m0");
      conversation.result(older);
      const one = conversation.call("Bash", { command: "npm test" }, "m1");
      const asked = await hold(1, "npm test");

      // When the second call is written together with the result of the first
      let two = "";
      conversation.inOneWrite(() => {
        conversation.call("Write", { content: "x".repeat(between) }, "m1");
        two = conversation.call("Bash", { command: "npm test" }, "m1");
        conversation.result(one);
        if (repeated) conversation.repeatCall(older);
      });
      const early = await settlesWithin(asked.done, HELD_MS);
      const stateThen = row(1).state;
      conversation.result(two);

      // Then the question stays open until both have their result, since either call can be its own
      expect(early).toBe(false);
      expect(stateThen).toBe("open");
      expect(await settlesWithin(asked.done, 5000)).toBe(true);
      expect(row(1).closed_reason).toBe("settled_at_employee");
    },
  );

  it("stays open when the file is cut before an equal call of the same message that has no result", async () => {
    // Given a prompt held for the first of two equal calls, which has its result while the second has none
    const { conversation, row, hold } = await company();
    const one = conversation.call("Bash", { command: "npm test" }, "m1");
    const uncut = readFileSync(conversation.path, "utf8");
    const asked = await hold(1, "npm test");
    let two = "";
    conversation.inOneWrite(() => {
      two = conversation.call("Bash", { command: "npm test" }, "m1");
      conversation.result(one);
    });
    expect(await settlesWithin(asked.done, 300)).toBe(false);
    const whole = readFileSync(conversation.path, "utf8");

    // When the file is cut before the second call and then written whole again
    writeFileSync(conversation.path, uncut);
    const early = await settlesWithin(asked.done, HELD_MS);
    conversation.raw(whole.slice(uncut.length));
    conversation.result(two);

    // Then the question closes only once the second call has its result too
    expect(early).toBe(false);
    expect(await settlesWithin(asked.done, 5000)).toBe(true);
    expect(row(1).closed_reason).toBe("settled_at_employee");
  });

  it("is not taken as settled by the leader's command when its script was killed and only an equal call of the same message has a result", async () => {
    // Given a killed script that had found the first of two equal calls
    const { world, conversation, row, hold } = await company();
    const one = conversation.call("Bash", { command: "npm test" }, "m1");
    const asked = await hold(1, "npm test");
    asked.hook.kill("SIGKILL");
    await asked.done;

    // When the second call and the result of the first are written, and the leader runs a command
    conversation.call("Bash", { command: "npm test" }, "m1");
    conversation.result(one);
    await world.lead(["status"]);

    // Then the question counts as one whose script ended, not as answered at the employee
    expect(row(1).closed_reason).toBe("script_killed");
  });

  it("does not take an equal earlier call for its own when that call's line is written again far after its result", async () => {
    // Given an equal call that was done long before the prompt, and its line once more at the end of the file
    const { world, conversation, row, hold } = await company();
    const earlier = conversation.call("Bash", { command: "npm publish" });
    conversation.result(earlier);
    conversation.raw(
      `${JSON.stringify({ type: "attachment", text: "x".repeat(400_000) })}\n`,
    );
    conversation.result(conversation.call("Bash", { command: "ls" }));
    conversation.repeatCall(earlier);
    const asked = await hold(1, "npm publish", { found: false });
    const early = await settlesWithin(asked.done, HELD_MS);

    // When the script is killed and the leader runs a command
    asked.hook.kill("SIGKILL");
    await asked.done;
    await world.lead(["status"]);

    // Then the question was held, and counts as one whose script ended, not as answered at the employee
    expect(early).toBe(false);
    expect(row(1)).toMatchObject({
      call_ids: null,
      closed_reason: "script_killed",
    });
  });

  it("is not kept open by an equal call of an older message that never got a result", async () => {
    // Given an old call without a result and a new equal call in a newer message
    const { conversation, hold } = await company();
    conversation.call("Bash", { command: "npm publish" }, "old");
    const fresh = conversation.call("Bash", { command: "npm publish" }, "new");
    const asked = await hold(1, "npm publish");

    // When the new call gets its result
    conversation.result(fresh);

    // Then the question closes
    expect((await asked.done).stdout).toBe("");
  });

  it("does not close for a missing file, an unreadable line or a result line that is only half written, and notices a call that appears late", async () => {
    // Given a prompt whose call is not in the file yet and a garbage line in it
    const { conversation, row, hold } = await company();
    conversation.raw("{this is not json\n");
    const asked = await hold(1, "npm publish", { found: false });
    const missing = await hold(2, "git push", {
      conversation: { path: join(conversation.path, "..", "none.jsonl") },
      found: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(row(1).call_ids).toBeNull();

    // When the call appears and its result is written in two halves
    const callId = conversation.call("Bash", { command: "npm publish" });
    await until(() => row(1).call_ids !== null, "the late call to be found");
    const line = JSON.stringify({
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: callId, content: "ok" }],
      },
    });
    conversation.raw(line.slice(0, 30));
    const early = await settlesWithin(asked.done, HELD_MS);
    conversation.raw(`${line.slice(30)}\n`);

    // Then it stays open until the line is whole, then closes; the prompt with no file stays open
    expect(early).toBe(false);
    expect((await asked.done).stdout).toBe("");
    expect(await settlesWithin(missing.done, 300)).toBe(false);
  });

  it("finds a call that lies far before the end of a large file", async () => {
    // Given one message with two calls, with more than a megabyte before, between and after them
    const { conversation, row, hold } = await company();
    const large = `${JSON.stringify({ type: "attachment", text: "\u1ec7".repeat(400_000) })}\n`;
    conversation.call("Bash", { command: "npm publish" }, "old");
    conversation.raw(large);
    const publish = conversation.call(
      "Bash",
      { command: "npm publish" },
      "new",
    );
    conversation.raw(large);
    conversation.call("Bash", { command: "git push" }, "new");
    conversation.raw(large);

    // When its prompt is held and the call gets its result
    const asked = await hold(1, "npm publish");
    expect(row(1).call_ids).toBe(JSON.stringify([publish]));
    conversation.result(publish);

    // Then the question closes
    expect((await asked.done).stdout).toBe("");
    expect(row(1).closed_reason).toBe("settled_at_employee");
  });

  it("still notices the result when the file was replaced by a shorter one that already holds it", async () => {
    // Given a held question whose call was found in a long file
    const { conversation, row, hold } = await company();
    conversation.raw(`${JSON.stringify({ text: "x".repeat(5000) })}\n`);
    const callId = conversation.call("Bash", { command: "npm publish" });
    const asked = await hold(1, "npm publish");

    // When the file is replaced by a shorter one that holds only the result
    const shorter = makeConversation(`${conversation.path}.next.jsonl`);
    shorter.result(callId);
    renameSync(shorter.path, conversation.path);

    // Then the question closes
    expect(await settlesWithin(asked.done, 5000)).toBe(true);
    expect(row(1).closed_reason).toBe("settled_at_employee");
  });

  it.each([
    ["replaced by one where it stands further on", "replaced"],
    ["cut before its result and written whole again", "cut"],
  ])(
    "does not take an equal earlier call for its own when the file is %s, and the leader can still answer",
    async (_name, how) => {
      // Given a prompt that is not in the file yet, and an equal call that was done before it
      const { world, conversation, row, hold } = await company();
      const text = () => readFileSync(conversation.path, "utf8");
      const earlier = conversation.call("Bash", { command: "npm publish" });
      const uncut = text();
      conversation.result(earlier);
      const whole = text();
      const asked = await hold(1, "npm publish", { found: false });

      // When the file changes before its old end
      if (how === "replaced") {
        const next = makeConversation(`${conversation.path}.next.jsonl`);
        next.raw(`${JSON.stringify({ text: "x".repeat(5000) })}\n${whole}`);
        renameSync(next.path, conversation.path);
      } else {
        writeFileSync(conversation.path, uncut);
        await new Promise((resolve) => setTimeout(resolve, 300));
        conversation.raw(whole.slice(uncut.length));
      }

      // Then the prompt stays open and takes the leader's answer
      expect(await settlesWithin(asked.done, HELD_MS)).toBe(false);
      expect(row(1).state).toBe("open");
      await world.lead(["answer", "1", "yes", ...WHY], {
        OFFICE_CONFIRM_WAIT_MS: "0",
      });
      expect((await asked.done).stdout).not.toBe("");
      expect(row(1)).toMatchObject({
        closed_reason: "handed_in",
        confirmed_at: null,
      });
    },
  );

  it("refuses a later answer of the leader, says the question was closed at the employee, and never lists it as news", async () => {
    // Given a question that was settled at the employee before the leader looked, and another one that is open
    const { world, conversation, row, hold } = await company();
    const callId = conversation.call("Bash", { command: "npm publish" }, "m1");
    conversation.call("Bash", { command: "git push" }, "m1");
    const settled = await hold(1, "npm publish");
    conversation.result(callId);
    await settled.done;
    const open = await hold(2, "git push");

    // When the leader listens, then answers the closed one and tries to leave it to the owner
    const heard = await world.lead(["wait"]);
    const late = await world.lead([
      "answer",
      "1",
      "yes",
      ...WHY,
      "--owner",
      "yes please",
      "--where",
      "chat",
    ]);

    const leftLate = await world.lead([
      "leave",
      "1",
      "--level",
      "medium",
      "--guess",
      "Probably fine",
    ]);

    // Then the closed question was never shown, both are refused with the reason, and the record did not change
    expect(heard.stdout).toContain("git push");
    expect(heard.stdout).not.toContain("npm publish");
    expect(late.code).toBe(1);
    expect(late.stdout).toContain("closed at the employee, not by you");
    expect(leftLate.code).toBe(1);
    expect(leftLate.stdout).toContain("closed at the employee, not by you");
    expect(row(1)).toMatchObject({
      closed_reason: "settled_at_employee",
      decided_by: "at_employee",
      answer_json: null,
    });
    expect(await settlesWithin(open.done, 300)).toBe(false);
  });

  it("prints nothing when the result appears between the leader's answer and the print", async () => {
    // Given a script that polls slowly, so that the answer is stored a moment before it is printed
    const { world, conversation, row, hold } = await company();
    const callId = conversation.call("Bash", { command: "npm publish" });
    const asked = await hold(1, "npm publish", {
      env: { OFFICE_WAIT_POLL_MS: "1200" },
    });
    const answering = world.lead(["answer", "1", "yes", ...WHY], {
      OFFICE_WAIT_POLL_MS: "50",
    });
    await until(() => row(1).state === "answered", "the answer to be stored");

    // When the owner settles it at the employee before the script prints
    conversation.result(callId);
    const reply = await answering;

    // Then nothing is printed, the record says settled at the employee and the leader is told
    expect((await asked.done).stdout).toBe("");
    expect(row(1)).toMatchObject({
      closed_reason: "settled_at_employee",
      decided_by: "at_employee",
    });
    expect(reply.code).toBe(1);
    expect(reply.stdout).toContain("closed at the employee, not by you");
  });

  it("prints exactly when the record says handed in, when the answer and the result come in the same moment", async () => {
    // Given twenty questions of one employee
    const { world, conversation, row, hold } = await company();
    const outcomes: Array<{ printed: boolean; reason: unknown }> = [];
    for (let seq = 1; seq <= 20; seq++) {
      const callId = conversation.call("Bash", { command: `echo ${seq}` });
      const asked = await hold(seq, `echo ${seq}`);

      // When the leader answers and the result is written up to 80 ms after the answer is stored; the script looks every 50 ms
      const answering = world.lead(["answer", String(seq), "yes", ...WHY]);
      // The first round has its result before the answer, the last one after the hand-in, so both ends are always covered.
      if (seq === 20) {
        await until(() => row(seq).state === "closed", "the hand-in");
      } else if (seq > 1) {
        await until(() => row(seq).state !== "open", "the answer");
        await new Promise((resolve) => setTimeout(resolve, (seq % 5) * 20));
      }
      conversation.result(callId);
      await answering;
      const ended = await asked.done;
      outcomes.push({
        printed: ended.stdout !== "",
        reason: row(seq).closed_reason,
      });
    }

    // Then an answer was printed if and only if it is recorded as handed in
    for (const outcome of outcomes) {
      expect(outcome.printed).toBe(outcome.reason === "handed_in");
      expect(["handed_in", "settled_at_employee"]).toContain(outcome.reason);
    }
    expect(outcomes[0]).toEqual({
      printed: false,
      reason: "settled_at_employee",
    });
    expect(outcomes[19]).toEqual({ printed: true, reason: "handed_in" });
    // Twenty rounds of two programs each take half a minute, more on a busy machine.
  }, 180_000);

  describe("when the leader had left it to the owner", () => {
    /** What the leader reads about the question that is over. */
    const OVER =
      "Question 1 from Anna was settled at the employee: it is no longer open.";

    /** A question that the leader has read and left to the owner, and that the owner then answers at the employee. */
    async function leftAndSettled() {
      const { world, conversation, hold } = await company();
      const callId = conversation.call("Bash", { command: "npm publish" });
      const asked = await hold(1, "npm publish");
      await world.lead(["wait"]);
      await world.lead(["leave", "1", "--level", "severe", "--guess", "yes"]);
      conversation.result(callId);
      await asked.done;
      return { world, conversation, hold };
    }

    it("does not wake the leader, tells it with the next question, and only once", async () => {
      // Given a question of the owner that was settled at the employee
      const { world, conversation, hold } = await leftAndSettled();

      // When the leader listens, nothing else happens, and then another question comes
      const listening = await world.listen();
      const woken = await settlesWithin(listening.heard, HELD_MS);
      conversation.call("Bash", { command: "git push" });
      await hold(2, "git push");
      const heard = await listening.heard;

      // Then only the question wakes the leader, and it reads first that the other one is over
      expect(woken).toBe(false);
      expect(heard.stdout.startsWith(OVER)).toBe(true);
      expect(heard.stdout).toContain("git push");
      expect((await world.lead(["wait"])).stdout).not.toContain(OVER);
      expect((await world.lead(["status"])).stdout).not.toContain(OVER);
    });

    it.each([
      ["leave", ["leave", "2", "--level", "medium", "--guess", "no"]],
      ["rights", ["rights"]],
      ["status", ["status"]],
      ["log", ["log"]],
    ])(
      "says so before the reply of the leader's next command, here %s",
      async (_name, command) => {
        // Given a question of the owner that was settled at the employee, and another open one
        const { world, hold } = await leftAndSettled();
        await hold(2, "git push", { found: false });

        // When the leader runs the command, and once more
        const reply = await world.lead(command);
        const again = await world.lead(command);

        // Then the reply starts with it, the reply itself follows, and it is not repeated
        expect(reply.code).toBe(0);
        expect(reply.stdout.startsWith(`${OVER}\n\n`)).toBe(true);
        expect(reply.stdout.length).toBeGreaterThan(OVER.length + 10);
        expect(again.stdout).not.toContain(OVER);
      },
    );

    it.each([
      ["show", ["show", "Anna"]],
      ["history", ["history", "Anna"]],
    ])(
      "stays for the leader when %s runs, which a sub-agent of it runs too",
      async (_name, command) => {
        // Given a question of the owner that was settled at the employee
        const { world } = await leftAndSettled();

        // When the reading command runs, and then one that only the leader runs
        const read = await world.lead(command);
        const next = await world.lead(["status"]);

        // Then the news is not in the first reply, and it is in the second
        expect(read.code).toBe(0);
        expect(read.stdout).not.toContain(OVER);
        expect(next.stdout.startsWith(OVER)).toBe(true);
      },
    );

    it("reaches the leader together with the owner's next message in its chat, and only once", async () => {
      // Given a question of the owner that was settled at the employee
      const { world } = await leftAndSettled();
      const writes = {
        hook_event_name: "UserPromptSubmit",
        session_id: world.leader.session_id,
        prompt: "what is still open?",
      };

      // When the owner writes to the leader, and once more
      const first = await world.ask(world.claude, writes).done;
      const second = await world.ask(world.claude, writes).done;

      // Then the first message comes with the news that the question is over, and the second with nothing
      expect(first.stdout).toContain(OVER);
      expect(second.stdout).toBe("");
    });

    it("still prints the reply when the list cannot note that the leader was told", async () => {
      // Given a question of the owner that was settled at the employee, and a list that refuses the note
      const { world } = await leftAndSettled();
      world.db.exec(
        "CREATE TRIGGER no_note BEFORE UPDATE ON news BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );

      // When the leader runs a command
      const reply = await world.lead(["rights"]);

      // Then it reads both, without an error
      expect(reply.code).toBe(0);
      expect(reply.stdout).toContain(OVER);
      expect(reply.stdout).toContain("permissions: on");
      expect(reply.stderr).not.toContain("disk full");
    });

    it("says nothing about a question that was still the leader's own", async () => {
      // Given a question the leader has read and not decided, settled at the employee
      const { world, conversation, row, hold } = await company();
      const callId = conversation.call("Bash", { command: "npm publish" });
      const asked = await hold(1, "npm publish");
      await world.lead(["wait"]);
      conversation.result(callId);
      await asked.done;

      // When the leader runs a command
      const reply = await world.lead(["status"]);

      // Then the reply does not name the question
      expect(row(1).closed_reason).toBe("settled_at_employee");
      expect(reply.stdout).not.toContain("Question 1");
    });
  });

  describe("after an answer was handed in", () => {
    /** An employee whose question is answered by the leader while the test controls the conversation and the status. */
    async function answered(status: "waiting" | "busy", confirmMs: string) {
      const { world, anna, conversation, row, hold } = await company();
      world.fake.updateSession(anna.sessionId, {
        status,
        bridgeSessionId: "session_01ABCDEFGHIJKLMNOPQRSTUV",
      });
      const callId = conversation.call("Bash", { command: "npm publish" });
      const asked = await hold(1, "npm publish");
      const reply = world.lead(["answer", "1", "yes", ...WHY], {
        OFFICE_CONFIRM_WAIT_MS: confirmMs,
      });
      await asked.done;
      return { world, conversation, row, callId, reply };
    }

    it("says the employee took it when the result shows up within the watch, and records it", async () => {
      // Given an answer that was handed in
      const run = await answered("busy", "4000");
      await until(() => run.row(1).closed_reason === "handed_in", "hand-in");

      // When the result of the call is written
      run.conversation.result(run.callId);
      const reply = await run.reply;

      // Then the leader hears that it was taken and the row is marked
      expect(reply.stdout).toContain("The employee took it");
      expect(run.row(1).confirmed_at).not.toBeNull();
    });

    it.each([
      ["within the watch", "8000", "The employee took it"],
      ["after the watch", "300", "has not shown a result yet"],
    ])(
      "confirms it %s when the call and its result are written only after the hand-in",
      async (_when, confirmMs, says) => {
        // Given an answer handed in to a prompt whose message is not in the file, with an equal call that was done before
        const { world, conversation, row, hold } = await company();
        conversation.result(
          conversation.call("Bash", { command: "npm publish" }),
        );
        const asked = await hold(1, "npm publish", { found: false });
        const answering = world.lead(["answer", "1", "yes", ...WHY], {
          OFFICE_CONFIRM_WAIT_MS: confirmMs,
        });
        await asked.done;
        if (confirmMs === "300") await answering;
        expect(row(1).confirmed_at).toBeNull();

        // When the call and its result are written together, and the leader runs a command
        conversation.inOneWrite(() => {
          conversation.result(
            conversation.call("Bash", { command: "npm publish" }),
          );
        });
        const reply = await answering;
        await world.lead(["status"]);

        // Then the reply says what was known at that time and the record is confirmed
        expect(reply.stdout).toContain(says);
        expect(row(1)).toMatchObject({ closed_reason: "handed_in" });
        expect(row(1).confirmed_at).not.toBeNull();
      },
    );

    it("warns that the employee may not have taken it when no result shows and its status still says waiting", async () => {
      // Given an answer handed in to an employee that still shows a prompt
      const run = await answered("waiting", "500");

      // When no result comes
      const reply = await run.reply;

      // Then the leader is warned, with the link, and the row stays unconfirmed
      expect(reply.stdout).toContain("may not have taken the answer");
      expect(reply.stdout).toContain("session_01ABCDEFGHIJKLMNOPQRSTUV");
      expect(run.row(1)).toMatchObject({
        closed_reason: "handed_in",
        confirmed_at: null,
      });
    });

    it("says only that it has no result yet when the status is busy, and a later command confirms it", async () => {
      // Given an answer handed in to an employee that is busy
      const run = await answered("busy", "500");
      const reply = await run.reply;
      expect(reply.stdout).toContain("has not shown a result yet");
      expect(reply.stdout).not.toContain("may not have taken");

      // When the result appears later and the leader runs any command
      run.conversation.result(run.callId);
      await run.world.lead(["answer", "99", "yes", ...WHY]);

      // Then the row is marked confirmed
      expect(run.row(1).confirmed_at).not.toBeNull();
    });

    it("stops looking in the conversation for an answer that was handed in over an hour ago", async () => {
      // Given an answer handed in two hours ago whose result never showed
      const run = await answered("busy", "500");
      await run.reply;
      const twoHours = Date.now() - 2 * 60 * 60 * 1000;
      run.world.db
        .prepare("UPDATE questions SET closed_at = ?, handed_in_at = ?")
        .run(twoHours, twoHours);

      // When the result appears and the leader runs any command
      run.conversation.result(run.callId);
      await run.world.lead(["answer", "99", "yes", ...WHY]);

      // Then the row stays unconfirmed, since nothing reads its conversation any more
      expect(run.row(1).confirmed_at).toBeNull();
    });
  });
});
