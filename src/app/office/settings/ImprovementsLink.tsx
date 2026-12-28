/**
 * The way from the settings to the improvements page.
 * @returns A line with a link.
 */
export function ImprovementsLink() {
  return (
    <div className="flex items-center gap-12">
      <div className="flex-1">
        <h3 className="font-bold">Improvements</h3>
        <p className="text-xs text-text-muted">
          What Claude learned from your corrections, and what needs your yes.
        </p>
      </div>
      <a
        href="/improvements"
        aria-label="Open improvements"
        className="flex min-h-[44px] shrink-0 items-center border-2 border-border bg-btn-bg px-12 hover:bg-btn-hover"
      >
        Open
      </a>
    </div>
  );
}
