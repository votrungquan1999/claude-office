import { describe, expect, it } from "vitest";
import { useLiveProcesses } from "./live-process";
import { useMacHarness } from "./mac-harness";
import { runHook } from "./run-hook";

describe("a turn that ends on a usage limit waits for the owner", () => {
  const { setUpMac, officeSessions } = useMacHarness();
  const processes = useLiveProcesses();

  /** One interactive session in the middle of a turn; `send` runs an event through the real hook. */
  async function turnUnderWay() {
    const { fake, agent } = await setUpMac("machine-air", "Air");
    fake.addSession({ sessionId: "s1", cwd: "/work/app" });
    async function send(event: Record<string, unknown>) {
      await runHook(fake.home, {
        session_id: "s1",
        cwd: "/work/app",
        ...event,
      });
      await agent.flush();
      return (await officeSessions())[0]?.state;
    }
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    return { send };
  }

  it("shows Waiting for you when the turn stops on the session's usage limit", async () => {
    // Given a turn under way
    const { send } = await turnUnderWay();

    // When it stops because the session hit its usage limit
    const state = await send({
      hook_event_name: "StopFailure",
      error: "rate_limit",
      error_details: "429",
      last_assistant_message:
        "You've hit your session limit · resets 3pm (Asia/Saigon)",
    });

    // Then the desk waits for the owner instead of going Idle
    expect(state).toBe("waitingForYou");
  });

  it("shows Waiting for you for a session whose last turn hit the usage limit when the agent starts", async () => {
    // Given a live session whose transcript ends on Claude Code's usage-limit notice
    const live = await processes.live();
    await setUpMac("machine-air", "Air", {
      beforeStart: (fake) => {
        fake.addSession({
          sessionId: "s1",
          cwd: "/work/app",
          pid: live.pid,
          procStart: live.procStart,
          status: "idle",
        });
        fake.addTranscript("s1", [
          { type: "user", cwd: "/work/app", message: { content: "go on" } },
          {
            type: "assistant",
            cwd: "/work/app",
            isApiErrorMessage: true,
            error: "rate_limit",
            message: {
              content: [
                {
                  type: "text",
                  text: "You've hit your session limit · resets 3pm (Asia/Saigon)",
                },
              ],
            },
          },
        ]);
      },
    });

    // When the agent has started
    // Then the desk waits for the owner
    expect((await officeSessions())[0]?.state).toBe("waitingForYou");
  });
});
