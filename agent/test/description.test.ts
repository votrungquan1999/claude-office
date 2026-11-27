import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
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

/** The AI-Kanban MCP answer for `get_card_context`: the card as structured content. */
const cardAnswer = (card: Record<string, unknown>) => ({
  status: 200,
  body: { jsonrpc: "2.0", id: 1, result: { structuredContent: card } },
});

/** Writes the office config's own connection fields plus `extra`. */
const writeOfficeConfig = (home: string, extra: Record<string, unknown>) => {
  mkdirSync(join(home, ".claude-office"), { recursive: true });
  writeFileSync(
    join(home, ".claude-office", "config.json"),
    JSON.stringify({
      mongodbUri: "mongodb://unused",
      mongodbDb: "unused",
      ...extra,
    }),
  );
};

/** Reads the office config back. */
const readOfficeConfig = (home: string) =>
  JSON.parse(readFileSync(join(home, ".claude-office", "config.json"), "utf8"));

/** Adds Claude Code's AI-Kanban MCP server entry to `~/.claude.json`, keeping the rest. */
const addClaudeKanban = (
  home: string,
  baseUrl: string,
  authorization: string,
) => {
  const file = join(home, ".claude.json");
  const settings = JSON.parse(readFileSync(file, "utf8"));
  settings.mcpServers = {
    "ai-kanban-dispatch": {
      type: "http",
      url: `${baseUrl}/api/mcp`,
      headers: { Authorization: authorization },
    },
  };
  writeFileSync(file, JSON.stringify(settings));
};

/** Writes the office's own AI-Kanban settings into the Mac's office config. */
const writeOfficeKanban = (home: string, baseUrl: string) =>
  writeOfficeConfig(home, {
    kanbanMcpUrl: `${baseUrl}/api/mcp`,
    kanbanAuthorization: "Basic dGVzdDp0ZXN0",
  });

describe("without an away summary, a session's description is its AI-Kanban card's text", () => {
  const { setUpMac, startFakeKanban, officeSessions } = useMacHarness();
  const processes = useLiveProcesses();

  it("fetches the card when its pointer appears and stores the card's description with its newest progress note", async () => {
    // Given an AI-Kanban server holding the card, and the office's settings for it
    const kanban = await startFakeKanban(() =>
      cardAnswer({
        id: "card-1",
        description: "Add CFD markets to the harness.",
        progress: [
          { at: "2026-11-27T01:00:00.000Z", note: "Research started." },
          { at: "2026-11-27T02:00:00.000Z", note: "Research finished." },
        ],
      }),
    );
    const { fake, agent } = await setUpMac("machine-air", "Air", {
      beforeStart: (home) => writeOfficeKanban(home.home, kanban.baseUrl),
    });
    fake.addSession({ sessionId: "s1", cwd: "/work/a" });
    await runHook(fake.home, {
      session_id: "s1",
      cwd: "/work/a",
      hook_event_name: "UserPromptSubmit",
      prompt: "start the CFD work",
    });
    await agent.flush();

    // When the tracking skill writes the session's card pointer
    fake.writeKanban("s1", {
      cardId: "card-1",
      cardNumber: 504,
      summary: "CFD markets",
      lastMirroredAt: "2026-11-27T02:00:00.000Z",
    });

    // Then the office asks the server for the full card with the configured login
    await vi.waitFor(() => expect(kanban.requests).toHaveLength(1));
    expect(kanban.requests[0]).toMatchObject({
      method: "POST",
      path: "/api/mcp",
      headers: { authorization: "Basic dGVzdDp0ZXN0" },
      body: {
        method: "tools/call",
        params: {
          name: "get_card_context",
          arguments: { id: "card-1", view: "full" },
        },
      },
    });

    // And the description is the card's description and its newest note
    await vi.waitFor(async () => {
      await agent.flush();
      expect((await officeSessions())[0]?.description).toBe(
        "Add CFD markets to the harness.\nResearch finished.",
      );
    });
  });

  it("fetches the card again when the pointer is re-stamped after a new note, and drops the card text when the pointer goes", async () => {
    // Given a card that gains a third note after the first fetch
    const notes = [
      { at: "2026-11-27T01:00:00.000Z", note: "Research started." },
      { at: "2026-11-27T02:00:00.000Z", note: "Research finished." },
      { at: "2026-11-27T03:00:00.000Z", note: "Plan approved." },
    ];
    const kanban = await startFakeKanban((_, count) =>
      cardAnswer({
        id: "card-1",
        description: "Add CFD markets.",
        progress: notes.slice(0, count + 1),
      }),
    );
    const { fake, agent } = await setUpMac("machine-air", "Air", {
      beforeStart: (home) => writeOfficeKanban(home.home, kanban.baseUrl),
    });
    fake.addSession({ sessionId: "s1", cwd: "/work/a" });
    await runHook(fake.home, {
      session_id: "s1",
      cwd: "/work/a",
      hook_event_name: "UserPromptSubmit",
      prompt: "start",
    });
    await agent.flush();
    const pointer = { cardId: "card-1", cardNumber: 504, summary: "CFD" };
    fake.writeKanban("s1", { ...pointer, lastMirroredAt: "t1" });
    const description = async () => {
      await agent.flush();
      return (await officeSessions())[0]?.description;
    };
    await vi.waitFor(async () =>
      expect(await description()).toBe("Add CFD markets.\nResearch finished."),
    );

    // When the skill re-stamps the pointer after mirroring the new note
    fake.writeKanban("s1", { ...pointer, lastMirroredAt: "t2" });

    // Then the description shows the new note
    await vi.waitFor(async () =>
      expect(await description()).toBe("Add CFD markets.\nPlan approved."),
    );

    // When the pointer is removed
    fake.removeKanban("s1");

    // Then the card text is gone
    await vi.waitFor(async () => expect(await description()).toBeUndefined());
  });

  it("keeps the earlier card text when a later fetch is refused or fails", async () => {
    // Given a card fetched once, then a server that refuses the login and then breaks
    const logs: string[] = [];
    const kanban = await startFakeKanban((_, count) =>
      count === 1
        ? cardAnswer({ id: "card-1", description: "Add CFD markets." })
        : count === 2
          ? { status: 401, body: { error: "unauthorized" } }
          : { status: 200, body: "not json" },
    );
    const { fake, agent } = await setUpMac("machine-air", "Air", {
      beforeStart: (home) => writeOfficeKanban(home.home, kanban.baseUrl),
      log: (line) => logs.push(line),
    });
    fake.addSession({ sessionId: "s1", cwd: "/work/a" });
    await runHook(fake.home, {
      session_id: "s1",
      cwd: "/work/a",
      hook_event_name: "UserPromptSubmit",
      prompt: "start",
    });
    await agent.flush();
    const pointer = { cardId: "card-1", cardNumber: 504, summary: "CFD" };
    fake.writeKanban("s1", { ...pointer, lastMirroredAt: "t1" });
    const description = async () => {
      await agent.flush();
      return (await officeSessions())[0]?.description;
    };
    await vi.waitFor(async () =>
      expect(await description()).toBe("Add CFD markets."),
    );

    // When the next two changes are fetched and both fail
    fake.writeKanban("s1", { ...pointer, lastMirroredAt: "t2" });
    await vi.waitFor(() => expect(kanban.requests).toHaveLength(2));
    fake.writeKanban("s1", { ...pointer, lastMirroredAt: "t3" });
    await vi.waitFor(() => expect(kanban.requests).toHaveLength(3));

    // Then the description is still the earlier text, and the log never holds the login
    expect(await description()).toBe("Add CFD markets.");
    expect(logs.join("\n")).not.toContain("dGVzdDp0ZXN0");
  });

  it("makes no call when neither the office config nor Claude Code's settings hold an AI-Kanban login", async () => {
    // Given a server that would answer, but no login anywhere on the Mac
    const kanban = await startFakeKanban(() =>
      cardAnswer({ id: "card-1", description: "Add CFD markets." }),
    );
    const { fake, agent } = await setUpMac("machine-air", "Air");
    fake.addSession({ sessionId: "s1", cwd: "/work/a" });
    await runHook(fake.home, {
      session_id: "s1",
      cwd: "/work/a",
      hook_event_name: "UserPromptSubmit",
      prompt: "start",
    });
    await agent.flush();

    // When a card pointer appears
    fake.writeKanban("s1", { cardId: "card-1", lastMirroredAt: "t1" });
    await agent.flush();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await agent.flush();

    // Then nothing was sent and the desk has no description
    expect(kanban.requests).toHaveLength(0);
    expect((await officeSessions())[0]?.description).toBeUndefined();
  });

  it("lets an away summary replace the card text for good, also after an agent restart", async () => {
    // Given a live session showing its card's text
    const kanban = await startFakeKanban(() =>
      cardAnswer({ id: "card-1", description: "Add CFD markets." }),
    );
    const mac = await setUpMac("machine-air", "Air", {
      beforeStart: (home) => writeOfficeKanban(home.home, kanban.baseUrl),
    });
    const live = await processes.live();
    mac.fake.addSession({
      sessionId: "s1",
      cwd: "/work/a",
      pid: live.pid,
      procStart: live.procStart,
    });
    mac.fake.addTranscript("s1", [prompt("start")]);
    const typed = async (agent: { flush(): Promise<void> }) => {
      await runHook(mac.fake.home, {
        session_id: "s1",
        cwd: "/work/a",
        hook_event_name: "UserPromptSubmit",
        prompt: "go on",
      });
      await agent.flush();
    };
    await typed(mac.agent);
    const pointer = { cardId: "card-1", cardNumber: 504, summary: "CFD" };
    mac.fake.writeKanban("s1", { ...pointer, lastMirroredAt: "t1" });
    const description = async (agent: { flush(): Promise<void> }) => {
      await agent.flush();
      return (await officeSessions())[0]?.description;
    };
    await vi.waitFor(async () =>
      expect(await description(mac.agent)).toBe("Add CFD markets."),
    );

    // When the owner comes back to an away summary and types
    mac.fake.addTranscript("s1", [
      prompt("start"),
      awaySummary("We're adding CFD markets."),
    ]);
    await typed(mac.agent);

    // Then the summary replaces the card text, and a new card note does not bring it back
    expect(await description(mac.agent)).toBe("We're adding CFD markets.");
    mac.fake.writeKanban("s1", { ...pointer, lastMirroredAt: "t2" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await description(mac.agent)).toBe("We're adding CFD markets.");

    // When the summary leaves the transcript's end, the agent restarts and the card changes again
    mac.fake.addTranscript("s1", [
      prompt("start"),
      awaySummary("We're adding CFD markets."),
      ...Array.from({ length: 80 }, (_, index) => filler(index)),
    ]);
    await mac.agent.stop();
    const restarted = await setUpMac("machine-air", "Air", { fake: mac.fake });
    mac.fake.writeKanban("s1", { ...pointer, lastMirroredAt: "t3" });
    await new Promise((resolve) => setTimeout(resolve, 300));

    // Then the summary still stands
    expect(await description(restarted.agent)).toBe(
      "We're adding CFD markets.",
    );
  }, 60_000);

  it("keeps an away summary over card text on a kept desk whose window closed, after an agent restart", async () => {
    // Given a hired desk whose description came from an away summary, whose window then closed
    const kanban = await startFakeKanban(() =>
      cardAnswer({ id: "card-1", description: "Add CFD markets." }),
    );
    const first = await setUpMac("machine-air", "Air", {
      beforeStart: (home) => writeOfficeKanban(home.home, kanban.baseUrl),
    });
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

    // When the agent restarts and the session's card pointer then appears
    await first.agent.stop();
    const second = await setUpMac("machine-air", "Air", { fake: first.fake });
    first.fake.writeKanban(sessionId, {
      cardId: "card-1",
      lastMirroredAt: "t1",
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await second.agent.flush();

    // Then the desk keeps the summary
    expect((await officeSessions())[0]).toMatchObject({
      notRunning: true,
      description: "We're fixing the login redirect.",
    });
  }, 60_000);

  it("copies the AI-Kanban login from Claude Code's settings into the office config at start, and uses it", async () => {
    // Given an office config with no AI-Kanban login, and Claude Code's settings holding one
    const kanban = await startFakeKanban(() =>
      cardAnswer({ id: "card-1", description: "Add CFD markets." }),
    );
    const { fake, agent } = await setUpMac("machine-air", "Air", {
      beforeStart: (home) => {
        writeOfficeConfig(home.home, {});
        addClaudeKanban(home.home, kanban.baseUrl, "Basic Y29weTpjb3B5");
      },
    });

    // When the agent has started
    // Then the office config holds the copied login, next to its own fields
    expect(readOfficeConfig(fake.home)).toEqual({
      mongodbUri: "mongodb://unused",
      mongodbDb: "unused",
      kanbanMcpUrl: `${kanban.baseUrl}/api/mcp`,
      kanbanAuthorization: "Basic Y29weTpjb3B5",
    });

    // And a card is fetched with it
    fake.addSession({ sessionId: "s1", cwd: "/work/a" });
    await runHook(fake.home, {
      session_id: "s1",
      cwd: "/work/a",
      hook_event_name: "UserPromptSubmit",
      prompt: "start",
    });
    await agent.flush();
    fake.writeKanban("s1", { cardId: "card-1", lastMirroredAt: "t1" });
    await vi.waitFor(() => expect(kanban.requests).toHaveLength(1));
    expect(kanban.requests[0]?.headers.authorization).toBe(
      "Basic Y29weTpjb3B5",
    );
  });

  it("copies the login again when the server refuses the copy after Claude Code's login changed, and retries once", async () => {
    // Given a copied login that the server no longer takes, and a new one in Claude Code's settings
    const kanban = await startFakeKanban((request) =>
      request.headers.authorization === "Basic bmV3Om5ldw=="
        ? cardAnswer({ id: "card-1", description: "Add CFD markets." })
        : { status: 401, body: { error: "unauthorized" } },
    );
    const { fake, agent } = await setUpMac("machine-air", "Air", {
      beforeStart: (home) => {
        writeOfficeConfig(home.home, {});
        addClaudeKanban(home.home, kanban.baseUrl, "Basic b2xkOm9sZA==");
      },
    });
    addClaudeKanban(fake.home, kanban.baseUrl, "Basic bmV3Om5ldw==");

    // When a card is fetched
    fake.addSession({ sessionId: "s1", cwd: "/work/a" });
    await runHook(fake.home, {
      session_id: "s1",
      cwd: "/work/a",
      hook_event_name: "UserPromptSubmit",
      prompt: "start",
    });
    await agent.flush();
    fake.writeKanban("s1", { cardId: "card-1", lastMirroredAt: "t1" });

    // Then the refused call is retried with the new login, which the office config now holds
    await vi.waitFor(async () => {
      await agent.flush();
      expect((await officeSessions())[0]?.description).toBe("Add CFD markets.");
    });
    expect(kanban.requests.map((r) => r.headers.authorization)).toEqual([
      "Basic b2xkOm9sZA==",
      "Basic bmV3Om5ldw==",
    ]);
    expect(readOfficeConfig(fake.home).kanbanAuthorization).toBe(
      "Basic bmV3Om5ldw==",
    );
  });
});
