import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** A conversation file that a test writes line by line, as Claude Code does. */
export interface FakeConversation {
  /** The file; the hook input names it as `transcript_path`. */
  path: string;
  /** Appends the assistant message that calls a tool, and returns the call's id. */
  call(
    name: string,
    input: Record<string, unknown>,
    messageId?: string,
  ): string;
  /** Appends the result of a call. */
  result(callId: string): void;
  /** Appends the line of an earlier call once more, as Claude Code can do after a result. */
  repeatCall(callId: string): void;
  /** Does all the appending of `build` in one write, as Claude Code does for a message with two calls once its first prompt is answered. */
  inOneWrite(build: () => void): void;
  /** Appends text as it is, for a line that is cut off or cannot be read. */
  raw(text: string): void;
  /** The file of a helper of this conversation, beside it. */
  helper(agentId: string): FakeConversation;
}

/**
 * An empty conversation file at a path.
 * @param path - Where the file goes.
 * @returns The file.
 */
export function makeConversation(path: string): FakeConversation {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  /** The lines of a write that is still being put together. */
  let held: string | undefined;
  const callLines = new Map<string, object>();
  const append = (entry: object) => {
    const line = `${JSON.stringify(entry)}\n`;
    if (held === undefined) appendFileSync(path, line);
    else held += line;
  };
  return {
    path,
    call(name, input, messageId = `msg_${randomUUID()}`) {
      const id = `toolu_${randomUUID()}`;
      const line = {
        type: "assistant",
        message: {
          id: messageId,
          role: "assistant",
          content: [{ type: "tool_use", id, name, input }],
        },
      };
      callLines.set(id, line);
      append(line);
      return id;
    },
    result(callId) {
      append({
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: callId, content: "done" },
          ],
        },
      });
    },
    repeatCall(callId) {
      const line = callLines.get(callId);
      if (!line) throw new Error(`no call ${callId} was written`);
      append(line);
    },
    inOneWrite(build) {
      held = "";
      build();
      const lines = held;
      held = undefined;
      appendFileSync(path, lines);
    },
    raw(text) {
      appendFileSync(path, text);
    },
    helper(agentId) {
      return makeConversation(
        join(
          path.slice(0, -".jsonl".length),
          "subagents",
          `agent-${agentId}.jsonl`,
        ),
      );
    },
  };
}
