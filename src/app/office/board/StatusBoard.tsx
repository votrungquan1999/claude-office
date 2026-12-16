import { useState } from "react";
import type { BoardGroups } from "@/shared/board";
import { employeeName } from "@/shared/employee-name";
import { type SessionDto, sessionKey } from "@/shared/session";
import { DepartureRows } from "../list/DepartureRows";
import { ListRow } from "../list/ListRow";
import type { DepartureRow } from "../list/WentHomeSection";
import { WakeAllButton } from "../QuickWake";
import { RenameEmployeeDialog } from "../RenameEmployeeDialog";
import { BoardLane } from "./BoardLane";
import { BoardStrips, type StripId, type StripSpec } from "./BoardStrips";
import { useHeldOrder } from "./useHeldOrder";
import { useLaneHold } from "./useLaneHold";

interface StatusBoardProps {
  /** Whether the first answer is in. */
  answered: boolean;
  /** The top row's content: repo chips, search, hire and the update status. */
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
  /** Today's departures of the viewed company, newest first. */
  departures: DepartureRow[];
  onSelectDeparture: (key: string) => void;
  /** The strip whose popup is open, if any. */
  openStrip: StripId | null;
  onPressStrip: (id: StripId) => void;
  onCloseStrip: () => void;
}

/**
 * The desktop's status board: a top row and, below it, the Needs you and Working lanes beside the Idle, Asleep and Went home strips.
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
  departures,
  onSelectDeparture,
  openStrip,
  onPressStrip,
  onCloseStrip,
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
  const count = (n: number) => (answered ? n : null);
  const strips: StripSpec[] = [
    {
      id: "idle",
      label: "Idle",
      count: count(groups.idle.online.length + groups.idle.offline.length),
      emptyText: "Nobody is idle",
      rows: () => (
        <>
          <ul>{groups.idle.online.map((session) => row(session, onSelect))}</ul>
          {groups.idle.offline.length > 0 && (
            <>
              <h3 className="px-8 pt-8 text-xs font-bold text-text-muted">
                Mac offline
              </h3>
              <ul>
                {groups.idle.offline.map((session) => row(session, onSelect))}
              </ul>
            </>
          )}
        </>
      ),
    },
    {
      id: "asleep",
      label: "Asleep",
      count: count(groups.asleep.length),
      emptyText: "Nobody is asleep",
      header: <WakeAllButton sessionKeys={groups.asleep.map(sessionKey)} />,
      rows: () => (
        <ul>{groups.asleep.map((session) => row(session, onSelect))}</ul>
      ),
    },
    {
      id: "wentHome",
      label: "Went home",
      count: count(departures.length),
      emptyText: "Nobody has gone home today",
      rows: () => (
        <DepartureRows
          testId="board-went-home-list"
          departures={departures}
          onSelectDeparture={onSelectDeparture}
        />
      ),
    },
  ];
  return (
    <div data-testid="status-board" className="flex h-full w-full flex-col">
      {topRow}
      <div className="relative flex min-h-0 flex-1 gap-8 p-8">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-8 min-[1100px]:flex-row">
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
        <BoardStrips
          strips={strips}
          open={openStrip}
          onPress={onPressStrip}
          onClose={onCloseStrip}
        />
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
