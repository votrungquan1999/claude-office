import { useState } from "react";
import { MacBlock } from "@/office/offline";
import { CommandFailReason } from "@/shared/commands";
import { type OrderClickState, shortenPath } from "./DetailsPanel";
import { type OrderOutcomeWords, orderOutcomeText } from "./order-outcome";
import { postStartLeader } from "./startLeader";
import { useEscape } from "./useEscape";
import { useOrderStatus } from "./useOrderStatus";

/** What a failed start says when the Mac gave no sentence of its own. */
const FAILURE_TEXT: Partial<Record<CommandFailReason, string>> = {
  [CommandFailReason.ClaudeNotFound]: "Claude Code was not found on the Mac.",
  [CommandFailReason.Interrupted]:
    "The Mac's agent restarted before the window opened.",
  [CommandFailReason.InvalidOrder]: "The Mac refused the order as not valid.",
};

/** The start's own wording for each phase of the order. */
const START_WORDS: OrderOutcomeWords = {
  pending: "Sending to the Mac…",
  lostContact:
    "The office lost contact. The Mac may still start the leader; check the Mac before trying again.",
  checkMac:
    "The Mac took the order but the window has not opened. Check the Mac.",
  failed: (reason) =>
    FAILURE_TEXT[reason] ?? "The Mac could not open the window.",
};

/** The company a leader is started for. */
export interface StartLeaderCompany {
  name: string;
  machineId: string;
  /** Its folder on that Mac. */
  path: string;
}

interface StartLeaderDialogProps {
  company: StartLeaderCompany;
  machineName: string;
  /** Why the Mac cannot take orders; absent when it can. */
  block?: MacBlock;
  /** Whether the Mac's agent knows leaders. */
  knowsLeaders: boolean;
  onClose: () => void;
}

/**
 * Says what a leader does, starts one for a company and follows the order until it resolves.
 * @param props - The company and what its Mac can do.
 * @returns The dialog; it closes itself once the Mac opened the window.
 */
export function StartLeaderDialog({
  company,
  machineName,
  block,
  knowsLeaders,
  onClose,
}: StartLeaderDialogProps) {
  useEscape(onClose);
  const [start, setStart] = useState<OrderClickState>({});
  // The Mac opened the window; the leader's desk shows up by itself.
  const phase = useOrderStatus(start.orderId ?? null, onClose);
  const sending = start.sending === true || phase.phase === "pending";
  const outcome = start.error ?? orderOutcomeText(phase, START_WORDS);
  const submit = async () => {
    setStart({ sending: true });
    const result = await postStartLeader({
      machineId: company.machineId,
      folder: company.path,
    });
    setStart(
      result.ok ? { orderId: result.order.orderId } : { error: result.error },
    );
  };
  const offline = block === MacBlock.Offline;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Start a leader"
      data-testid="start-leader-dialog"
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-12 pt-[calc(12px+var(--safe-top))]"
    >
      <div className="flex max-h-full w-[420px] max-w-full flex-col gap-10 overflow-y-auto border-2 border-border bg-bg p-12 text-sm">
        <div className="flex items-start justify-between gap-8">
          <h2 className="min-w-0 text-lg font-bold break-words">
            Start a leader for {company.name}
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="shrink-0 px-8 text-lg leading-none hover:bg-btn-hover"
          >
            ×
          </button>
        </div>
        <p className="text-xs">
          It answers questions from the employees you hire here from now on, and
          from those you tell it to take over: one by name, or everyone. What it
          is not sure about stays with you.
        </p>
        <p className="text-xs break-words text-text-muted">
          {machineName}
          {offline ? " · offline" : ""} · {shortenPath(company.path)}
        </p>
        {offline && (
          <p className="text-xs">
            {machineName} is offline. You can start the leader when it is back.
          </p>
        )}
        {!offline && !knowsLeaders && (
          <p className="text-xs">Update this Mac's agent to start a leader.</p>
        )}
        {outcome && (
          <p
            role="status"
            data-testid="start-leader-outcome"
            className="text-xs font-bold break-words"
          >
            {outcome}
          </p>
        )}
        <button
          type="button"
          data-testid="start-leader-submit"
          disabled={block !== undefined || !knowsLeaders || sending}
          onClick={() => void submit()}
          className="h-40 border-2 border-border bg-btn-bg px-10 hover:bg-btn-hover disabled:opacity-50"
        >
          {outcome && !sending ? "Try again" : "Start leader"}
        </button>
      </div>
    </div>
  );
}
