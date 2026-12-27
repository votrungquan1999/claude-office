import { existsSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { register } from "../../office-addon/hooks/register.js";
import { leaderWorld, until } from "./leader-world";
import { useLiveProcesses } from "./live-process";

/** An answer of the main conversation, as Claude Code saves it. */
const answer = (tokens: number, extra: object = {}) => ({
  type: "assistant",
  isSidechain: false,
  message: {
    content: [{ type: "text", text: "done" }],
    usage: {
      input_tokens: 5,
      cache_read_input_tokens: tokens - 1005,
      cache_creation_input_tokens: 1000,
    },
  },
  ...extra,
});

const COMPACTED = { type: "system", subtype: "compact_boundary" };

/**
 * Loads the real add-on into a stand-in for one open conversation.
 * @param home - The fake home folder.
 * @param sessionId - The conversation.
 * @returns What ran there, a look for a request, and a way to make /compact fail from now on.
 */
function openAddon(home: string, sessionId: string) {
  const ran: object[] = [];
  let fails = false;
  let tick = async () => {};
  const claudeCode = {
    env: { get: async () => home },
    session: {
      id: async () => sessionId,
      usage: async () => ({ context: { tokens: 412_000 } }),
    },
    fs: {
      exists: async (file: string) => existsSync(file),
      read: (file: string) => readFile(file, "utf8"),
      write: async (file: string, text: string) => {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, text);
      },
      remove: async (file: string) => rmSync(file),
    },
    command: {
      run: async (input: object) => {
        ran.push(input);
        if (fails) throw new Error("the model is not reachable");
        return {};
      },
    },
    clock: {
      every: (_ms: number, look: () => Promise<void>) => {
        tick = look;
      },
    },
  };
  register((_event, hook) => {
    hook(claudeCode, { isInteractive: true }, () => {});
  });
  return {
    ran,
    look: () => tick(),
    fail: () => {
      fails = true;
    },
  };
}

describe("the size of an employee's conversation", () => {
  const processes = useLiveProcesses();

  it("comes from the last answer of the main conversation, and is not told from before a compaction", async () => {
    // Given an employee whose sub-agent answered last, after a long output
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const long = { type: "user", message: { content: "x".repeat(400_000) } };
    world.fake.addTranscript(anna.sessionId, [
      answer(100_000),
      answer(412_000),
      answer(9_000, { isSidechain: true }),
      long,
    ]);

    // When the leader asks, then the size is the main conversation's
    const size = "Size of its conversation: ";
    expect((await world.lead(["status"])).stdout).toContain(
      `${size}412k tokens`,
    );

    // And right after a compaction no old number is told
    world.fake.addTranscript(anna.sessionId, [answer(412_000), COMPACTED]);
    expect((await world.lead(["show", "Anna"])).stdout).toContain(
      `${size}just compacted`,
    );

    // And the next answer gives the new one
    world.fake.addTranscript(anna.sessionId, [COMPACTED, answer(37_000)]);
    expect((await world.lead(["show", "Anna"])).stdout).toContain(
      `${size}37k tokens`,
    );
  });
});

describe("compacting an employee", () => {
  const processes = useLiveProcesses();

  it("needs the add-on in that conversation, runs /compact there with the leader's words, and tells how it ended", async () => {
    // Given an employee that was open before the add-on was installed
    const world = await leaderWorld(processes);
    const anna = await world.addEmployee("Anna");
    const { home } = world.fake;
    const missing = await world.lead(["compact", "Anna", "keep the plan"]);

    // Then nothing is asked and the way out is named
    expect(missing.code).toBe(1);
    expect(missing.stdout).toContain("/reload-plugins");

    // When its conversation loads the add-on and the leader asks again
    const addon = openAddon(home, anna.sessionId);
    const folder = join(home, ".claude-office", "addon");
    await until(
      () => existsSync(join(folder, `${anna.sessionId}.loaded`)),
      "the add-on's mark",
    );
    world.fake.addTranscript(anna.sessionId, [COMPACTED]);
    const asked = await world.lead(["compact", "Anna", "keep the plan"]);
    expect(asked.code).toBe(0);
    await addon.look();

    // Then /compact ran once with the leader's words and the leader hears of it
    expect(addon.ran).toEqual([{ command: "compact", args: "keep the plan" }]);
    expect((await world.lead(["wait"])).stdout).toContain(
      "/compact ended at Anna; it had 412k tokens before. Size of its conversation: just compacted.",
    );

    // And a failure is told with its reason
    addon.fail();
    await world.lead(["compact", "Anna"]);
    await addon.look();
    expect((await world.lead(["wait"])).stdout).toContain(
      "Anna was not compacted: the model is not reachable",
    );
    expect(existsSync(join(folder, `${anna.sessionId}.compact`))).toBe(false);
  });
});

describe("compacting the leader", () => {
  const processes = useLiveProcesses();

  it("runs /compact in its own conversation and tells it how that ended, and only a leader of 400k tokens or more reads its size with a message and with news", async () => {
    // Given a leader and an employee whose conversations are both large
    const world = await leaderWorld(processes);
    const { home } = world.fake;
    const { session_id: mine } = world.leader;
    const anna = await world.addEmployee("Anna");
    const addon = openAddon(home, mine);
    await until(
      () => existsSync(join(home, ".claude-office", "addon", `${mine}.loaded`)),
      "the add-on's mark",
    );
    world.fake.addTranscript(anna.sessionId, [answer(412_000)]);
    world.fake.addTranscript(mine, [answer(412_000)]);
    const large =
      "Your conversation is at 412k tokens. The owner wants it compacted at the next good moment, after /pre-compact-flush.";
    const message = async (to: { pid: number }, sessionId: string) =>
      (
        await world.ask(to, {
          hook_event_name: "UserPromptSubmit",
          session_id: sessionId,
          prompt: "how is it going?",
        }).done
      ).stdout;

    // Then a message brings the size to the leader, not to the employee, and status shows it
    expect(await message(world.claude, mine)).toContain(large);
    expect(await message(anna, anna.sessionId)).toBe("");
    expect((await world.lead(["status"])).stdout).toContain(
      "Size of your conversation: 412k tokens",
    );

    // When /compact fails, then the news has the reason and the size
    addon.fail();
    await world.lead(["compact", "me"]);
    await addon.look();
    const failed = (await world.lead(["wait"])).stdout;
    expect(failed).toContain(
      "Your conversation was not compacted: the model is not reachable",
    );
    expect(failed).toContain(large);

    // When it ends well, then the leader hears that, without the line about its size
    const again = openAddon(home, mine);
    const asked = await world.lead(["compact", "me", "keep the promises"]);
    expect(asked.code).toBe(0);
    await again.look();
    world.fake.addTranscript(mine, [answer(412_000), COMPACTED]);
    expect(again.ran).toEqual([
      { command: "compact", args: "keep the promises" },
    ]);
    const ended = (await world.lead(["wait"])).stdout;
    expect(ended).toContain(
      "/compact ended in your conversation; it had 412k tokens before. Its size now: just compacted.",
    );
    expect(ended).not.toContain("The owner wants it compacted");

    // And below 400k a message brings nothing
    world.fake.addTranscript(mine, [COMPACTED, answer(399_000)]);
    expect(await message(world.claude, mine)).toBe("");
  });
});
