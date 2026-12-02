import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getDb } from "@/db/mongo";
import { postDismiss } from "./hire-order";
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

  it("sleeps instead of going home when its Terminal closed while the agent was down, and stays asleep through the next agent restart", async () => {
    // Given a conversation started by hand and prompted, then the agent stops
    const first = await setUpMac("machine-air", "Quan's MacBook Air");
    const running = await processes.live();
    first.fake.addSession({
      sessionId: "by-hand",
      cwd: "/work/app",
      pid: running.pid,
      procStart: running.procStart,
      name: "Fix the login bug",
    });
    const send = (event: Record<string, unknown>) =>
      runHook(first.fake.home, {
        session_id: "by-hand",
        cwd: "/work/app",
        ...event,
      });
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    await first.agent.reconcile();
    await first.agent.flush();
    await first.agent.stop();

    // When its Terminal closes while the agent is down, as in a Mac restart, and the agent starts again
    await running.kill();
    first.fake.removeSession("by-hand");
    const second = await setUpMac("machine-air", "Quan's MacBook Air", {
      fake: first.fake,
    });
    await second.agent.flush();

    // Then it sleeps at its desk with its name, waiting to be woken
    const [asleep] = await officeSessions(new Date(0));
    expect(asleep).toMatchObject({
      sessionId: "by-hand",
      state: "waitingForYou",
      notRunning: true,
      deskName: "Fix the login bug",
    });
    expect(asleep).not.toHaveProperty("endedAt");

    // When the agent restarts once more
    await second.agent.stop();
    const third = await setUpMac("machine-air", "Quan's MacBook Air", {
      fake: first.fake,
    });
    await third.agent.flush();

    // Then it is still asleep, timed from when it first fell asleep
    const [still] = await officeSessions(new Date(0));
    expect(still).toMatchObject({
      sessionId: "by-hand",
      state: "waitingForYou",
      notRunning: true,
      stateSince: asleep?.stateSince,
    });
  }, 60_000);

  it("goes home at the moment the owner dismisses it, with nothing to close", async () => {
    // Given a conversation started by hand, asleep after its Terminal closed
    const sessionId = randomUUID();
    const mac = await setUpMac("machine-air", "Quan's MacBook Air");
    const running = await processes.live();
    mac.fake.addSession({
      sessionId,
      cwd: "/work/app",
      pid: running.pid,
      procStart: running.procStart,
    });
    const send = (event: Record<string, unknown>) =>
      runHook(mac.fake.home, {
        session_id: sessionId,
        cwd: "/work/app",
        ...event,
      });
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    await mac.agent.reconcile();
    await mac.agent.flush();
    await running.kill();
    await mac.agent.reconcile();
    await mac.agent.flush();

    // When the owner dismisses it with one click
    const before = Date.now();
    const { response, body } = await postDismiss(
      "machine-air",
      sessionId,
      false,
    );
    expect(response.status).toBe(200);
    await mac.agent.pollCommands();
    await mac.agent.flush();

    // Then the order is done with no note, and the desk went home at the dismiss
    const order = await (await getDb())
      .collection("commands")
      .findOne({ _id: body?.orderId as never });
    expect(order).toMatchObject({ status: "done" });
    expect(order).not.toHaveProperty("note");
    const [desk] = await officeSessions(new Date(0));
    expect(desk).toMatchObject({ sessionId, state: "wentHome" });
    expect(desk).not.toHaveProperty("notRunning");
    expect(new Date(desk?.endedAt ?? 0).getTime()).toBeGreaterThanOrEqual(
      before,
    );
  }, 60_000);
});
