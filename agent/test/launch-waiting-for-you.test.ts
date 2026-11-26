import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { POST as moveToIdle } from "@/app/api/office/sessions/review-seen/route";
import { getDb } from "@/db/mongo";
import { sessionHeadersFor } from "@/test/owner-session";
import { postBlankHire } from "./hire-order";
import { useLiveProcesses } from "./live-process";
import { type MacHarness, useMacHarness } from "./mac-harness";
import { runHook } from "./run-hook";

type Mac = Awaited<ReturnType<MacHarness["setUpMac"]>>;

describe("a desk the office just opened a window for, before the owner types in it", () => {
  const { setUpMac, officeSessions } = useMacHarness();
  const processes = useLiveProcesses();

  /** Hires blank into a trusted folder the Mac knows and lets the agent open the window; returns the folder and the new session's id. */
  async function blankHire(mac: Mac) {
    const folder = mac.fake.makeFolder("app");
    mac.fake.trust(folder, true);
    await (await getDb()).collection("folders").insertOne({
      machineId: "machine-air",
      path: folder,
      companyMode: true,
      firstSeenAt: new Date(),
    });
    const { body } = await postBlankHire("machine-air", folder);
    await mac.agent.pollCommands();
    await mac.agent.flush();
    return { folder, sessionId: body?.sessionId ?? "" };
  }

  /** The owner moves the desk's Waiting for you to Idle, naming it by the time it showed. */
  async function moveDeskToIdle(sessionId: string, stateSince: string) {
    const headers = new Headers(
      (await sessionHeadersFor("owner@example.com")) ?? undefined,
    );
    headers.set("content-type", "application/json");
    const response = await moveToIdle(
      new NextRequest("http://localhost:4710/api/office/sessions/review-seen", {
        method: "POST",
        headers,
        body: JSON.stringify({
          items: [{ machineId: "machine-air", sessionId, stateSince }],
        }),
      }),
    );
    expect(await response.json()).toEqual({ marked: 1 });
  }

  it("shows a blank hire as Waiting for you while it starts and after Claude Code registers, and as working once the owner sends a prompt", async () => {
    // Given the owner hired blank into a trusted folder
    const mac = await setUpMac("machine-air", "Air");
    const { folder, sessionId } = await blankHire(mac);

    // Then the starting desk waits for the owner
    const [starting] = await officeSessions();
    expect(starting).toMatchObject({ starting: true, state: "waitingForYou" });

    // When Claude Code starts in the window, registers and fires its start hook
    const running = await processes.live();
    mac.terminal.startSession(sessionId, {
      cwd: folder,
      pid: running.pid,
      procStart: running.procStart,
    });
    await mac.agent.reconcile();
    await runHook(mac.fake.home, {
      session_id: sessionId,
      cwd: folder,
      hook_event_name: "SessionStart",
      source: "startup",
    });
    await mac.agent.flush();

    // Then the registered desk still waits for the owner
    const [registered] = await officeSessions();
    expect(registered).toMatchObject({ state: "waitingForYou" });
    expect(registered).not.toHaveProperty("starting");

    // When the owner sends a prompt in the window
    await runHook(mac.fake.home, {
      session_id: sessionId,
      cwd: folder,
      hook_event_name: "UserPromptSubmit",
      prompt: "Fix the login bug",
    });
    await runHook(mac.fake.home, {
      session_id: sessionId,
      cwd: folder,
      hook_event_name: "PreToolUse",
      tool_name: "Read",
      tool_use_id: "tool-1",
    });
    await mac.agent.flush();

    // Then normal tracking takes over
    const [prompted] = await officeSessions();
    expect(prompted.state).toBe("working");
  });

  it("keeps a starting desk in the same Waiting for you across an agent restart, and after Claude Code then registers", async () => {
    // Given a blank hire still starting when the agent restarts
    const first = await setUpMac("machine-air", "Air");
    const { folder, sessionId } = await blankHire(first);
    const [before] = await officeSessions();
    await first.agent.stop();
    const mac = await setUpMac("machine-air", "Air", { fake: first.fake });
    await mac.agent.flush();

    // Then it still waits for the owner, timed from the same moment
    const [restarted] = await officeSessions();
    expect(restarted).toMatchObject({
      starting: true,
      state: "waitingForYou",
      stateSince: before.stateSince,
    });

    // When Claude Code then starts in the window, registers and fires its start hook
    const running = await processes.live();
    mac.terminal.startSession(sessionId, {
      cwd: folder,
      pid: running.pid,
      procStart: running.procStart,
    });
    await mac.agent.reconcile();
    await runHook(mac.fake.home, {
      session_id: sessionId,
      cwd: folder,
      hook_event_name: "SessionStart",
      source: "startup",
    });
    await mac.agent.flush();

    // Then the registered desk still waits for the owner
    const [registered] = await officeSessions();
    expect(registered.state).toBe("waitingForYou");
  });

  it("lets the owner move a starting desk to Idle, and it stays Idle once Claude Code registers and after an agent restart", async () => {
    // Given a blank hire still starting, which the owner moves to Idle
    const first = await setUpMac("machine-air", "Air");
    const { folder, sessionId } = await blankHire(first);
    const [starting] = await officeSessions();
    await moveDeskToIdle(sessionId, starting.stateSince ?? "");
    expect((await officeSessions())[0].state).toBe("idle");

    // When Claude Code starts in the window, registers and fires its start hook
    const running = await processes.live();
    first.terminal.startSession(sessionId, {
      cwd: folder,
      pid: running.pid,
      procStart: running.procStart,
    });
    await first.agent.reconcile();
    await runHook(first.fake.home, {
      session_id: sessionId,
      cwd: folder,
      hook_event_name: "SessionStart",
      source: "startup",
    });
    await first.agent.flush();

    // Then it is still Idle
    expect((await officeSessions())[0].state).toBe("idle");

    // When the agent restarts
    await first.agent.stop();
    const mac = await setUpMac("machine-air", "Air", { fake: first.fake });
    await mac.agent.flush();

    // Then it is still Idle
    expect((await officeSessions())[0].state).toBe("idle");
  });

  it("keeps a registered desk the owner has not prompted in Waiting for you across an agent restart", async () => {
    // Given a blank hire whose Claude Code registered and started, with no prompt yet
    const first = await setUpMac("machine-air", "Air");
    const { folder, sessionId } = await blankHire(first);
    const running = await processes.live();
    first.terminal.startSession(sessionId, {
      cwd: folder,
      pid: running.pid,
      procStart: running.procStart,
    });
    await first.agent.reconcile();
    await runHook(first.fake.home, {
      session_id: sessionId,
      cwd: folder,
      hook_event_name: "SessionStart",
      source: "startup",
    });
    await first.agent.flush();

    // When the agent restarts
    await first.agent.stop();
    const mac = await setUpMac("machine-air", "Air", { fake: first.fake });
    await mac.agent.flush();

    // Then it still waits for the owner
    expect((await officeSessions())[0].state).toBe("waitingForYou");
  });
});
