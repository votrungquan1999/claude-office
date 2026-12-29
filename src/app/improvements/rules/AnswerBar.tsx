"use client";

import { useState } from "react";
import {
  ImprovementDecision,
  type ImprovementDocument,
} from "@/shared/improvements";
import {
  COMMENT_FIELD,
  PLAIN_BUTTON,
  PRIMARY_BUTTON,
  QUIET_BUTTON,
} from "../button-styles";
import { NotSaved } from "../NotSaved";
import { sendAnswer } from "../send-answer";

interface AnswerBarProps {
  item: ImprovementDocument;
  /** How many lines have a comment, and how many comments could not be stored. */
  comments: number;
  failed: number;
}

/** What the bar says of the stored answer; the Mac never carries this list out by itself. */
const OUTCOME = {
  yes: "Nothing changes by itself: tell a Claude session to carry it out.",
  no: "The rules stay as they are.",
};

/**
 * The owner's one answer to the whole list, at the bottom of the screen.
 * @param props - The list and the number of comments on its lines.
 * @returns The bar.
 */
export function AnswerBar({ item, comments, failed }: AnswerBarProps) {
  const [decision, setDecision] = useState(item.decision);
  const [changing, setChanging] = useState(!item.decision);
  const [comment, setComment] = useState(item.comment ?? "");
  const [commenting, setCommenting] = useState(false);
  const [phase, setPhase] = useState<"idle" | "sending" | "failed">("idle");

  async function save(picked: ImprovementDecision) {
    setPhase("sending");
    const { machineId, itemId } = item;
    const saved = await sendAnswer({
      machineId,
      itemId,
      decision: picked,
      comment: comment.trim(),
    });
    if (!saved) return setPhase("failed");
    setPhase("idle");
    setDecision(picked);
    setChanging(false);
    setCommenting(false);
  }

  const given =
    comments === 0
      ? "No comments on its lines yet."
      : `${comments} ${comments === 1 ? "line has" : "lines have"} your comment.`;
  return (
    <section
      aria-label="Your answer to the whole list"
      className="sticky bottom-0 border-t-2 border-border bg-bg"
    >
      <div className="mx-auto flex max-w-[868px] flex-wrap items-center gap-x-12 gap-y-8 px-16 pt-12 pb-[calc(12px+env(safe-area-inset-bottom,0px))]">
        <div role="status" className="min-w-0 flex-[999_1_300px]">
          <p className="font-bold">
            {decision
              ? `You said ${decision} to the whole list`
              : "Your answer to the whole list"}
          </p>
          <p className="text-2xs text-text-soft">
            {decision && `${OUTCOME[decision]} `}
            {given}
          </p>
          {comment.trim() && !commenting && (
            <p className="line-clamp-2 text-2xs text-text-soft wrap-anywhere">
              Your comment: {comment}
            </p>
          )}
          {failed > 0 && (
            <p className="font-bold text-warning">
              {failed === 1 ? "1 comment is" : `${failed} comments are`} not
              saved. Press Save at that line again.
            </p>
          )}
        </div>
        {commenting && (
          <label className="flex w-full flex-col gap-4 text-2xs text-text-soft">
            Your comment, sent with your answer
            <textarea
              value={comment}
              rows={2}
              onChange={(event) => setComment(event.target.value)}
              className={COMMENT_FIELD}
            />
          </label>
        )}
        {changing ? (
          <>
            <button
              type="button"
              disabled={phase === "sending"}
              onClick={() => void save(ImprovementDecision.Yes)}
              className={PRIMARY_BUTTON}
            >
              Yes
            </button>
            <button
              type="button"
              disabled={phase === "sending"}
              onClick={() => void save(ImprovementDecision.No)}
              className={PLAIN_BUTTON}
            >
              No
            </button>
            {!commenting && (
              <button
                type="button"
                onClick={() => setCommenting(true)}
                className={QUIET_BUTTON}
              >
                Add a comment
              </button>
            )}
          </>
        ) : (
          <button
            type="button"
            onClick={() => setChanging(true)}
            className={QUIET_BUTTON}
          >
            Change my answer
          </button>
        )}
        {phase === "failed" && <NotSaved />}
      </div>
    </section>
  );
}
