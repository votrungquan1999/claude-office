import { describe, expect, it } from "vitest";
import { hireOnto } from "./hire-order";
import { useLiveProcesses } from "./live-process";
import { useMacHarness } from "./mac-harness";
import { runHook } from "./run-hook";

/** A transcript record of the owner typing. */
const prompt = (text: string) => ({
  type: "user",
  cwd: "/work/a",
  message: { content: text },
});

/** The recap Claude Code appends when the owner comes back after being away. */
const awaySummary = (text: string) => ({
  type: "system",
  subtype: "away_summary",
  cwd: "/work/a",
  content: `${text} (disable recaps in /config)`,
});

/** An answer of about 1 KB, to push earlier records out of a tail read. */
const filler = (index: number) => ({
  type: "assistant",
  cwd: "/work/a",
  message: {
    content: [{ type: "text", text: `${index} ${"x".repeat(1000)}` }],
  },
});

describe("a session's description is Claude Code's latest away summary", () => {
  const { setUpMac, officeSessions } = useMacHarness();
  const processes = useLiveProcesses();

  it("takes the newest away summary when the owner comes back and types, without the recap setting's note", async () => {
    // Given a session that started with a plain first message
    const { fake, agent } = await setUpMac("machine-air", "Air");
    fake.addSession({ sessionId: "s1", cwd: "/work/a" });
    const send = (event: Record<string, unknown>) =>
      runHook(fake.home, { session_id: "s1", cwd: "/work/a", ...event });
    fake.addTranscript("s1", [prompt("start the CFD work")]);
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({
      hook_event_name: "UserPromptSubmit",
      prompt: "start the CFD work",
    });
    await agent.flush();
    expect((await officeSessions())[0]?.description).toBeUndefined();

    // When Claude Code wrote an older and, after a long stretch, a newer away summary, and the owner types again
    fake.addTranscript("s1", [
      prompt("start the CFD work"),
      awaySummary("We're planning CFD markets."),
      ...Array.from({ length: 80 }, (_, index) => filler(index)),
      awaySummary("We're adding CFD markets; research is finished."),
    ]);
    await send({ hook_event_name: "UserPromptSubmit", prompt: "go on" });
    await agent.flush();

    // Then the description is the newer summary without the note
    expect((await officeSessions())[0]?.description).toBe(
      "We're adding CFD markets; research is finished.",
    );
  });

  it("cuts a summary longer than 500 characters with an ellipsis, never inside an emoji", async () => {
    // Given an away summary of 600 emoji, each two UTF-16 units long
    const { fake, agent } = await setUpMac("machine-air", "Air");
    fake.addSession({ sessionId: "s1", cwd: "/work/a" });
    fake.addTranscript("s1", [prompt("start"), awaySummary("🚀".repeat(600))]);

    // When the owner types
    await runHook(fake.home, {
      session_id: "s1",
      cwd: "/work/a",
      hook_event_name: "UserPromptSubmit",
      prompt: "go on",
    });
    await agent.flush();

    // Then the description is 499 whole emoji and an ellipsis
    expect((await officeSessions())[0]?.description).toBe(
      `${"🚀".repeat(499)}…`,
    );
  });

  it("keeps the description through an agent restart, when the summary is no longer near the end of the transcript", async () => {
    // Given a live session whose description came from an away summary
    const mac = await setUpMac("machine-air", "Air");
    const live = await processes.live();
    mac.fake.addSession({
      sessionId: "s1",
      cwd: "/work/a",
      pid: live.pid,
      procStart: live.procStart,
    });
    mac.fake.addTranscript("s1", [
      prompt("start"),
      awaySummary("We're adding CFD markets."),
    ]);
    await runHook(mac.fake.home, {
      session_id: "s1",
      cwd: "/work/a",
      hook_event_name: "UserPromptSubmit",
      prompt: "go on",
    });
    await mac.agent.flush();

    // When a long turn pushes the summary far from the end, and the agent restarts
    mac.fake.addTranscript("s1", [
      prompt("start"),
      awaySummary("We're adding CFD markets."),
      prompt("go on"),
      ...Array.from({ length: 80 }, (_, index) => filler(index)),
    ]);
    await mac.agent.stop();
    const restarted = await setUpMac("machine-air", "Air", { fake: mac.fake });
    await restarted.agent.flush();

    // Then the description is still the summary
    expect((await officeSessions())[0]?.description).toBe(
      "We're adding CFD markets.",
    );
  });

  it("takes an away summary written while the agent was down when it starts again", async () => {
    // Given a live session whose description came from an away summary, and a stopped agent
    const mac = await setUpMac("machine-air", "Air");
    const live = await processes.live();
    mac.fake.addSession({
      sessionId: "s1",
      cwd: "/work/a",
      pid: live.pid,
      procStart: live.procStart,
    });
    mac.fake.addTranscript("s1", [prompt("start"), awaySummary("Older.")]);
    await runHook(mac.fake.home, {
      session_id: "s1",
      cwd: "/work/a",
      hook_event_name: "UserPromptSubmit",
      prompt: "go on",
    });
    await mac.agent.flush();
    await mac.agent.stop();

    // When Claude Code writes a newer summary at the end, and the agent starts
    mac.fake.addTranscript("s1", [
      prompt("start"),
      awaySummary("Older."),
      prompt("go on"),
      awaySummary("Newer."),
    ]);
    const restarted = await setUpMac("machine-air", "Air", { fake: mac.fake });
    await restarted.agent.flush();

    // Then the description is the newer summary
    expect((await officeSessions())[0]?.description).toBe("Newer.");
  });

  it("keeps the description of a kept desk whose window closed through an agent restart", async () => {
    // Given a hired employee with a description whose window then closed
    const first = await setUpMac("machine-air", "Air");
    const { folder, sessionId } = await hireOnto(first, "Fix the login bug");
    const running = await processes.live();
    first.terminal.startSession(sessionId, {
      cwd: folder,
      pid: running.pid,
      procStart: running.procStart,
    });
    first.fake.addTranscript(sessionId, [
      prompt("Fix the login bug"),
      awaySummary("We're fixing the login redirect."),
    ]);
    await runHook(first.fake.home, {
      session_id: sessionId,
      cwd: folder,
      hook_event_name: "UserPromptSubmit",
      prompt: "go on",
    });
    await first.agent.reconcile();
    await first.agent.flush();
    await running.kill();
    await first.agent.reconcile();
    await first.agent.flush();

    // When the summary is pushed out of the transcript's end and the agent restarts
    first.fake.addTranscript(sessionId, [
      prompt("Fix the login bug"),
      awaySummary("We're fixing the login redirect."),
      ...Array.from({ length: 80 }, (_, index) => filler(index)),
    ]);
    await first.agent.stop();
    const second = await setUpMac("machine-air", "Air", { fake: first.fake });
    await second.agent.flush();

    // Then the not-running desk still has its description
    expect((await officeSessions())[0]).toMatchObject({
      notRunning: true,
      description: "We're fixing the login redirect.",
    });
  }, 60_000);
});
