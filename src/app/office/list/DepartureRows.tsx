import { CharacterMugShot } from "@/office/components/CharacterMugShot";
import type { DepartureRow } from "./WentHomeSection";

interface DepartureRowsProps {
  departures: DepartureRow[];
  /** Opens a departure's card. */
  onSelectDeparture: (key: string) => void;
  testId: string;
  /** Extra classes for the list, such as a height cap. */
  className?: string;
}

/**
 * The went-home rows shared by the list's Went home section, the board's popup and the phone's Went home lane.
 * @param props - The departures and the click handler.
 * @returns The list.
 */
export function DepartureRows({
  departures,
  onSelectDeparture,
  testId,
  className = "",
}: DepartureRowsProps) {
  return (
    <ul data-testid={testId} className={className}>
      {departures.map((row) => (
        <li key={row.key} className="border-t border-bg-thumb">
          <button
            type="button"
            onClick={() => onSelectDeparture(row.key)}
            className="flex min-h-48 w-full items-center gap-10 px-12 py-4 text-left hover:bg-btn-hover"
          >
            <span aria-hidden="true" className="shrink-0 opacity-60">
              <CharacterMugShot palette={row.palette} hueShift={row.hueShift} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-2">
              <span className="truncate text-base">{row.task}</span>
              <span className="truncate text-xs text-text-muted">
                {row.where}
              </span>
            </span>
            <span className="shrink-0 text-xs text-text-muted">
              left {row.time}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
