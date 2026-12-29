"use client";

import { useRef } from "react";
import type { ImprovementDocument } from "@/shared/improvements";
import { COMMENT_FIELD, QUIET_BUTTON } from "../button-styles";
import { TextChange } from "../TextChange";
import type { LineComment } from "./use-line-comments";

interface RuleRowProps {
  rule: ImprovementDocument;
  /** Small lines under its title: what happens to it, why, where it holds. */
  facts: string[];
  /** What the owner should know about it. */
  note?: string;
  comment: LineComment;
  onOpen: () => void;
  onType: (text: string) => void;
  onSave: () => void;
}

/**
 * One rule of the clean-up list with its words in sight, and a comment that is stored when the owner leaves its field.
 * @param props - The rule, what to say about it, its comment and what the field does.
 * @returns A list row.
 */
export function RuleRow({
  rule,
  facts,
  note,
  comment,
  onOpen,
  onType,
  onSave,
}: RuleRowProps) {
  const { stored, draft, phase } = comment;
  const pressed = useRef(false);

  /** Puts the cursor in the field that the owner just opened here. */
  const enter = (field: HTMLTextAreaElement | null) => {
    if (!field || !pressed.current) return;
    pressed.current = false;
    field.focus();
  };

  return (
    <li className="flex flex-col gap-8 border-t-2 border-border/60 px-20 py-16 first:border-t-0">
      <div className="flex items-start justify-between gap-16">
        <div className="min-w-0 wrap-anywhere">
          <h3 className="font-bold text-pretty">{rule.title}</h3>
          {facts.map((fact) => (
            <p key={fact} className="text-2xs text-text-soft">
              {fact}
            </p>
          ))}
        </div>
        {draft === undefined && (
          <button
            type="button"
            aria-label={`Comment on: ${rule.title}`}
            onClick={() => {
              pressed.current = true;
              onOpen();
            }}
            className={`${QUIET_BUTTON} -my-8 shrink-0`}
          >
            Comment
          </button>
        )}
      </div>
      {note && <p className="max-w-[70ch]">{note}</p>}
      <TextChange oldText={rule.oldText} newText={rule.newText} />
      {draft === undefined && stored && (
        <p className="text-approve wrap-anywhere">Your comment: {stored}</p>
      )}
      {draft !== undefined && (
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-4 text-2xs text-text-soft">
            Your comment on this line
            <textarea
              ref={enter}
              value={draft}
              rows={2}
              onChange={(event) => onType(event.target.value)}
              onBlur={onSave}
              className={COMMENT_FIELD}
            />
          </label>
          <div className="flex min-h-[44px] flex-wrap items-center gap-x-12">
            {phase === "saved" ? (
              <p role="status" className="text-text-soft">
                Saved.
              </p>
            ) : (
              <button
                type="button"
                disabled={phase === "sending"}
                onClick={onSave}
                className={QUIET_BUTTON}
              >
                Save
              </button>
            )}
            {phase === "failed" && (
              <p role="alert" className="font-bold">
                Not saved. Press Save to try again.
              </p>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
