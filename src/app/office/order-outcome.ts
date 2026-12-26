import { CommandFailReason } from "../../shared/commands";
import type { OrderPhase } from "./useOrderStatus";

// Only types come through the "@" alias or from the page here: the Mac's agent says these words too, for the leader.

/** The wording one kind of order uses for the phases that differ between kinds. */
export interface OrderOutcomeWords {
  pending: string;
  lostContact: string;
  checkMac: string;
  /** What a failed order says for its reason. */
  failed: (reason: CommandFailReason) => string;
}

const HIRE_FAILURES: Record<CommandFailReason, string> = {
  [CommandFailReason.FolderMissing]: "The folder is missing on the Mac.",
  [CommandFailReason.ClaudeNotFound]: "Claude Code was not found on the Mac.",
  [CommandFailReason.LaunchFailed]: "The Mac could not open the window.",
  [CommandFailReason.Interrupted]:
    "The Mac's agent restarted before the window opened.",
  [CommandFailReason.ConversationNotFound]: "The conversation was not found.",
  [CommandFailReason.OpenElsewhere]: "That conversation is open elsewhere.",
  [CommandFailReason.CannotCheckOpen]:
    "The Mac could not check whether that conversation is open elsewhere.",
  [CommandFailReason.InvalidOrder]: "The Mac refused the order as not valid.",
};

/** The hire's own wording for each phase of the order. */
export const HIRE_WORDS: OrderOutcomeWords = {
  pending: "Sending to the Mac…",
  lostContact:
    "The office lost contact. The Mac may still run the hire; check the Mac before trying again.",
  checkMac:
    "The Mac took the order but the window has not opened. Check the Mac.",
  failed: (reason) => HIRE_FAILURES[reason],
};

const WAKE_FAILURES: Record<CommandFailReason, string> = {
  [CommandFailReason.FolderMissing]:
    "Not woken: the folder is missing on the Mac.",
  [CommandFailReason.ClaudeNotFound]:
    "Not woken: Claude Code was not found on the Mac.",
  [CommandFailReason.LaunchFailed]:
    "Not woken: the Mac could not open the window.",
  [CommandFailReason.Interrupted]:
    "Not woken: the Mac's agent restarted before the window opened.",
  [CommandFailReason.ConversationNotFound]:
    "Not woken: the conversation was not found on the Mac.",
  [CommandFailReason.OpenElsewhere]: "Not woken: open elsewhere.",
  [CommandFailReason.CannotCheckOpen]:
    "Not woken: the Mac could not check whether it is open elsewhere. Try again.",
  [CommandFailReason.InvalidOrder]:
    "Not woken: the Mac refused the order as not valid.",
};

/** The wake's own wording for each phase of the order. */
export const WAKE_WORDS: OrderOutcomeWords = {
  pending: "Waking…",
  lostContact: "The office lost contact. The Mac may still open the window.",
  checkMac:
    "The Mac took the order but the window has not opened. Check the Mac.",
  failed: (reason) => WAKE_FAILURES[reason],
};

/** The dismiss's own wording for each phase of the order. */
export const DISMISS_WORDS: OrderOutcomeWords = {
  pending: "Dismissing…",
  lostContact:
    "The office lost contact. The Mac may still dismiss the employee.",
  checkMac: "The Mac took the order but has not finished it. Check the Mac.",
  failed: (reason) =>
    reason === CommandFailReason.Interrupted
      ? "Not dismissed: the Mac's agent restarted first. Try again."
      : "Not dismissed: the Mac could not do it.",
};

/**
 * The line shown for an order's phase; "not sent" reads the same for every kind.
 * @param phase - Where the order is.
 * @param words - The order kind's own wording.
 * @returns The line; what the Mac itself said of a failed order when it said something; a done order's note when it has one, else null (also when no order was given).
 */
export function orderOutcomeText(
  phase: OrderPhase,
  words: OrderOutcomeWords,
): string | null {
  switch (phase.phase) {
    case "pending":
      return words.pending;
    case "notSent":
      return "Not sent: the Mac did not pick it up in time. Nothing will run later.";
    case "lostContact":
      return words.lostContact;
    case "checkMac":
      return words.checkMac;
    case "failed":
      return phase.note ?? words.failed(phase.reason);
    case "done":
      return phase.note ?? null;
    default:
      return null;
  }
}
