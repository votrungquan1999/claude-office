import { describe, expect, it } from "vitest";
import { useLiveProcesses } from "./live-process";
import { useMacHarness } from "./mac-harness";
import { runHook } from "./run-hook";

describe("a conversation started by hand that closes", () => {
  const { setUpMac, officeSessions } = useMacHarness();
  const processes = useLiveProcesses();

  it("sleeps at its desk in Waiting for you, marked not running, when its process dies", async () => {
    // Given a conversation the owner started in Terminal and prompted
    const mac = await setUpMac("machine-air", "Quan's MacBook Air");
    const running = await processes.live();
    mac.fake.addSession({
      sessionId: "by-hand",
      cwd: "/work/app",
      pid: running.pid,
      procStart: running.procStart,
    });
    const send = (event: Record<string, unknown>) =>
      runHook(mac.fake.home, {
        session_id: "by-hand",
        cwd: "/work/app",
        ...event,
      });
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    await mac.agent.reconcile();
    await mac.agent.flush();

    // When its Terminal closes and the Mac checks its sessions
    await running.kill();
    await mac.agent.reconcile();
    await mac.agent.flush();

    // Then it waits for the owner to wake it instead of going home
    const [desk] = await officeSessions(new Date(0));
    expect(desk).toMatchObject({
      sessionId: "by-hand",
      state: "waitingForYou",
      notRunning: true,
    });
    expect(desk).not.toHaveProperty("endedAt");
    expect(desk).not.toHaveProperty("kept");
  }, 60_000);

  it("comes back to its desk on its own when the same conversation runs again in a new process", async () => {
    // Given a conversation started by hand that is asleep after its Terminal closed
    const mac = await setUpMac("machine-air", "Quan's MacBook Air");
    const first = await processes.live();
    mac.fake.addSession({
      sessionId: "by-hand",
      cwd: "/work/app",
      pid: first.pid,
      procStart: first.procStart,
    });
    const send = (event: Record<string, unknown>) =>
      runHook(mac.fake.home, {
        session_id: "by-hand",
        cwd: "/work/app",
        ...event,
      });
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    await mac.agent.reconcile();
    await mac.agent.flush();
    await first.kill();
    await mac.agent.reconcile();
    await mac.agent.flush();
    expect((await officeSessions(new Date(0)))[0]).toMatchObject({
      notRunning: true,
    });

    // When an editor reopens the same conversation in a new process, seen only in the registry
    const second = await processes.live();
    mac.fake.removeSession("by-hand");
    mac.fake.addSession({
      sessionId: "by-hand",
      cwd: "/work/app",
      pid: second.pid,
      procStart: second.procStart,
      status: "idle",
    });
    await mac.agent.reconcile();
    await mac.agent.flush();

    // Then the desk runs again, no longer asleep
    const [desk] = await officeSessions(new Date(0));
    expect(desk).toMatchObject({ sessionId: "by-hand", state: "idle" });
    expect(desk).not.toHaveProperty("notRunning");
    expect(desk).not.toHaveProperty("endedAt");
  }, 60_000);

  it("goes home instead of sleeping when /clear ends it, and sleeps when it closes", async () => {
    // Given two conversations started by hand and prompted
    const mac = await setUpMac("machine-air", "Quan's MacBook Air");
    for (const sessionId of ["cleared", "closed"]) {
      mac.fake.addSession({ sessionId, cwd: `/work/${sessionId}` });
      await runHook(mac.fake.home, {
        session_id: sessionId,
        cwd: `/work/${sessionId}`,
        hook_event_name: "SessionStart",
        source: "startup",
      });
      await runHook(mac.fake.home, {
        session_id: sessionId,
        cwd: `/work/${sessionId}`,
        hook_event_name: "UserPromptSubmit",
        prompt: "go",
      });
    }

    // When one is ended by /clear and the other closes
    await runHook(mac.fake.home, {
      session_id: "cleared",
      cwd: "/work/cleared",
      hook_event_name: "SessionEnd",
      reason: "clear",
    });
    await runHook(mac.fake.home, {
      session_id: "closed",
      cwd: "/work/closed",
      hook_event_name: "SessionEnd",
      reason: "other",
    });
    await mac.agent.flush();

    // Then the cleared one went home and the closed one sleeps
    const desks = await officeSessions(new Date(0));
    expect(desks.find((d) => d.sessionId === "cleared")?.state).toBe(
      "wentHome",
    );
    expect(desks.find((d) => d.sessionId === "closed")).toMatchObject({
      state: "waitingForYou",
      notRunning: true,
    });
  }, 60_000);
});
