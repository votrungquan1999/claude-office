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
    const ran: object[] = [];
    let fails = false;
    let tick = async () => {};
    const claudeCode = {
      env: { get: async () => home },
      session: {
        id: async () => anna.sessionId,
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
    const folder = join(home, ".claude-office", "addon");
    await until(
      () => existsSync(join(folder, `${anna.sessionId}.loaded`)),
      "the add-on's mark",
    );
    world.fake.addTranscript(anna.sessionId, [COMPACTED]);
    const asked = await world.lead(["compact", "Anna", "keep the plan"]);
    expect(asked.code).toBe(0);
    await tick();

    // Then /compact ran once with the leader's words and the leader hears of it
    expect(ran).toEqual([{ command: "compact", args: "keep the plan" }]);
    expect((await world.lead(["wait"])).stdout).toContain(
      "/compact ended at Anna; it had 412k tokens before. Size of its conversation: just compacted.",
    );

    // And a failure is told with its reason
    fails = true;
    await world.lead(["compact", "Anna"]);
    await tick();
    expect((await world.lead(["wait"])).stdout).toContain(
      "Anna was not compacted: the model is not reachable",
    );
    expect(existsSync(join(folder, `${anna.sessionId}.compact`))).toBe(false);
  });
});
