import { describe, expect, it } from "vitest";
import { getDb } from "@/db/mongo";
import { useLiveProcesses } from "./live-process";
import { useMacHarness } from "./mac-harness";
import { pause, runHook } from "./run-hook";

describe("a finished turn ends a Move to Idle", () => {
  const { setUpMac, officeSessions } = useMacHarness();
  useLiveProcesses();

  /** A desk the owner moved to Idle during its first turn; `send` runs an event through the real hook. */
  async function idledDesk() {
    const { fake, agent } = await setUpMac("machine-air", "Air");
    fake.addSession({ sessionId: "s1", cwd: "/work/app" });
    async function send(event: Record<string, unknown>) {
      await runHook(fake.home, {
        session_id: "s1",
        cwd: "/work/app",
        ...event,
      });
      await agent.flush();
      return (await officeSessions())[0];
    }
    await send({ hook_event_name: "SessionStart", source: "startup" });
    const working = await send({
      hook_event_name: "UserPromptSubmit",
      prompt: "go",
    });
    // The harness has no route for the owner's mark, so it is written as the route would
    const db = await getDb();
    await db
      .collection("sessions")
      .updateOne(
        { sessionId: "s1" },
        { $set: { idledActivityAt: new Date(working?.activityAt ?? "") } },
      );
    const idled = (await officeSessions())[0];
    await pause(20);
    return { send, working, idled };
  }

  it("shows the desk Working again when the turn ends while a background job still runs", async () => {
    // Given a Working desk the owner moved to Idle
    const { send, working, idled } = await idledDesk();
    expect(idled?.state).toBe("idle");

    // When its turn ends with a background job still running
    const after = await send({
      hook_event_name: "Stop",
      background_tasks: [
        {
          id: "job1",
          type: "shell",
          status: "running",
          description: "Wait",
          command: "sleep 40",
        },
      ],
    });

    // Then the desk shows Working with a later last activity
    expect(after?.state).toBe("working");
    expect(Date.parse(after?.activityAt ?? "")).toBeGreaterThan(
      Date.parse(working?.activityAt ?? ""),
    );
  });

  it("shows the desk Waiting for you when the turn ends with nothing running", async () => {
    // Given a Working desk the owner moved to Idle
    const { send } = await idledDesk();

    // When its turn ends with nothing left running
    const after = await send({ hook_event_name: "Stop" });

    // Then the desk waits for the owner
    expect(after?.state).toBe("waitingForYou");
  });
});
