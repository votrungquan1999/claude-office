import { describe, expect, it } from "vitest";
import { useMacHarness } from "./mac-harness";
import { runHook } from "./run-hook";

/** A `background_tasks` entry as Claude Code sends it on Stop and SubagentStop. */
function task(id: string, type: "shell" | "subagent") {
  return type === "shell"
    ? { id, type, status: "running", description: "Wait", command: "sleep 40" }
    : {
        id,
        type,
        status: "running",
        description: "Background job",
        agent_type: "general-purpose",
      };
}

describe("a desk stays in Working while anything it started still runs", () => {
  const { setUpMac, officeSessions } = useMacHarness();

  it("keeps Working through every turn end that lists a running job, a paused sub-agent's own shell included, and waits for the owner once the list is empty", async () => {
    // Given one interactive session
    const { fake, agent } = await setUpMac("machine-air", "Air");
    fake.addSession({ sessionId: "s1", cwd: "/work/app" });
    /** Sends one event through the real hook and returns the state the office shows. */
    async function send(event: Record<string, unknown>) {
      await runHook(fake.home, {
        session_id: "s1",
        cwd: "/work/app",
        ...event,
      });
      await agent.flush();
      return (await officeSessions())[0]?.state;
    }
    const sub = { agent_id: "sub1", agent_type: "general-purpose" };
    const subTask = task("sub1", "subagent");
    const mainShell = task("main-shell", "shell");
    const subShell = task("sub-shell", "shell");
    await send({ hook_event_name: "SessionStart", source: "startup" });
    await send({ hook_event_name: "UserPromptSubmit", prompt: "run it" });
    await send({ ...sub, hook_event_name: "SubagentStart" });

    // When the turns go as Claude Code sent them in a real run: the main turn ends, the sub-agent pauses on its own shell, job notices start short turns, and the jobs end one by one
    const states = [
      await send({
        hook_event_name: "Stop",
        background_tasks: [subTask, mainShell, subShell],
      }),
      await send({
        ...sub,
        hook_event_name: "SubagentStop",
        background_tasks: [subTask, mainShell, subShell],
      }),
      await send({
        hook_event_name: "UserPromptSubmit",
        prompt: "<task-notification>sub1 is waiting</task-notification>",
      }),
      await send({
        hook_event_name: "Stop",
        background_tasks: [mainShell, subShell],
      }),
      await send({ ...sub, hook_event_name: "SubagentStart" }),
      await send({
        ...sub,
        hook_event_name: "SubagentStop",
        background_tasks: [subTask, mainShell],
      }),
      await send({
        hook_event_name: "UserPromptSubmit",
        prompt: "<task-notification>sub1 finished</task-notification>",
      }),
      await send({ hook_event_name: "Stop", background_tasks: [mainShell] }),
      await send({
        hook_event_name: "UserPromptSubmit",
        prompt: "<task-notification>main-shell finished</task-notification>",
      }),
      await send({ hook_event_name: "Stop", background_tasks: [] }),
    ];

    // Then the desk works until the last job ends, then waits for the owner
    expect(states).toEqual([
      "working",
      "working",
      "working",
      "working",
      "working",
      "working",
      "working",
      "working",
      "working",
      "waitingForYou",
    ]);
  }, 60_000);
});
