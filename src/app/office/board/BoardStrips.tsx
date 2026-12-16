import { type ReactNode, useEffect, useRef } from "react";
import { useEscape } from "../useEscape";

/** The three lists that sit as strips beside the lanes. */
export type StripId = "idle" | "asleep" | "wentHome";

/** One strip and the popup it opens. */
export interface StripSpec {
  id: StripId;
  label: string;
  /** How many the list holds; null before the first answer, when no count is true yet. */
  count: number | null;
  /** The line shown when the list holds nobody. */
  emptyText: string;
  /** Sits in the popup's header, such as Wake all. */
  header?: ReactNode;
  /** The popup's rows; only called while the popup is open. */
  rows: () => ReactNode;
}

interface BoardStripsProps {
  strips: StripSpec[];
  /** The strip whose popup is open, if any. */
  open: StripId | null;
  /** Opens a strip's popup, or closes it when it is the open one. */
  onPress: (id: StripId) => void;
  onClose: () => void;
}

/**
 * The strip column beside the board's lanes, and the one popup that floats over the lanes without moving them.
 * @param props - The strips, the open one and the handlers.
 * @returns The column and its popup.
 */
export function BoardStrips({
  strips,
  open,
  onPress,
  onClose,
}: BoardStripsProps) {
  const columnRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const openStrip = strips.find((strip) => strip.id === open);

  // Focus goes back to the strip that opened the popup, so keyboard use continues from there
  useEscape(() => {
    onClose();
    columnRef.current
      ?.querySelector<HTMLButtonElement>(`[data-strip="${open}"]`)
      ?.focus();
  }, open !== null);

  // A press anywhere else closes the popup; the press on a strip is handled by its own click.
  // The rename dialog a row opens sits over the popup, and presses in it keep the popup open.
  useEffect(() => {
    if (open === null) return;
    const closeOnOutsidePress = (event: Event) => {
      const target = event.target as Element;
      if (
        !popupRef.current?.contains(target) &&
        !columnRef.current?.contains(target) &&
        !target.closest("[data-rename-overlay]")
      )
        onClose();
    };
    // A key press on a control outside sends a click and no pointerdown; capture runs before the re-render that swaps this listener
    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("click", closeOnOutsidePress, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("click", closeOnOutsidePress, true);
    };
  }, [open, onClose]);

  return (
    <>
      <div
        ref={columnRef}
        data-testid="board-strips"
        className="flex w-56 shrink-0 flex-col gap-8"
      >
        {strips.map((strip) => (
          <button
            key={strip.id}
            type="button"
            data-testid={`board-strip-${strip.id}`}
            data-strip={strip.id}
            aria-haspopup="dialog"
            aria-expanded={open === strip.id}
            onClick={() => onPress(strip.id)}
            className={`flex min-h-48 flex-col items-center justify-center gap-2 border-2 border-border px-2 py-6 text-xs hover:bg-btn-hover ${open === strip.id ? "bg-btn-hover" : "bg-bg"}`}
          >
            <span className="font-bold">{strip.label}</span>
            {strip.count !== null && (
              <span data-testid="board-strip-count">{strip.count}</span>
            )}
          </button>
        ))}
      </div>
      {openStrip && (
        <div
          ref={popupRef}
          role="dialog"
          aria-label={openStrip.label}
          data-testid="board-popup"
          data-strip={openStrip.id}
          // Left of the board's 8px padding, the 56px strip column and a 16px gap
          className="absolute top-8 right-[80px] z-30 flex max-h-[calc(100%-16px)] w-[360px] flex-col border-2 border-border bg-bg"
        >
          <div className="flex min-h-40 shrink-0 items-center gap-8 border-b-2 border-border px-8 py-6">
            <h2 className="text-sm font-bold">{openStrip.label}</h2>
            {openStrip.count !== null && (
              <span className="text-xs">{openStrip.count}</span>
            )}
            {openStrip.header}
          </div>
          <div
            data-testid="board-popup-body"
            className="min-h-0 flex-1 overflow-y-auto"
          >
            {openStrip.count === 0 ? (
              <p className="px-8 py-8 text-xs text-text-muted">
                {openStrip.emptyText}
              </p>
            ) : (
              openStrip.rows()
            )}
          </div>
        </div>
      )}
    </>
  );
}
