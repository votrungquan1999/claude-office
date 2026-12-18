import { useLayoutEffect, useRef, useState } from "react";
import { type ChipFit, fitTwoLines } from "./chipFit";

/** A fit and the chips it was measured for. */
interface MeasuredFit {
  fit: ChipFit;
  signature: string;
  keep: number | null;
}

/**
 * Folds the chip bar to two lines: measures every chip in a hidden copy and the bar's width, then picks the chips that fit.
 * @param enabled - Whether the bar folds; a bar that scrolls sideways never does.
 * @param signature - Changes whenever a chip's text changes, so the chips are measured again.
 * @param keep - The index of a chip that must show, such as the picked one; null for none.
 * @returns The refs for the bar's box and the hidden copy, and the fit; null until measured or when the bar does not fold.
 */
export function useChipFit(
  enabled: boolean,
  signature: string,
  keep: number | null,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [measured, setMeasured] = useState<MeasuredFit | null>(null);

  // The bar's width follows the window and the panels beside it
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;
    const observer = new ResizeObserver(() => setWidth(root.clientWidth));
    observer.observe(root);
    setWidth(root.clientWidth);
    return () => observer.disconnect();
  }, [enabled]);

  useLayoutEffect(() => {
    const measure = measureRef.current;
    if (!enabled || !measure || width === 0) return;
    const widths = [...measure.children].map(
      (el) => el.getBoundingClientRect().width,
    );
    // The copy ends with the widest "+N more" chip
    const moreWidth = widths.pop() ?? 0;
    setMeasured({
      signature,
      keep,
      fit: fitTwoLines({
        widths,
        gap: Number.parseFloat(getComputedStyle(measure).columnGap) || 0,
        // A pixel to spare, so rounding never pushes a chip onto a third line
        lineWidth: width - 1,
        moreWidth,
        keep,
      }),
    });
  }, [enabled, signature, width, keep]);

  // A fit measured for other chips (another company, a tag gone) points at chips that may not exist, so it waits for the next measure
  const fit =
    measured?.signature === signature && measured.keep === keep
      ? measured.fit
      : null;
  return { rootRef, measureRef, fit };
}
