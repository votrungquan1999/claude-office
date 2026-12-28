"use client";

import { useState } from "react";
import {
  type AnswerImprovementRequest,
  ImprovementDecision,
} from "@/shared/improvements";

type Phase = "idle" | "sending" | "saved" | "failed";

interface OwnerAnswerProps {
  machineId: string;
  itemId: string;
  decision?: ImprovementDecision;
  comment?: string;
  /** What to say after a Yes and after a No; without it the owner can only comment. */
  outcome?: Record<ImprovementDecision, string>;
  onSaved?: (comment: string) => void;
}

const CHOICES = [
  { decision: ImprovementDecision.Yes, label: "Yes" },
  { decision: ImprovementDecision.No, label: "No" },
];

/**
 * The owner's Yes or No and comment on one item; a press on Yes or No also saves what stands in the comment.
 * @param props - The item, its stored answer and what an answer leads to.
 * @returns The comment field, the buttons and what came of the last press.
 */
export function OwnerAnswer({
  machineId,
  itemId,
  decision,
  comment = "",
  outcome,
  onSaved,
}: OwnerAnswerProps) {
  const [stored, setStored] = useState({ decision, comment });
  const [draft, setDraft] = useState(comment);
  const [phase, setPhase] = useState<Phase>("idle");

  async function save(picked?: ImprovementDecision) {
    setPhase("sending");
    const answer: AnswerImprovementRequest = {
      machineId,
      itemId,
      decision: picked,
      comment: draft.trim(),
    };
    const response = await fetch("/api/office/improvements/answer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(answer),
    }).catch(() => null);
    if (!response?.ok) return setPhase("failed");
    setStored({
      decision: picked ?? stored.decision,
      comment: draft.trim(),
    });
    setPhase("saved");
    onSaved?.(draft.trim());
  }

  const changed = draft.trim() !== stored.comment;
  const button = "min-h-[44px] border-2 px-16 disabled:opacity-50";
  return (
    <div className="flex flex-col gap-8">
      <label className="flex flex-col gap-4 text-xs text-text-muted">
        Comment, if you like
        <textarea
          value={draft}
          rows={2}
          onChange={(event) => setDraft(event.target.value)}
          className="border-2 border-border bg-bg-dark p-6 text-sm text-text"
        />
      </label>
      <div className="flex flex-wrap items-center gap-8">
        {outcome &&
          CHOICES.map((choice) => (
            <button
              key={choice.decision}
              type="button"
              aria-pressed={stored.decision === choice.decision}
              disabled={phase === "sending"}
              onClick={() => void save(choice.decision)}
              className={`${button} min-w-[88px] ${stored.decision === choice.decision ? "border-accent-bright bg-active-bg" : "border-border bg-btn-bg hover:bg-btn-hover"}`}
            >
              {choice.label}
            </button>
          ))}
        {changed && (
          <button
            type="button"
            disabled={phase === "sending"}
            onClick={() => void save()}
            className={`${button} border-border bg-btn-bg hover:bg-btn-hover`}
          >
            Save comment
          </button>
        )}
        {phase === "saved" && !changed && (
          <span role="status" className="text-xs text-text-muted">
            Saved.
          </span>
        )}
      </div>
      {outcome && stored.decision && (
        <p className="text-xs">{outcome[stored.decision]}</p>
      )}
      {phase === "failed" && (
        <p role="alert" className="text-xs font-bold">
          Not saved. Reload the page and try again; the change may already be
          made.
        </p>
      )}
    </div>
  );
}
