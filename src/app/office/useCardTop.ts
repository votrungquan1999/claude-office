import { type RefObject, useLayoutEffect, useState } from "react";

/** Where the desktop card starts when nothing above it is taller: below a one-line chip row. */
export const DEFAULT_CARD_TOP = 60;
/** Room between the chips' bottom edge and the card. */
const CARD_GAP = 8;

/**
 * Keeps the desktop details card below the chips: measures the chip row's bottom edge inside the office area and follows its height as chips fold, unfold, change company or rewrap on a resize.
 * @param containerRef - The office area the card is placed in.
 * @returns A ref callback for the chip row (the board's top row or the floating chip bar) and the card's top in px from the area's top.
 */
export function useCardTop(containerRef: RefObject<HTMLDivElement | null>) {
  const [chipRow, setChipRow] = useState<HTMLDivElement | null>(null);
  const [top, setTop] = useState(DEFAULT_CARD_TOP);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!chipRow || !container) {
      setTop(DEFAULT_CARD_TOP);
      return;
    }
    const measure = () => {
      const bottom =
        chipRow.getBoundingClientRect().bottom -
        container.getBoundingClientRect().top;
      // Never above today's spot, so a card does not jump up when the chips are one line or absent
      setTop(Math.max(DEFAULT_CARD_TOP, Math.ceil(bottom) + CARD_GAP));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(chipRow);
    return () => observer.disconnect();
  }, [chipRow, containerRef]);

  return { chipRowRef: setChipRow, cardTop: top };
}
