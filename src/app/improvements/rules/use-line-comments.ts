import { useRef, useState } from "react";
import type { ImprovementDocument } from "@/shared/improvements";
import { sendAnswer } from "../send-answer";

/** The comment on one line, the same wherever the line is shown. */
export interface LineComment {
  /** What the office has. */
  stored: string;
  /** What stands in the field; absent while the field is closed. */
  draft?: string;
  phase: "idle" | "sending" | "saved" | "failed";
}

const NONE: LineComment = { stored: "", phase: "idle" };

/**
 * Keeps the comments on the lines of a list and stores each one when the owner leaves its field.
 * @param rules - The lines, with their stored comments.
 * @returns The comment of a line, what its field does, and how many are stored and not stored.
 */
export function useLineComments(rules: ImprovementDocument[]) {
  const [comments, setComments] = useState(
    () =>
      new Map<string, LineComment>(
        rules.map(({ itemId, comment = "" }) => [
          itemId,
          { stored: comment, phase: "idle" },
        ]),
      ),
  );
  // Pressing Save also leaves the field; what was sent last keeps that to one request.
  const sent = useRef(new Map<string, string>());

  const change = (
    id: string,
    next: (known: LineComment) => Partial<LineComment>,
  ) =>
    setComments((all) => {
      const known = all.get(id) ?? NONE;
      return new Map(all).set(id, { ...known, ...next(known) });
    });

  async function save({ machineId, itemId }: ImprovementDocument) {
    const { stored, draft } = comments.get(itemId) ?? NONE;
    const text = draft?.trim() ?? stored;
    if (text === (sent.current.get(itemId) ?? stored)) return;
    sent.current.set(itemId, text);
    change(itemId, () => ({ phase: "sending" }));
    const saved = await sendAnswer({ machineId, itemId, comment: text });
    if (!saved) sent.current.delete(itemId);
    change(itemId, (known) => ({
      stored: saved ? text : known.stored,
      // Words typed meanwhile are not stored yet.
      phase: known.draft?.trim() !== text ? "idle" : saved ? "saved" : "failed",
    }));
  }

  const all = [...comments.values()];
  return {
    commentOn: (rule: ImprovementDocument) => comments.get(rule.itemId) ?? NONE,
    open: ({ itemId }: ImprovementDocument) =>
      change(itemId, ({ stored }) => ({ draft: stored })),
    type: ({ itemId }: ImprovementDocument, draft: string) =>
      change(itemId, () => ({ draft, phase: "idle" })),
    save,
    stored: all.filter(({ stored }) => stored).length,
    failed: all.filter(({ phase }) => phase === "failed").length,
  };
}
