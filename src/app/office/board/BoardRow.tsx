import { type SessionDto, sessionKey } from "@/shared/session";
import { ListRow, type ListRowProps } from "../list/ListRow";

interface BoardRowProps
  extends Pick<
    ListRowProps,
    | "tagLabels"
    | "serverOffsetMs"
    | "onSelect"
    | "onMoveToIdle"
    | "onRequestRename"
    | "phone"
    | "touchGrip"
  > {
  session: SessionDto;
  /** Whether the owner can drag this row to a new place. */
  draggable?: boolean;
  selectedKey: string | null;
  /** Keys the device had not seen when it first showed the list; null before that. */
  seenKeys: ReadonlySet<string> | null;
  offlineMachineIds: ReadonlySet<string>;
}

/**
 * A list row as the board's lanes and popups draw it: the status wraps, and the row reads its flags from the board's sets.
 * @param props - The desk, the board's sets and the handlers.
 * @returns The row.
 */
export function BoardRow({
  session,
  draggable = false,
  selectedKey,
  seenKeys,
  offlineMachineIds,
  ...rest
}: BoardRowProps) {
  const key = sessionKey(session);
  return (
    <ListRow
      {...rest}
      session={session}
      draggable={draggable}
      wrapStatus
      isNew={seenKeys !== null && !seenKeys.has(key)}
      selected={selectedKey === key}
      revealToken={null}
      offline={offlineMachineIds.has(session.machineId)}
    />
  );
}
