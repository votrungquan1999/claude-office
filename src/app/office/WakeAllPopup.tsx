import { useEffect, useRef, useState } from "react";
import { useEscape } from "./useEscape";
import type { WakeAllTarget } from "./useWakeAllPopup";

/** Presses on the pop-up this soon after it opens are ignored, so the second half of a double-click or a quick second Enter cannot wake. */
const IGNORE_PRESSES_MS = 500;

interface WakeAllPopupProps {
  target: WakeAllTarget;
  /** Which of the counted desks can still be woken now. */
  stillWakeable: (keys: string[]) => string[];
  /** Sends the wake; ends when the answer is in. */
  onWakeAll: (keys: string[]) => Promise<void>;
  /** Closes this pop-up. */
  onClose: () => void;
}

/**
 * The pop-up that asks before Wake all opens Terminal windows. It never wakes more desks than it counted when it opened.
 * @param props - The counted desks, how to check them again, how to wake and close.
 * @returns The pop-up.
 */
export function WakeAllPopup({
  target,
  stillWakeable,
  onWakeAll,
  onClose,
}: WakeAllPopupProps) {
  useEscape(onClose);
  const openedAt = useRef(Date.now());
  const [ready, setReady] = useState(false);
  // Only the look follows this timer; each press checks the clock itself
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), IGNORE_PRESSES_MS);
    return () => clearTimeout(timer);
  }, []);
  // The desks sent at the press; the number freezes then
  const [sent, setSent] = useState<string[] | null>(null);
  const now = sent ?? stillWakeable(target.keys);
  // Everything counted woke elsewhere before the press: nothing is left to ask about
  useEffect(() => {
    if (sent === null && now.length === 0) onClose();
  }, [sent, now.length, onClose]);

  /** Whether a press arrives in the first half second. */
  const tooSoon = () => Date.now() - openedAt.current < IGNORE_PRESSES_MS;
  const close = () => {
    if (!tooSoon()) onClose();
  };
  const wake = () => {
    if (tooSoon() || sent !== null) return;
    const keys = stillWakeable(target.keys);
    setSent(keys);
    void onWakeAll(keys).then(onClose);
  };
  const count = now.length;
  const desks = `${count} desk${count === 1 ? "" : "s"}`;
  const windows = `${count} Terminal window${count === 1 ? "" : "s"}`;
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-12 pt-[calc(12px+var(--safe-top))]">
      <button
        type="button"
        aria-label="Close wake pop-up"
        tabIndex={-1}
        onClick={close}
        className="absolute inset-0 cursor-default bg-black/50"
      />
      <div
        role="dialog"
        data-press-guard="wake-all"
        aria-modal="true"
        aria-label="Wake sleeping desks"
        className="relative flex max-h-full w-[420px] max-w-full flex-col gap-8 overflow-y-auto border-2 border-border bg-bg p-12 text-sm shadow-[6px_6px_0_var(--color-bg-dark)]"
      >
        <h3 className="text-xs font-bold uppercase">Wake {desks}?</h3>
        <p>
          This opens {windows} on {target.machine} for {target.company}
          {target.narrowedBy ? `, ${target.narrowedBy}` : ""}. It cannot be
          undone.
        </p>
        <div className="flex justify-end gap-8">
          <button
            type="button"
            aria-disabled={!ready}
            onClick={close}
            className={`px-8 ${ready ? "" : "opacity-50"}`}
          >
            Cancel
          </button>
          <button
            type="button"
            // Wake, not Cancel, takes the focus, so Enter answers the question
            // biome-ignore lint/a11y/noAutofocus: a dialog moves focus into itself
            autoFocus
            aria-disabled={!ready || sent !== null}
            onClick={wake}
            className={`px-8 ${ready && sent === null ? "" : "opacity-50"}`}
          >
            Wake
          </button>
        </div>
      </div>
    </div>
  );
}
