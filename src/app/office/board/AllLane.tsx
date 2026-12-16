import { DndContext } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { type SessionDto, sessionKey } from "@/shared/session";
import { DropsHereGap } from "../list/DropsHereGap";
import { useRowDrag } from "../list/useRowDrag";
import { BoardRow } from "./BoardRow";
import { PhoneLane } from "./PhoneLane";

interface AllLaneProps {
  /** The viewed company's live employees in the owner's order. */
  employees: SessionDto[];
  selectedKey: string | null;
  seenKeys: ReadonlySet<string> | null;
  offlineMachineIds: ReadonlySet<string>;
  tagLabels: ReadonlyMap<string, string>;
  serverOffsetMs: number;
  bottomInset: number;
  onSelect: (key: string) => void;
  onMoveToIdle: (key: string) => void;
  /** Lights up the employee of the row being dragged; null when the drag ends. */
  onDragHover: (key: string | null) => void;
  /** Moves a row to the place of the row it was dropped on; called once per drop. */
  onMove: (key: string, overKey: string) => void;
}

/**
 * The phone's All lane: every desk of the company in the owner's order, where a row held by its grip drags to a new place.
 * @param props - The employees and the handlers.
 * @returns The lane.
 */
export function AllLane({
  employees,
  selectedKey,
  seenKeys,
  offlineMachineIds,
  tagLabels,
  serverOffsetMs,
  bottomInset,
  onSelect,
  onMoveToIdle,
  onDragHover,
  onMove,
}: AllLaneProps) {
  // Only the grip drags, after a hold, so a swipe anywhere else scrolls the lane or changes it
  const drag = useRowDrag({ employees, touch: true, onDragHover, onMove });
  return (
    <PhoneLane
      id="all"
      title="All"
      count={employees.length}
      emptyText="Nobody here yet"
      bottomInset={bottomInset}
      overlay={
        drag.chip && (
          <span
            role="status"
            data-testid="drag-chip"
            className="pointer-events-none absolute inset-x-10 bottom-12 z-5 border-2 border-accent-bright bg-[#2c2b6d] px-8 py-6 text-sm"
          >
            {drag.chip}
          </span>
        )
      }
    >
      <DndContext {...drag.dndProps}>
        <SortableContext
          items={drag.shown.map(sessionKey)}
          strategy={verticalListSortingStrategy}
        >
          <ul ref={drag.listRef} className="relative">
            {drag.shown.map((session) => (
              <BoardRow
                key={sessionKey(session)}
                phone
                draggable
                touchGrip
                session={session}
                selectedKey={selectedKey}
                seenKeys={seenKeys}
                offlineMachineIds={offlineMachineIds}
                tagLabels={tagLabels}
                serverOffsetMs={serverOffsetMs}
                onSelect={onSelect}
                onMoveToIdle={onMoveToIdle}
                onRequestRename={() => {}}
              />
            ))}
            {drag.gap && <DropsHereGap {...drag.gap} />}
          </ul>
        </SortableContext>
      </DndContext>
    </PhoneLane>
  );
}
