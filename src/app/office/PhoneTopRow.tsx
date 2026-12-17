import {
  ConnectionStatus,
  type ConnectionStatusProps,
} from "./ConnectionStatus";
import { TagChipBar, type TagChipBarProps } from "./TagChipBar";

interface PhoneTopRowProps {
  /** The repo chips. */
  tags: Omit<TagChipBarProps, "tall" | "scroll">;
  /** How fresh the answer is. */
  status: Omit<ConnectionStatusProps, "inFlow">;
}

/**
 * The phone's row above the board: the repo chips and the status.
 * @param props - What the chips and the status show.
 * @returns A row of its own, so neither covers a lane header.
 */
export function PhoneTopRow({ tags, status }: PhoneTopRowProps) {
  return (
    <div className="flex shrink-0 items-start justify-between gap-8 px-10 pt-4">
      <TagChipBar {...tags} tall scroll />
      <div className="ml-auto shrink-0">
        <ConnectionStatus {...status} inFlow />
      </div>
    </div>
  );
}
