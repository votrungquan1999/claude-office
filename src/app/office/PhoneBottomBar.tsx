import { StartLeaderButton } from "./StartLeaderButton";

export interface PhoneBottomBarProps {
  /** Focuses the board's search field. */
  onSearch: () => void;
  onHire: () => void;
  /** Asks to start the company's leader; absent where there is nothing to start. */
  onStartLeader?: () => void;
}

/**
 * The phone's bottom bar: Search on the left, Start leader where there is none and Hire on the right.
 * @param props - The Search, Start leader and Hire handlers.
 * @returns A bar that takes its own row below the board.
 */
export function PhoneBottomBar({
  onSearch,
  onHire,
  onStartLeader,
}: PhoneBottomBarProps) {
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
      <div className="flex gap-8">
        {onStartLeader && <StartLeaderButton onClick={onStartLeader} />}
        <button
          type="button"
          data-testid="hire-button"
          onClick={onHire}
          className="flex min-h-[44px] min-w-[44px] items-center gap-6 border-2 border-border bg-btn-bg px-12 text-sm font-bold hover:bg-btn-hover"
        >
          + Hire
        </button>
      </div>
    </div>
  );
}
