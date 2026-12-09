import { describe, expect, it } from "vitest";
import { hookEventSchema } from "@/shared/hook-events";
import { reduceEvent } from "../../hooks/claude-office-hook.mjs";

const SECRET = "rm -rf /secret-command";

describe("the hook's field allowlist", () => {
  it("drops command text, tool output and error text, and matches what the agent's schema accepts", () => {
    // Given raw payloads that carry sensitive fields beside the allowed ones
    const bash = {
      hook_event_name: "PostToolUse",
      session_id: "s1",
      cwd: "/work",
      tool_name: "Bash",
      tool_use_id: "t1",
      tool_input: { command: SECRET, description: "Clean the build folder" },
      tool_response: { stdout: SECRET },
      error: SECRET,
      message: SECRET,
      last_assistant_message: SECRET,
      permission_suggestions: [SECRET],
      duration_ms: 12,
    };
    const submit = {
      hook_event_name: "UserPromptSubmit",
      session_id: "s1",
      prompt: "p".repeat(2500),
    };
    const fetchPage = {
      hook_event_name: "PreToolUse",
      session_id: "s1",
      tool_name: "WebFetch",
      tool_input: {
        url: "https://docs.example.com/a/b?token=abc",
        prompt: SECRET,
      },
    };
    const read = {
      hook_event_name: "PreToolUse",
      session_id: "s1",
      tool_name: "Read",
      tool_input: { file_path: "/Users/q/secret-dir/notes.md" },
    };

    // When the hook reduces them and the agent parses the result
    const reduced = [bash, fetchPage, read, submit].map((payload) =>
      reduceEvent(payload, 1000, {
        CLAUDE_CODE_BRIDGE_SESSION_ID: "session_x",
      }),
    );
    const parsed = reduced.map((event) => hookEventSchema.parse(event));

    // Then nothing sensitive survives, only the reduced input stays (a file step's folder goes to the local agent only), and both sides agree
    expect(JSON.stringify(reduced)).not.toContain(SECRET);
    expect(JSON.stringify(reduced)).not.toContain("token=abc");
    expect(reduced.map((event) => event.tool_input)).toEqual([
      { description: "Clean the build folder" },
      { domain: "docs.example.com" },
      { file_name: "notes.md", file_dir: "/Users/q/secret-dir" },
      undefined,
    ]);
    expect(reduced[3].prompt).toHaveLength(2000);
    expect(reduced[0]).toMatchObject({
      hookTs: 1000,
      bridgeSessionId: "session_x",
    });
    expect(parsed).toEqual(reduced);
  });

  it("forwards only the tail of a Stop's last answer and its follow-up marker, and no answer text on other events", () => {
    // Given a Stop with a long answer, and a PostToolUse carrying the same field
    const answer = `${"x".repeat(1500)}Want me to push?`;
    const stop = {
      hook_event_name: "Stop",
      session_id: "s1",
      stop_hook_active: true,
      last_assistant_message: answer,
    };
    const post = {
      hook_event_name: "PostToolUse",
      session_id: "s1",
      stop_hook_active: true,
      last_assistant_message: answer,
    };

    // When the hook reduces them and the agent parses the result
    const [reducedStop, reducedPost] = [stop, post].map((payload) =>
      reduceEvent(payload, 1000, {}),
    );

    // Then the Stop keeps the last 1000 characters and the marker, and the agent accepts it
    expect(reducedStop.stop_hook_active).toBe(true);
    expect(reducedStop.last_assistant_message).toBe(answer.slice(-1000));
    expect(String(reducedStop.last_assistant_message).endsWith("push?")).toBe(
      true,
    );
    expect(hookEventSchema.parse(reducedStop)).toEqual(reducedStop);

    // And other events carry neither field
    expect(reducedPost).not.toHaveProperty("last_assistant_message");
    expect(reducedPost).not.toHaveProperty("stop_hook_active");
  });

  it("forwards a StopFailure's error name, never its details or its last answer", () => {
    // Given a turn that stopped on the usage limit, with free text beside the error name
    const failure = {
      hook_event_name: "StopFailure",
      session_id: "s1",
      cwd: "/work",
      error: "rate_limit",
      error_details: SECRET,
      last_assistant_message: SECRET,
    };

    // When the hook reduces it
    const event = reduceEvent(failure, 1, {});

    // Then only the error name is kept, and the agent's schema accepts it
    expect(event).toEqual({
      hookTs: 1,
      hook_event_name: "StopFailure",
      session_id: "s1",
      cwd: "/work",
      error: "rate_limit",
    });
    expect(hookEventSchema.parse(event).error).toBe("rate_limit");
  });

  it("forwards the folder of a notebook edit and of a relative file path, resolved against the session folder", () => {
    // Given a NotebookEdit and a Read with a relative path
    const notebook = {
      hook_event_name: "PreToolUse",
      session_id: "s1",
      cwd: "/work",
      tool_name: "NotebookEdit",
      tool_input: {
        notebook_path: "/repos/ml/nb/a.ipynb",
        new_source: "SECRET",
      },
    };
    const relative = {
      hook_event_name: "PreToolUse",
      session_id: "s1",
      cwd: "/work",
      tool_name: "Read",
      tool_input: { file_path: "docs/readme.md" },
    };

    // When the hook reduces them
    const [reducedNotebook, reducedRelative] = [notebook, relative].map((p) =>
      reduceEvent(p, 1000, {}),
    );

    // Then each carries its folder, and the notebook's source text is dropped
    expect(reducedNotebook.tool_input).toEqual({ file_dir: "/repos/ml/nb" });
    expect(reducedRelative.tool_input).toEqual({
      file_dir: "/work/docs",
      file_name: "readme.md",
    });
  });

  it("cuts a pasted block out of the prompt before the 2,000-character cut, so typed words survive", () => {
    // Given a 2000-character paste in the real tag shape, then typed words
    const paste = `\n\n<pasted_content id="d296">${"P".repeat(2000)}</pasted_content id="d296">`;
    const payload = {
      hook_event_name: "UserPromptSubmit",
      session_id: "s1",
      prompt: `${paste} fix the login redirect`,
    };

    // When the hook reduces it and the agent parses the result
    const reduced = reduceEvent(payload, 1000, {});
    const parsed = hookEventSchema.parse(reduced);

    // Then the prompt keeps the typed words and none of the paste
    expect(parsed.prompt).toContain("fix the login redirect");
    expect(parsed.prompt).not.toContain("PPPP");
    expect(parsed.prompt).toContain("<pasted_content/>");
  });

  it("drops a long leading browser instruction block from the prompt before the cuts, so the typed words reach the agent", () => {
    // Given a Claude in Chrome first message: a 4,150-character instruction block, then what the owner typed
    const browser = `<browser_instruction># Claude in Chrome browser automation\n\n${"b".repeat(4080)}</browser_instruction>`;
    const typed = "i want a convenient way to write things down";
    for (const separator of ["\n", "\n\n", ""]) {
      // When the hook reduces it and the agent parses the result
      const parsed = hookEventSchema.parse(
        reduceEvent(
          {
            hook_event_name: "UserPromptSubmit",
            session_id: "s1",
            prompt: `${browser}${separator}${typed}`,
          },
          1000,
          {},
        ),
      );

      // Then both the prompt and the request text are only the typed words
      expect(parsed.prompt, JSON.stringify(separator)).toBe(typed);
      expect(parsed.full_prompt, JSON.stringify(separator)).toBe(typed);
    }
  });

  it("keeps a paste with an inner paste tag of another id as one paste", () => {
    // Given a blank paste, then a paste holding an inner tag, then typed words
    const prompt = `<pasted_content id="d1"> </pasted_content id="d1"><pasted_content id="d2">head <pasted_content id="in">x</pasted_content id="in"> tail</pasted_content id="d2"> fix it`;

    // When the hook reduces it
    const reduced = reduceEvent(
      { hook_event_name: "UserPromptSubmit", session_id: "s1", prompt },
      1000,
      {},
    );

    // Then only the typed words remain beside placeholders
    expect(reduced.prompt).toBe("<pasted_content/><pasted_content/> fix it");
  });

  it("passes on only the ids of the running and pending background jobs a turn end lists, never their commands or descriptions", () => {
    // Given a SubagentStop listing a running shell with a command, a running sub-agent, a job about to start and a finished job
    const payload = {
      hook_event_name: "SubagentStop",
      session_id: "s1",
      agent_id: "sub1",
      agent_type: "general-purpose",
      background_tasks: [
        {
          id: "b1",
          type: "shell",
          status: "running",
          description: SECRET,
          command: SECRET,
        },
        {
          id: "sub1",
          type: "subagent",
          status: "running",
          description: SECRET,
        },
        { id: "b3", type: "shell", status: "pending", command: SECRET },
        { id: "b2", type: "shell", status: "completed", command: SECRET },
      ],
    };

    // When the hook reduces it, before the agent's schema strips anything
    const reduced = reduceEvent(payload, 1000, {});

    // Then nothing but the ids of jobs still to finish leaves the hook, and the agent accepts them
    expect(JSON.stringify(reduced)).not.toContain(SECRET);
    expect(hookEventSchema.parse(reduced).background_task_ids).toEqual([
      "b1",
      "sub1",
      "b3",
    ]);
  });
});
