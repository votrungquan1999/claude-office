import type { HTMLAttributes, ReactNode } from "react";

interface PhoneLaneProps {
  /** The lane's name in test ids: `phone-lane-<id>`. */
  id: string;
  title: string;
  count: number;
  /** The line shown when the lane holds nobody; none when its sections say it themselves. */
  emptyText?: string;
  /** Room under the last row, so it scrolls above a software keyboard. */
  bottomInset: number;
  /** A button beside the count, such as Wake all. */
  action?: ReactNode;
  /** Drawn over the lane's lower edge, outside its scrolling part. */
  overlay?: ReactNode;
  /** Lane events, so a caller can hold the lane's order while a finger is on it. */
  laneProps?: HTMLAttributes<HTMLElement>;
  children: ReactNode;
}

/**
 * One swipe lane of the phone board: a header with its count, and its rows scrolling inside one screen width.
 * @param props - The title, count, rows and the header button.
 * @returns The lane.
 */
export function PhoneLane({
  id,
  title,
  count,
  emptyText,
  bottomInset,
  action,
  overlay,
  laneProps,
  children,
}: PhoneLaneProps) {
  return (
    <section
      data-testid={`phone-lane-${id}`}
      aria-label={title}
      className="relative flex h-full w-full shrink-0 snap-start flex-col"
      {...laneProps}
    >
      <div className="flex shrink-0 items-center gap-8 px-12 py-6">
        <h2 className="text-sm font-bold">{title}</h2>
        <span data-testid="phone-lane-count" className="bg-border px-6 text-xs">
          {count}
        </span>
        {action}
      </div>
      <div
        data-testid="phone-lane-scroll"
        className="min-h-0 flex-1 overflow-y-auto"
        style={{ paddingBottom: bottomInset }}
      >
        {count === 0 && emptyText && (
          <p className="px-12 pb-10 text-text-muted">{emptyText}</p>
        )}
        {children}
      </div>
      {overlay}
    </section>
  );
}
