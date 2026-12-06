import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { POST as reviewSeen } from "@/app/api/office/sessions/review-seen/route";
import { getDb } from "@/db/mongo";
import { sessionHeadersFor } from "@/test/owner-session";
import { postDismiss, postWake } from "./hire-order";
import { useLiveProcesses } from "./live-process";
import { type MacHarness, useMacHarness } from "./mac-harness";
import { runHook } from "./run-hook";

type Mac = Awaited<ReturnType<MacHarness["setUpMac"]>>;

/**
 * The owner presses Move to Idle on the desk as the office shows it.
 * @param sessionId - The conversation.
 * @param stateSince - The time in state the office showed.
 */
async function moveToIdle(sessionId: string, stateSince: string) {
  const headers = new Headers(
    (await sessionHeadersFor("owner@example.com")) ?? undefined,
  );
  headers.set("content-type", "application/json");
  const response = await reviewSeen(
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

describe("a woken conversation comes back to the room it was in when it closed", () => {
  const { setUpMac, officeSessions } = useMacHarness();
  const processes = useLiveProcesses();

  /**
   * A conversation started by hand in a trusted folder, prompted, whose turn then ends as the given hooks leave it.
   * @param mac - The Mac.
   * @param turn - Hooks sent after the prompt.
   * @returns The session id, its folder and its running process.
   */
  async function startedByHand(mac: Mac, turn: Array<Record<string, unknown>>) {
    const folder = mac.fake.makeFolder("app");
    mac.fake.trust(folder, true);
    const sessionId = "00000000-0000-4000-8000-000000000021";
    const running = await processes.live();
    mac.fake.addSession({
      sessionId,
      cwd: folder,
      pid: running.pid,
      procStart: running.procStart,
    });
    const send = (event: Record<string, unknown>) =>
      runHook(mac.fake.home, { session_id: sessionId, cwd: folder, ...event });
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "Fix it" });
    for (const event of turn) await send(event);
    await mac.agent.reconcile();
    await mac.agent.flush();
    return { sessionId, folder, running };
  }

  /**
   * Closes its window, wakes it, and lets Claude Code register in the new window.
   * @param mac - The Mac.
   * @param desk - What `startedByHand` returned.
   */
  async function closeThenWake(
    mac: Mac,
    desk: Awaited<ReturnType<typeof startedByHand>>,
  ) {
    await desk.running.kill();
    mac.fake.removeSession(desk.sessionId);
    await mac.agent.reconcile();
    await mac.agent.flush();
    mac.fake.addTranscript(desk.sessionId, [{ type: "user" }]);
    const { response } = await postWake("machine-air", desk.sessionId);
    expect(response.status).toBe(200);
    await mac.agent.pollCommands();
    await mac.agent.flush();
    const again = await processes.live();
    mac.terminal.startSession(desk.sessionId, {
      cwd: desk.folder,
      pid: again.pid,
      procStart: again.procStart,
    });
    await mac.agent.reconcile();
    await mac.agent.flush();
  }

  /**
   * The owner moves the desk's finished turn to Idle, as the office shows it.
   * @param sessionId - The conversation.
   */
  async function ownerMovesToIdle(sessionId: string) {
    const [shown] = await officeSessions();
    expect(shown).toMatchObject({ state: "waitingForYou" });
    await moveToIdle(sessionId, shown?.stateSince ?? "");
    expect((await officeSessions())[0]).toMatchObject({ state: "idle" });
  }

  /**
   * Leaves the desk's row in Review, as an agent that still sorted finished turns stored it.
   * @param sessionId - The conversation.
   */
  async function storedInReview(sessionId: string) {
    await (await getDb())
      .collection("sessions")
      .updateOne({ sessionId }, { $set: { state: "review" } });
    expect((await officeSessions())[0]).toMatchObject({ state: "review" });
  }

  it("comes back to Waiting for you when its turn had ended with nothing to show", async () => {
    // Given a conversation whose turn ended with no text, waiting for the owner, then its window closed
    const mac = await setUpMac("machine-air", "Air");
    const desk = await startedByHand(mac, [{ hook_event_name: "Stop" }]);
    expect((await officeSessions())[0]).toMatchObject({
      state: "waitingForYou",
    });

    // When the owner wakes it and Claude Code registers in the new window
    await closeThenWake(mac, desk);

    // Then it waits for the owner again, no longer starting or asleep
    const [woken] = await officeSessions();
    expect(woken).toMatchObject({
      sessionId: desk.sessionId,
      state: "waitingForYou",
    });
    expect(woken).not.toHaveProperty("starting");
    expect(woken).not.toHaveProperty("notRunning");
  }, 60_000);

  it("comes back Idle when the owner had moved its question to Idle before it closed", async () => {
    // Given a conversation whose turn ended asking the owner, which the owner moved to Idle
    const mac = await setUpMac("machine-air", "Air");
    const desk = await startedByHand(mac, [
      {
        hook_event_name: "Stop",
        last_assistant_message: "Which database should I use?",
      },
    ]);
    const [asked] = await officeSessions();
    expect(asked).toMatchObject({ state: "waitingForYou" });
    await moveToIdle(desk.sessionId, asked?.stateSince ?? "");

    // When its window closes, the owner wakes it and Claude Code registers in the new window
    await closeThenWake(mac, desk);

    // Then it is Idle, as the owner left it
    const [woken] = await officeSessions();
    expect(woken).toMatchObject({ sessionId: desk.sessionId, state: "idle" });
  }, 60_000);

  it("comes back to Review after an agent restart while its new window was still opening", async () => {
    // Given a conversation stored in Review, then its window closed
    const first = await setUpMac("machine-air", "Air");
    const desk = await startedByHand(first, [
      { hook_event_name: "Stop", last_assistant_message: "Done." },
    ]);
    await storedInReview(desk.sessionId);
    await desk.running.kill();
    first.fake.removeSession(desk.sessionId);
    await first.agent.reconcile();
    await first.agent.flush();
    first.fake.addTranscript(desk.sessionId, [{ type: "user" }]);

    // When the owner wakes it and the agent restarts before Claude Code registers in the new window
    const { response } = await postWake("machine-air", desk.sessionId);
    expect(response.status).toBe(200);
    await first.agent.pollCommands();
    await first.agent.flush();
    expect((await officeSessions())[0]).toMatchObject({ starting: true });
    await first.agent.stop();
    const second = await setUpMac("machine-air", "Air", { fake: first.fake });
    await second.agent.flush();
    const again = await processes.live();
    second.fake.addSession({
      entrypoint: "cli",
      sessionId: desk.sessionId,
      cwd: desk.folder,
      pid: again.pid,
      procStart: again.procStart,
    });
    await second.agent.reconcile();
    await second.agent.flush();

    // Then it is back in Review
    const [woken] = await officeSessions();
    expect(woken).toMatchObject({ sessionId: desk.sessionId, state: "review" });
    expect(woken).not.toHaveProperty("starting");
  }, 60_000);

  it("comes back Idle after the agent restarted while it slept", async () => {
    // Given a conversation the owner moved to Idle, then its window closed
    const first = await setUpMac("machine-air", "Air");
    const desk = await startedByHand(first, [{ hook_event_name: "Stop" }]);
    await ownerMovesToIdle(desk.sessionId);
    await desk.running.kill();
    first.fake.removeSession(desk.sessionId);
    await first.agent.reconcile();
    await first.agent.flush();
    first.fake.addTranscript(desk.sessionId, [{ type: "user" }]);

    // When the agent restarts, writing the sleeper's row again, and the owner then wakes it
    await first.agent.stop();
    const second = await setUpMac("machine-air", "Air", { fake: first.fake });
    await second.agent.flush();
    expect((await officeSessions())[0]).toMatchObject({ notRunning: true });
    expect(
      (await postWake("machine-air", desk.sessionId)).response.status,
    ).toBe(200);
    await second.agent.pollCommands();
    const again = await processes.live();
    second.terminal.startSession(desk.sessionId, {
      cwd: desk.folder,
      pid: again.pid,
      procStart: again.procStart,
    });
    await second.agent.reconcile();
    await second.agent.flush();

    // Then it is Idle, not waiting for the owner
    const [woken] = await officeSessions();
    expect(woken).toMatchObject({ sessionId: desk.sessionId, state: "idle" });
  }, 60_000);

  it("comes back to Review when it had gone home from Review", async () => {
    // Given a conversation stored in Review
    const mac = await setUpMac("machine-air", "Air");
    const desk = await startedByHand(mac, [
      { hook_event_name: "Stop", last_assistant_message: "Done." },
    ]);
    await storedInReview(desk.sessionId);

    // When /clear sends it home
    await runHook(mac.fake.home, {
      session_id: desk.sessionId,
      cwd: desk.folder,
      hook_event_name: "SessionEnd",
      reason: "clear",
    });
    mac.fake.updateSession(desk.sessionId, {
      sessionId: "00000000-0000-4000-8000-000000000099",
    });
    await mac.agent.reconcile();
    await mac.agent.flush();
    const home = (await officeSessions(new Date(0))).find(
      (row) => row.sessionId === desk.sessionId,
    );
    expect(home).toMatchObject({ state: "wentHome" });

    // And the owner wakes it and Claude Code registers in the new window
    mac.fake.addTranscript(desk.sessionId, [{ type: "user" }]);
    expect(
      (await postWake("machine-air", desk.sessionId)).response.status,
    ).toBe(200);
    await mac.agent.pollCommands();
    const again = await processes.live();
    mac.terminal.startSession(desk.sessionId, {
      cwd: desk.folder,
      pid: again.pid,
      procStart: again.procStart,
    });
    await mac.agent.reconcile();
    await mac.agent.flush();

    // Then it is back in Review
    const woken = (await officeSessions()).find(
      (row) => row.sessionId === desk.sessionId,
    );
    expect(woken).toMatchObject({ state: "review" });
  }, 60_000);

  it("keeps its room when the owner dismisses it while its new window still waits at the Mac", async () => {
    // Given a conversation the owner moved to Idle in a folder Claude Code does not trust yet, then its window closed
    const mac = await setUpMac("machine-air", "Air");
    const desk = await startedByHand(mac, [{ hook_event_name: "Stop" }]);
    await ownerMovesToIdle(desk.sessionId);
    mac.fake.trust(desk.folder, false);
    await desk.running.kill();
    mac.fake.removeSession(desk.sessionId);
    await mac.agent.reconcile();
    await mac.agent.flush();
    mac.fake.addTranscript(desk.sessionId, [{ type: "user" }]);

    // When the owner wakes it, and dismisses it while the new window waits at the trust question
    expect(
      (await postWake("machine-air", desk.sessionId)).response.status,
    ).toBe(200);
    await mac.agent.pollCommands();
    await mac.agent.flush();
    expect((await officeSessions())[0]).toMatchObject({ waitingAtMac: true });
    expect(
      (await postDismiss("machine-air", desk.sessionId)).response.status,
    ).toBe(200);
    await mac.agent.pollCommands();
    await mac.agent.flush();

    // And wakes it again once the folder is trusted, and Claude Code registers
    mac.fake.trust(desk.folder, true);
    expect(
      (await postWake("machine-air", desk.sessionId)).response.status,
    ).toBe(200);
    await mac.agent.pollCommands();
    const again = await processes.live();
    mac.terminal.startSession(desk.sessionId, {
      cwd: desk.folder,
      pid: again.pid,
      procStart: again.procStart,
    });
    await mac.agent.reconcile();
    await mac.agent.flush();

    // Then it is Idle, the room it first closed from
    const [woken] = await officeSessions();
    expect(woken).toMatchObject({ sessionId: desk.sessionId, state: "idle" });
  }, 60_000);

  it("comes back Idle when its row was stored before closed rooms were kept", async () => {
    // Given a conversation asking the owner whose window closed, stored without the room it closed from
    const mac = await setUpMac("machine-air", "Air");
    const desk = await startedByHand(mac, [
      { hook_event_name: "Stop", last_assistant_message: "Which one?" },
    ]);
    await desk.running.kill();
    mac.fake.removeSession(desk.sessionId);
    await mac.agent.reconcile();
    await mac.agent.flush();
    await (await getDb())
      .collection("sessions")
      .updateOne({ sessionId: desk.sessionId }, { $unset: { restRoom: "" } });

    // When the owner wakes it and Claude Code registers in the new window
    mac.fake.addTranscript(desk.sessionId, [{ type: "user" }]);
    const { response } = await postWake("machine-air", desk.sessionId);
    expect(response.status).toBe(200);
    await mac.agent.pollCommands();
    const again = await processes.live();
    mac.terminal.startSession(desk.sessionId, {
      cwd: desk.folder,
      pid: again.pid,
      procStart: again.procStart,
    });
    await mac.agent.reconcile();
    await mac.agent.flush();

    // Then it is Idle
    const [woken] = await officeSessions();
    expect(woken).toMatchObject({ sessionId: desk.sessionId, state: "idle" });
  }, 60_000);
});
