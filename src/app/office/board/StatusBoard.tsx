import { useState } from "react";
import type { BoardGroups } from "@/shared/board";
import { employeeName } from "@/shared/employee-name";
import { type SessionDto, sessionKey } from "@/shared/session";
import { ListRow } from "../list/ListRow";
import { RenameEmployeeDialog } from "../RenameEmployeeDialog";
import { BoardLane } from "./BoardLane";
import { useHeldOrder } from "./useHeldOrder";
import { useLaneHold } from "./useLaneHold";

interface StatusBoardProps {
  /** Whether the first answer is in. */
  answered: boolean;
  /** The top row's content: tag pill, search, hire and the update status. */
  topRow: React.ReactNode;
  groups: BoardGroups;
  selectedKey: string | null;
  /** Keys the device had not seen when it first showed the list; null before that. */
  seenKeys: ReadonlySet<string> | null;
  offlineMachineIds: ReadonlySet<string>;
  tagLabels: ReadonlyMap<string, string>;
  serverOffsetMs: number;
  onSelect: (key: string) => void;
  /** Opens another company's desk in its own company. */
  onSelectOther: (key: string, homeKey: string) => void;
  onMoveToIdle: (key: string) => void;
  onRename: (key: string, name: string) => Promise<boolean>;
}

/**
 * The desktop's status board: a top row and, below it, the Needs you and Working lanes.
 * @param props - The groups and handlers.
 * @returns The board.
 */
export function StatusBoard({
  answered,
  topRow,
  groups,
  selectedKey,
  seenKeys,
  offlineMachineIds,
  tagLabels,
  serverOffsetMs,
  onSelect,
  onSelectOther,
  onMoveToIdle,
  onRename,
}: StatusBoardProps) {
  // The employee being renamed from a row's pencil; the dialog lives here, outside the rows
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  // The Working lane keeps its order while the pointer or focus is inside, and the rows read live data
  const hold = useLaneHold();
  const workingByKey = new Map(
    groups.working.map((session) => [sessionKey(session), session]),
  );
  const workingShown = useHeldOrder(
    groups.working.map(sessionKey),
    hold.held,
  ).flatMap((key) => workingByKey.get(key) ?? []);
  // Every group, so the dialog stays open when its desk moves to another one
  const everyone = [
    ...groups.needsYou,
    ...groups.others.flatMap((group) => group.rows),
    ...groups.working,
    ...groups.idle.online,
    ...groups.idle.offline,
    ...groups.asleep,
  ];
  const renaming = everyone.find(
    (session) => sessionKey(session) === renamingKey,
  );
  const row = (session: SessionDto, select: (key: string) => void) => (
    <ListRow
      key={sessionKey(session)}
      session={session}
      draggable={false}
      wrapStatus
      isNew={seenKeys !== null && !seenKeys.has(sessionKey(session))}
      selected={selectedKey === sessionKey(session)}
      revealToken={null}
      offline={offlineMachineIds.has(session.machineId)}
      tagLabels={tagLabels}
      serverOffsetMs={serverOffsetMs}
      onSelect={select}
      onMoveToIdle={onMoveToIdle}
      onRequestRename={setRenamingKey}
    />
  );
  const othersTotal = groups.others.reduce(
    (sum, group) => sum + group.rows.length,
    0,
  );
  return (
    <div data-testid="status-board" className="flex h-full w-full flex-col">
      {topRow}
      <div className="flex min-h-0 flex-1 flex-col gap-8 p-8 min-[1100px]:flex-row">
        <BoardLane
          testId="board-lane-needs-you"
          title="Needs you"
          count={answered ? groups.needsYou.length + othersTotal : null}
          emptyText="Nobody needs you"
        >
          <ul>{groups.needsYou.map((session) => row(session, onSelect))}</ul>
          {groups.others.map((group) => (
            <div key={group.companyKey}>
              <h3
                data-testid="board-other-company"
                className="px-8 pt-8 text-xs font-bold text-text-muted"
              >
                {group.companyName}
              </h3>
              <ul>
                {group.rows.map((session) =>
                  row(session, (key) => onSelectOther(key, group.companyKey)),
                )}
              </ul>
            </div>
          ))}
        </BoardLane>
        <BoardLane
          testId="board-lane-working"
          title="Working"
          count={answered ? groups.working.length : null}
          emptyText="Nobody is working"
          laneProps={hold.laneProps}
        >
          <ul>{workingShown.map((session) => row(session, onSelect))}</ul>
        </BoardLane>
      </div>
      {renaming && (
        <RenameEmployeeDialog
          ownerName={renaming.ownerName}
          automaticName={employeeName({
            deskName: renaming.deskName,
            cwd: renaming.cwd,
          })}
          onSave={(next) => onRename(sessionKey(renaming), next)}
          onClose={() => setRenamingKey(null)}
        />
      )}
    </div>
  );
}
