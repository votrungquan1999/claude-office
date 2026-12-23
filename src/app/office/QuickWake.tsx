"use client";

import { createContext, useContext } from "react";
import type { MacBlock } from "@/office/offline";
import { WAKE_ALL_MAX } from "@/shared/commands";
import type { OrderClickState } from "./DetailsPanel";
import type { OrderPhase } from "./useOrderStatus";

interface QuickWakeActions {
  /** Why the session's Mac cannot take orders, the wake the owner already gave it, and how that order is doing. */
  stateOf: (key: string) => {
    block?: MacBlock;
    wake?: OrderClickState;
    phase?: OrderPhase;
  };
  onWake: (key: string) => void;
  /** Wakes the conversations with one request. */
  onWakeAll: (keys: string[]) => Promise<void>;
}

interface QuickWakeButtonProps {
  /** The session key. */
  sessionKey: string;
  /** Only a sleeper gets the button. */
  asleep: boolean;
  /** Touch-sized on a phone. */
  phone?: boolean;
}

interface WakeAllButtonProps {
  /** The keys of the viewed company's sleepers. */
  sessionKeys: string[];
  phone?: boolean;
}

const QuickWakeContext = createContext<QuickWakeActions | null>(null);

/**
 * Whether the owner's wake of a sleeper may still wake it, so Wake all must not send another.
 * @param state - The sleeper's wake and how its order is doing.
 * @returns False with no wake, a refused one, or an order that ended without waking it.
 */
function wakeUnderWay(state: ReturnType<QuickWakeActions["stateOf"]>): boolean {
  if (state.wake?.sending) return true;
  if (!state.wake?.orderId) return false;
  const phase = state.phase?.phase ?? "pending";
  return phase !== "failed" && phase !== "notSent";
}

/**
 * The sleepers Wake all may wake: their Mac takes orders and no wake of theirs is on its way. Whether a desk still sleeps is the caller's to check.
 * @param keys - The sleepers' keys.
 * @param stateOf - How each one's Mac and wake stand.
 * @returns The keys that may be woken, in order, with no limit.
 */
export function wakeableKeys(
  keys: string[],
  stateOf: QuickWakeActions["stateOf"],
): string[] {
  return keys.filter((key) => {
    const state = stateOf(key);
    return state.block === undefined && !wakeUnderWay(state);
  });
}

/** Lets every row and tile below it wake a sleeper with one click. */
export const QuickWakeProvider = QuickWakeContext.Provider;

/**
 * One-click Wake for a sleeper, with the card's rules: off for an offline or outdated Mac and while its order is on its way; the outcome shows on the card.
 * @param props - The session, whether it sleeps, and its size.
 * @returns The button, or nothing for a desk that is not asleep or outside the office page.
 */
export function QuickWakeButton({
  sessionKey,
  asleep,
  phone,
}: QuickWakeButtonProps) {
  const actions = useContext(QuickWakeContext);
  const state = actions?.stateOf(sessionKey);
  if (!actions || !state || !asleep) return null;
  const sending =
    state.wake?.sending === true || state.phase?.phase === "pending";
  return (
    <button
      type="button"
      aria-label="Wake"
      disabled={state.block !== undefined || sending}
      onClick={() => actions.onWake(sessionKey)}
      className={`shrink-0 border-2 border-bg-dark bg-accent px-8 text-xs font-bold hover:bg-accent-bright disabled:opacity-50 ${phone ? "h-44 min-w-44" : "h-30"}`}
    >
      Wake
    </button>
  );
}

/**
 * "Wake all (N)" for the viewed company's sleepers whose Mac can take orders; one click sends one request.
 * @param props - The sleepers' keys and the size.
 * @returns The button, or nothing when no sleeper can be woken.
 */
export function WakeAllButton({ sessionKeys, phone }: WakeAllButtonProps) {
  const actions = useContext(QuickWakeContext);
  if (!actions) return null;
  // One request carries at most the route's limit; a later click wakes the rest
  const wakeable = wakeableKeys(sessionKeys, actions.stateOf).slice(
    0,
    WAKE_ALL_MAX,
  );
  if (wakeable.length === 0) return null;
  return (
    <button
      type="button"
      onClick={() => void actions.onWakeAll(wakeable)}
      className={`ml-auto shrink-0 border-2 border-bg-dark bg-accent px-8 text-xs font-bold hover:bg-accent-bright ${phone ? "h-44 min-w-44" : "h-30"}`}
    >
      Wake all ({wakeable.length})
    </button>
  );
}
