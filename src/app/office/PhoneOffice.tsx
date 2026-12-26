import { type ComponentProps, useRef } from "react";
import { PhoneBoard } from "./board/PhoneBoard";
import { PhoneBottomBar } from "./PhoneBottomBar";
import { PhoneTopRow } from "./PhoneTopRow";

interface PhoneOfficeProps {
  /** The repo chips and the status line above the board. */
  topRow: ComponentProps<typeof PhoneTopRow>;
  /** Whether the first answer is in; the lanes need no assets, so they show with it. */
  answered: boolean;
  board: Omit<ComponentProps<typeof PhoneBoard>, "searchRef">;
  bar: {
    /** False while a sheet or drawer is open over the bar. */
    shown: boolean;
    onHire: () => void;
    onStartLeader?: () => void;
  };
}

/**
 * The phone's screen below the company strip: the repo chips and status, the status board, and the bottom bar.
 * @param props - What each part shows and does.
 * @returns A column that fills the space under the strip.
 */
export function PhoneOffice({
  topRow,
  answered,
  board,
  bar,
}: PhoneOfficeProps) {
  // The bar's Search button focuses the board's field from inside the tap, so iOS opens the keyboard
  const searchRef = useRef<HTMLInputElement>(null);
  return (
    <div className="flex h-full flex-col">
      <PhoneTopRow {...topRow} />
      <div className="min-h-0 flex-1">
        {answered && <PhoneBoard {...board} searchRef={searchRef} />}
      </div>
      {bar.shown && (
        <PhoneBottomBar
          onSearch={() => searchRef.current?.focus()}
          onHire={bar.onHire}
          onStartLeader={bar.onStartLeader}
        />
      )}
    </div>
  );
}
