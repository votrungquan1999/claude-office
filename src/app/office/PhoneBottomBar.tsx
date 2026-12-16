export interface PhoneBottomBarProps {
  /** Focuses the board's search field. */
  onSearch: () => void;
  onHire: () => void;
}

/**
 * The phone's bottom bar: Search on the left, Hire on the right.
 * @param props - The Search and Hire handlers.
 * @returns A bar that takes its own row below the board.
 */
export function PhoneBottomBar({ onSearch, onHire }: PhoneBottomBarProps) {
  return (
    <div
      data-testid="phone-bottom-bar"
      className="flex shrink-0 items-center justify-between gap-8 border-t-2 border-border bg-bg px-8 pt-8"
      // The home indicator must not sit on the buttons.
      style={{ paddingBottom: "max(8px, env(safe-area-inset-bottom))" }}
    >
      <button
        type="button"
        onClick={onSearch}
        className="flex min-h-[44px] min-w-[44px] items-center gap-6 border-2 border-border bg-btn-bg px-12 text-sm font-bold hover:bg-btn-hover"
      >
        Search
      </button>
      <button
        type="button"
        data-testid="hire-button"
        onClick={onHire}
        className="flex min-h-[44px] min-w-[44px] items-center gap-6 border-2 border-border bg-btn-bg px-12 text-sm font-bold hover:bg-btn-hover"
      >
        + Hire
      </button>
    </div>
  );
}
