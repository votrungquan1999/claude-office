import {
  TagFilterKind,
  type TagFilterSelection,
  type TagFilterView,
} from "@/shared/tag-filter";
import { Chip } from "./Chip";

export interface TagChipBarProps {
  view: TagFilterView;
  /** Full-size tap targets, for a touch screen. */
  tall?: boolean;
  onSelect: (selection: TagFilterSelection) => void;
}

/**
 * The repo-tag filter as a row of chips with their counts: All, one per tag, then No tag.
 * @param props - The view to show and the pick handler.
 * @returns The row, or nothing when the company has no tags.
 */
export function TagChipBar({ view, tall = false, onSelect }: TagChipBarProps) {
  if (!view.show) return null;
  const { selection } = view;
  return (
    <fieldset
      aria-label="Filter by repo"
      data-testid="tag-chip-bar"
      // Scrolls sideways so many tags never wrap and push the page down
      className="flex min-w-0 max-w-full gap-6 overflow-x-auto"
    >
      <Chip
        label="All"
        count={view.total}
        pressed={selection.kind === TagFilterKind.All}
        testId="tag-chip-all"
        tall={tall}
        onClick={() => onSelect({ kind: TagFilterKind.All })}
      />
      {view.chips.map((chip) => (
        <Chip
          key={chip.key}
          label={chip.label}
          count={chip.count}
          pressed={
            selection.kind === TagFilterKind.Tag && selection.key === chip.key
          }
          testId="tag-chip"
          tall={tall}
          tagKey={chip.key}
          onClick={() => onSelect({ kind: TagFilterKind.Tag, key: chip.key })}
        />
      ))}
      {view.noTagCount > 0 && (
        <Chip
          label="No tag"
          count={view.noTagCount}
          pressed={selection.kind === TagFilterKind.NoTag}
          testId="tag-chip-none"
          tall={tall}
          onClick={() => onSelect({ kind: TagFilterKind.NoTag })}
        />
      )}
    </fieldset>
  );
}
