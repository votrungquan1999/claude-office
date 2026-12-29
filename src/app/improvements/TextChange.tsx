import { type DiffPart, wordDiff } from "./word-diff";

interface TextChangeProps {
  /** Absent when it is not known. */
  oldText?: string;
  /** Absent when the words do not change, empty when they are taken out. */
  newText?: string;
}

const TEXT = "max-w-[70ch] whitespace-pre-wrap wrap-anywhere";

/** Two stars directly around words; the stars of a file pattern stand beside a slash. */
const BOLD =
  /(?<![\w/*])\*\*(?=[\p{L}\p{N}"'`(])([^*]*[^\s*/])\*\*(?![\w/*])/gu;

/** Leaves out the list mark in front and the marks of bold text, which only a file needs. */
function plainWords(text: string): string {
  return text
    .replace(/^\s*(?:[-*]|\d+\.)\s+/, "")
    .replace(BOLD, "$1")
    .trim();
}

/** One piece of a compared text; the space behind it stays outside the mark. */
function Part({ kind, text }: DiffPart) {
  if (kind === "same") return text;
  const words = text.trimEnd();
  const Mark = kind === "added" ? "ins" : "del";
  return (
    <>
      <Mark
        className={
          kind === "added"
            ? "bg-added-bg px-2 text-added underline underline-offset-4"
            : "bg-removed-bg px-2 text-removed line-through"
        }
      >
        {words}
      </Mark>
      {text.slice(words.length) || " "}
    </>
  );
}

/**
 * What happens to a text: the changed words marked inside it, or the new words above the old ones when most of them change.
 * @param props - Both texts.
 * @returns One or two paragraphs.
 */
export function TextChange({ oldText, newText }: TextChangeProps) {
  let before = oldText === undefined ? undefined : plainWords(oldText);
  let after = newText === undefined ? undefined : plainWords(newText);
  if (before === after) {
    // Only the marks change, so they have to be seen.
    before = oldText;
    after = newText;
  }
  if (before === undefined) return <p className={TEXT}>{after}</p>;
  if (after === undefined) {
    return <p className={`${TEXT} text-text-soft`}>{before}</p>;
  }
  const parts = after
    ? wordDiff(before, after)
    : [{ kind: "removed" as const, text: before }];
  if (parts) {
    return (
      <p className={TEXT}>
        {parts.map((part, place) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of two fixed texts never move.
          <Part key={place} {...part} />
        ))}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <p className={TEXT}>
        <span className="font-bold text-status-success">New: </span>
        {after}
      </p>
      <p className={`${TEXT} text-text-soft`}>
        <span className="font-bold">Old: </span>
        {before}
      </p>
    </div>
  );
}
