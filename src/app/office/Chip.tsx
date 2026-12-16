export interface ChipProps {
  label: string;
  count: number;
  pressed: boolean;
  testId: string;
  /** The tag's key, for a tag chip. */
  tagKey?: string;
  /** Whether the chip is a full-size tap target, for a touch screen. */
  tall: boolean;
  onClick: () => void;
}

/**
 * One chip of the filter.
 * @param props - Its text, count and state.
 * @returns A toggle button.
 */
export function Chip({
  label,
  count,
  pressed,
  testId,
  tagKey,
  tall,
  onClick,
}: ChipProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      data-tag-key={tagKey}
      aria-pressed={pressed}
      onClick={onClick}
      className={`${tall ? "min-h-[44px]" : "h-40"} shrink-0 whitespace-nowrap border-2 px-10 text-sm ${pressed ? "border-accent-bright bg-active-bg" : "border-border bg-btn-bg hover:bg-btn-hover"}`}
    >
      {`${label} ${count}`}
    </button>
  );
}
