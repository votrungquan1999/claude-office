export interface ConnectionStatusProps {
  /** When the last answer arrived; null before the first. */
  lastUpdatedAt: number | null;
  connectionLost: boolean;
  now: number;
  /** Sits in the layout's flow instead of floating over the corner, so it never covers what is below. */
  inFlow?: boolean;
  /** Sits left of a 420 px right drawer, so the drawer never covers it. */
  besideDrawer?: boolean;
}

/**
 * Says how fresh the office is, and warns when it has stopped updating.
 * @param props - The last update time, whether polling is failing, and the current time.
 * @returns The status line and, when the connection is lost, a warning banner.
 */
export function ConnectionStatus({
  lastUpdatedAt,
  connectionLost,
  now,
  inFlow = false,
  besideDrawer = false,
}: ConnectionStatusProps) {
  const minutes =
    lastUpdatedAt === null
      ? null
      : Math.max(0, Math.floor((now - lastUpdatedAt) / 60_000));
  return (
    <div
      className={`flex flex-col items-end gap-1 text-xs ${inFlow ? "shrink-0" : `absolute top-2 z-20 ${besideDrawer ? "right-[428px] max-w-[calc(100%-580px)]" : "right-2"}`}`}
    >
      {connectionLost && (
        <p role="alert" className="border-2 border-border bg-bg p-1 font-bold">
          Connection lost. Showing the last known office.
        </p>
      )}
      {minutes !== null && (
        <p data-testid="last-updated" className="whitespace-nowrap">
          {minutes === 0 ? "Updated just now" : `Updated ${minutes} min ago`}
        </p>
      )}
    </div>
  );
}
