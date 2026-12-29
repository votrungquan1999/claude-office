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
} from "./button-styles";
import { Fact, Words } from "./Fact";
import { NotSaved } from "./NotSaved";
import { sendAnswer } from "./send-answer";
import { TextChange } from "./TextChange";

interface ProposalCardProps {
  item: ImprovementDocument;
  /** The company it is for. */
  place: string;
  /** Called with each stored Yes or No. */
  onAnswered?: () => void;
}

const CARD = "border-2 border-border bg-bg";

/** What comes of the stored answer. */
function outcomeOf(item: ImprovementDocument, decision: ImprovementDecision) {
  if (decision === ImprovementDecision.No) return "Nothing changes.";
  return item.file
    ? `The Mac changes ${item.file.split("/").at(-1)} within 5 minutes, while it is on.`
    : "Nothing changes by itself: tell a Claude session to make this change.";
}

/**
 * A proposal that the owner can still answer: in full while it waits, one line once it is answered.
 * @param props - The proposal, its company and what to tell the list around it.
 * @returns A list item.
 */
export function ProposalCard({ item, place, onAnswered }: ProposalCardProps) {
  const [stored, setStored] = useState({
    decision: item.decision,
    comment: item.comment ?? "",
  });
  const [draft, setDraft] = useState(stored.comment);
  const [open, setOpen] = useState(!stored.decision);
  const [commenting, setCommenting] = useState(stored.comment !== "");
  const [phase, setPhase] = useState<"idle" | "sending" | "failed">("idle");

  async function save(picked?: ImprovementDecision) {
    setPhase("sending");
    const comment = draft.trim();
    const { machineId, itemId } = item;
    const saved = await sendAnswer({
      machineId,
      itemId,
      decision: picked,
      comment,
    });
    if (!saved) return setPhase("failed");
    setPhase("idle");
    setStored({ decision: picked ?? stored.decision, comment });
    if (!picked) return;
    setOpen(false);
    onAnswered?.();
  }

  if (!open && stored.decision) {
    return (
      <li
        className={`${CARD} flex flex-wrap items-center gap-x-20 gap-y-4 px-20 py-12`}
      >
        <div className="min-w-0 flex-[999_1_380px] wrap-anywhere">
          <p className="text-2xs text-text-soft">{place}</p>
          <h3 className="font-bold">
            You said {stored.decision}: {item.title}
          </h3>
          <p role="status" className="text-text-soft">
            {outcomeOf(item, stored.decision)}
          </p>
          {stored.decision === ImprovementDecision.Yes && !item.file && (
            <p className="text-text-soft">{item.where}</p>
          )}
          {stored.comment && (
            <p className="text-text-soft">Your comment: {stored.comment}</p>
          )}
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={QUIET_BUTTON}
        >
          Change my answer
        </button>
      </li>
    );
  }

  return (
    <li className={`${CARD} flex flex-col gap-16 p-20`}>
      <div>
        <p className="text-2xs text-text-soft">{place}</p>
        <h3 className="text-base leading-[1.35] font-bold text-pretty">
          {item.title}
        </h3>
      </div>
      <Fact name="Why">{item.cause}</Fact>
      <Fact name="Change">
        <Words>
          <TextChange oldText={item.oldText} newText={item.newText} />
        </Words>
      </Fact>
      <Fact name="After a yes">
        {item.file ? (
          <>
            <p>
              The Mac makes this change within 5 minutes, while it is on. It
              does not commit or push.
            </p>
            <p className="text-2xs text-text-soft">{item.file}</p>
          </>
        ) : (
          <>
            <p>
              Nothing changes by itself, because no file on the Mac holds this.
              Tell a Claude session to make the change.
            </p>
            {item.where && (
              <p className="text-2xs text-text-soft">{item.where}</p>
            )}
          </>
        )}
      </Fact>
      {commenting && (
        <label className="flex flex-col gap-4 text-2xs text-text-soft">
          Your comment, sent with your answer
          <textarea
            value={draft}
            rows={3}
            onChange={(event) => setDraft(event.target.value)}
            className={COMMENT_FIELD}
          />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-12">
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
            className={`${QUIET_BUTTON} px-8`}
          >
            Add a comment
          </button>
        )}
        {draft.trim() !== stored.comment && (
          <button
            type="button"
            disabled={phase === "sending"}
            onClick={() => void save()}
            className={`${QUIET_BUTTON} px-8`}
          >
            Save only the comment
          </button>
        )}
      </div>
      {stored.decision && (
        <p className="text-text-soft">Your answer now: {stored.decision}.</p>
      )}
      {phase === "failed" && <NotSaved />}
    </li>
  );
}
