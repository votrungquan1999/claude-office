/** A piece of a changed text: in both texts, only in the new one, or only in the old one. */
export interface DiffPart {
  kind: "same" | "added" | "removed";
  text: string;
}

/** Marked words stay readable while this much of the shorter text is unchanged… */
const MIN_SHARED = 0.6;
/** …and the text is not cut into more marked pieces than this. */
const MAX_MARKED = 8;

/**
 * Compares two texts word by word.
 * @param oldText - The words as they are.
 * @param newText - The words that take their place.
 * @returns The pieces in reading order, or undefined when too much differs to read them as one text.
 */
export function wordDiff(
  oldText: string,
  newText: string,
): DiffPart[] | undefined {
  const before = oldText.match(/\S+\s*/g) ?? [];
  const after = newText.match(/\S+\s*/g) ?? [];
  const equal = (i: number, j: number) =>
    before[i].trimEnd() === after[j].trimEnd();

  // shared[i][j]: how many words the rests from i and from j have in common, in order.
  const shared = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      shared[i][j] = equal(i, j)
        ? shared[i + 1][j + 1] + 1
        : Math.max(shared[i + 1][j], shared[i][j + 1]);
    }
  }
  if (shared[0][0] < MIN_SHARED * Math.min(before.length, after.length)) {
    return undefined;
  }

  const parts: DiffPart[] = [];
  let same = "";
  let removed = "";
  let added = "";
  const endSame = () => {
    if (same) parts.push({ kind: "same", text: same });
    same = "";
  };
  const endChange = () => {
    if (removed) parts.push({ kind: "removed", text: removed });
    if (added) parts.push({ kind: "added", text: added });
    removed = "";
    added = "";
  };
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && equal(i, j)) {
      endChange();
      // The last word of the new text has no space behind it, also when removed words follow.
      same += /\s$/.test(after[j]) ? after[j] : before[i];
      i++;
      j++;
      continue;
    }
    endSame();
    const takeOld =
      j === after.length ||
      (i < before.length && shared[i + 1][j] >= shared[i][j + 1]);
    if (takeOld) removed += before[i++];
    else added += after[j++];
  }
  endSame();
  endChange();
  const marked = parts.filter((part) => part.kind !== "same").length;
  return marked <= MAX_MARKED ? parts : undefined;
}
