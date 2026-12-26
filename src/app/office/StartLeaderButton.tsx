/**
 * Opens the box that starts the viewed company's leader; it stands next to Hire while the company has none.
 * @param props - The click handler.
 * @returns The button.
 */
export function StartLeaderButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      data-testid="start-leader-button"
      onClick={onClick}
      className="flex min-h-[44px] shrink-0 items-center border-2 border-border bg-btn-bg px-12 text-sm font-bold whitespace-nowrap hover:bg-btn-hover"
    >
      Start leader
    </button>
  );
}
