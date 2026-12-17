import type { ReactNode } from "react";

interface BoardLaneProps {
  testId: string;
  title: string;
  /** How many desks the lane holds; null before the first answer, when no count is true yet. */
  count: number | null;
  /** The line shown when the lane holds nobody; none when its sections say it themselves. */
  emptyText?: string;
  /** Lane events, so a caller can hold the lane's order while the pointer or focus is inside. */
  laneProps?: React.HTMLAttributes<HTMLElement>;
  children: ReactNode;
}

/**
 * One wide lane of the status board: a header with its count, and its rows scrolling inside.
 * @param props - The title, count and rows.
 * @returns The lane.
 */
export function BoardLane({
  testId,
  title,
  count,
  emptyText,
  laneProps,
  children,
}: BoardLaneProps) {
  return (
    <section
      data-testid={testId}
      aria-label={title}
      className="flex min-h-0 min-w-0 flex-1 flex-col border-2 border-border bg-bg"
      {...laneProps}
    >
      <div className="flex shrink-0 items-center gap-8 border-b-2 border-border px-8 py-6">
        <h2 className="text-sm font-bold">{title}</h2>
        {count !== null && (
          <span data-testid="board-lane-count" className="text-xs">
            {count}
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {count === 0 && emptyText && (
          <p className="px-8 py-8 text-xs text-text-muted">{emptyText}</p>
        )}
        {children}
      </div>
    </section>
  );
}
