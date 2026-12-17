import { useState } from "react";
import {
  TagFilterKind,
  type TagFilterSelection,
  type TagFilterView,
} from "@/shared/tag-filter";
import { Chip } from "./Chip";
import { useChipFit } from "./useChipFit";

export interface TagChipBarProps {
  view: TagFilterView;
  /** Full-size tap targets, for a touch screen. */
  tall?: boolean;
  /** One row that scrolls sideways under a finger, for the phone's narrow screen; otherwise chips fold to two lines behind a "+N more" chip. */
  scroll?: boolean;
  onSelect: (selection: TagFilterSelection) => void;
}

/** One chip of the bar, before it is drawn. */
interface ChipItem {
  key: string;
  label: string;
  count: number;
  pressed: boolean;
  testId: string;
  tagKey?: string;
  selection: TagFilterSelection;
}

/**
 * The repo-tag filter as chips with their counts: All, one per tag, then No tag.
 * @param props - The view to show and the pick handler.
 * @returns The bar, or nothing when the company has no tags.
 */
export function TagChipBar({
  view,
  tall = false,
  scroll = false,
  onSelect,
}: TagChipBarProps) {
  const [expanded, setExpanded] = useState(false);
  const { selection } = view;
  const items: ChipItem[] = [
    {
      key: "all",
      label: "All",
      count: view.total,
      pressed: selection.kind === TagFilterKind.All,
      testId: "tag-chip-all",
      selection: { kind: TagFilterKind.All },
    },
    ...view.chips.map((chip) => ({
      key: `tag:${chip.key}`,
      label: chip.label,
      count: chip.count,
      pressed:
        selection.kind === TagFilterKind.Tag && selection.key === chip.key,
      testId: "tag-chip",
      tagKey: chip.key,
      selection: { kind: TagFilterKind.Tag, key: chip.key } as const,
    })),
    ...(view.noTagCount > 0
      ? [
          {
            key: "none",
            label: "No tag",
            count: view.noTagCount,
            pressed: selection.kind === TagFilterKind.NoTag,
            testId: "tag-chip-none",
            selection: { kind: TagFilterKind.NoTag } as const,
          },
        ]
      : []),
  ];
  const picked = items.findIndex((item) => item.pressed);
  const { rootRef, measureRef, fit } = useChipFit(
    view.show && !scroll,
    `${tall}|${items.map((item) => `${item.label} ${item.count}`).join("|")}`,
    picked < 0 ? null : picked,
  );
  if (!view.show) return null;
  const chip = (item: ChipItem) => (
    <Chip
      key={item.key}
      label={item.label}
      count={item.count}
      pressed={item.pressed}
      testId={item.testId}
      tall={tall}
      tagKey={item.tagKey}
      onClick={() => onSelect(item.selection)}
    />
  );
  if (scroll) {
    return (
      <fieldset
        aria-label="Filter by repo"
        data-testid="tag-chip-bar"
        className="flex min-w-0 max-w-full gap-6 overflow-x-auto"
      >
        {items.map(chip)}
      </fieldset>
    );
  }
  const folding = fit !== null && fit.hidden > 0;
  const shown =
    folding && !expanded ? fit.shown.map((index) => items[index]) : items;
  const chipLook = `${tall ? "min-h-[44px]" : "h-40"} shrink-0 whitespace-nowrap border-2 px-10 text-sm`;
  return (
    <div ref={rootRef} className="relative min-w-0 flex-1">
      <fieldset
        aria-label="Filter by repo"
        data-testid="tag-chip-bar"
        // Only the chips take presses, so a bar floating over the office lets clicks beside it through
        className="pointer-events-auto flex w-fit max-w-full flex-wrap gap-6"
      >
        {shown.map(chip)}
        {folding && (
          <button
            key="more"
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
            className={`${chipLook} border-dashed border-border bg-bg text-text-muted hover:bg-btn-hover hover:text-text`}
          >
            {expanded ? "Show less" : `+${fit.hidden} more`}
          </button>
        )}
      </fieldset>
      {/* An unseen copy of every chip, measured to decide which fit in two lines */}
      <div
        ref={measureRef}
        aria-hidden="true"
        className="invisible absolute top-0 left-0 flex h-0 gap-6 overflow-hidden"
      >
        {items.map((item) => (
          <span key={item.key} className={chipLook}>
            {`${item.label} ${item.count}`}
          </span>
        ))}
        <span className={chipLook}>+99 more</span>
      </div>
    </div>
  );
}
