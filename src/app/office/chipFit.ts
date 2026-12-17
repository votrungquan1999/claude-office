/** What the chip bar shows while folded to two lines. */
export interface ChipFit {
  /** Indexes of the chips that show, in order. */
  shown: number[];
  /** How many chips hide behind the "+N more" chip. */
  hidden: number;
}

interface FitInput {
  /** Each chip's width, in order; the first (All) always shows. */
  widths: readonly number[];
  /** The space between chips, across and down. */
  gap: number;
  /** The width the chips wrap within. */
  lineWidth: number;
  /** The "+N more" chip's width. */
  moreWidth: number;
  /** A chip that must show, such as the picked one; null for none. */
  keep: number | null;
}

/**
 * Which chips fit in two lines, leaving room for a "+N more" chip at the end when some do not.
 * @param input - The chip widths, the gap, the line width and the chip to keep.
 * @returns Every chip when all fit in two lines; otherwise the chips that show and how many hide.
 */
export function fitTwoLines(input: FitInput): ChipFit {
  const { widths, gap, lineWidth, moreWidth, keep } = input;
  const all = widths.map((_, index) => index);
  const fits = (row: readonly number[]) => linesOf(row, gap, lineWidth) <= 2;
  if (fits(widths)) return { shown: all, hidden: 0 };
  // The longest run from the start that leaves room for the kept chip and the more chip; All always shows
  for (let count = widths.length - 1; count > 1; count--) {
    const shown = all.slice(0, count);
    if (keep !== null && keep >= count) shown.push(keep);
    if (fits([...shown.map((index) => widths[index]), moreWidth]))
      return { shown, hidden: widths.length - shown.length };
  }
  const shown = keep !== null && keep > 0 ? [0, keep] : [0];
  return { shown, hidden: widths.length - shown.length };
}

/**
 * How many lines chips take when they wrap as a flex row does.
 * @param widths - Each chip's width, in order.
 * @param gap - The space between chips on a line.
 * @param lineWidth - The width of a line.
 * @returns The number of lines; a chip wider than a line takes one of its own.
 */
function linesOf(
  widths: readonly number[],
  gap: number,
  lineWidth: number,
): number {
  let lines = 1;
  let x = 0;
  for (const width of widths) {
    if (x > 0 && x + gap + width > lineWidth) {
      lines++;
      x = width;
    } else x = x > 0 ? x + gap + width : width;
  }
  return lines;
}
