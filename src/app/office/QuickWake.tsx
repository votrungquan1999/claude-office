"use client";

import { createContext, useContext } from "react";
import type { MacBlock } from "@/office/offline";
import type { OrderClickState } from "./DetailsPanel";
import { useOrderStatus } from "./useOrderStatus";

interface QuickWakeActions {
  /** Why the session's Mac cannot take orders, and the wake the owner already gave it. */
  stateOf: (key: string) => {
    block?: MacBlock;
    wake?: OrderClickState;
  };
  onWake: (key: string) => void;
}

interface QuickWakeButtonProps {
  /** The session key. */
  sessionKey: string;
  /** Only a sleeper gets the button. */
  asleep: boolean;
  /** Touch-sized on a phone. */
  phone?: boolean;
}

const QuickWakeContext = createContext<QuickWakeActions | null>(null);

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
  const phase = useOrderStatus(state?.wake?.orderId ?? null);
  if (!actions || !state || !asleep) return null;
  const sending = state.wake?.sending === true || phase.phase === "pending";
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
