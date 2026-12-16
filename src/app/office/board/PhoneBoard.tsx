import { type Ref, useRef, useState } from "react";
import { useKeyboardInset } from "@/office/hooks/useKeyboardInset";
import type { BoardGroups } from "@/shared/board";
import { type SessionDto, sessionKey } from "@/shared/session";
import { DepartureRows } from "../list/DepartureRows";
import { PhoneSearchResults } from "../list/PhoneSearchResults";
import { type PhoneSearchPool, usePhoneSearch } from "../list/usePhoneSearch";
import type { DepartureRow } from "../list/WentHomeSection";
import { WakeAllButton } from "../QuickWake";
import { AllLane } from "./AllLane";
import { BoardRow } from "./BoardRow";
import { PhoneLane } from "./PhoneLane";
import { useHeldOrder } from "./useHeldOrder";
import { useLaneHold } from "./useLaneHold";

interface PhoneBoardProps {
  groups: BoardGroups;
  /** The viewed company's live employees in the owner's order. */
  employees: SessionDto[];
  /** Today's departures of the viewed company, newest first. */
  departures: DepartureRow[];
  selectedKey: string | null;
  /** Keys the device had not seen when it first showed the list; null before that. */
  seenKeys: ReadonlySet<string> | null;
  offlineMachineIds: ReadonlySet<string>;
  tagLabels: ReadonlyMap<string, string>;
  serverOffsetMs: number;
  viewedCompanyKey: string | null;
  /** Opens a desk of the viewed company. */
  onSelect: (key: string) => void;
  /** Opens another company's desk in its own company. */
  onSelectOther: (key: string, homeKey: string | null) => void;
  onSelectDeparture: (key: string) => void;
  /** Opens a conversation a search found that went home on an earlier day. */
  onSelectEarlier: (session: SessionDto) => void;
  onMoveToIdle: (key: string) => void;
  /** Lights up the employee of the row being dragged; null when the drag ends. */
  onDragHover: (key: string | null) => void;
  /** Moves a row to the place of the row it was dropped on; called once per drop. */
  onMove: (key: string, overKey: string) => void;
  /** Why the last move was refused; null when it was not. */
  moveError: string | null;
  /** Gives the bottom bar's Search button the field to focus. */
  searchRef: Ref<HTMLInputElement>;
  companyName: string;
  search: PhoneSearchPool;
}

/** The lanes in the order they swipe, one position dot each. */
const LANE_IDS = ["needs-you", "working", "idle", "asleep", "went-home", "all"];

/**
 * The phone's whole screen below the top row: a search field above swipe lanes, one per status, with position dots.
 * @param props - The groups, the company's list and the handlers.
 * @returns The board.
 */
export function PhoneBoard({
  groups,
  employees,
  search: pool,
  searchRef,
  companyName,
  selectedKey,
  seenKeys,
  offlineMachineIds,
  tagLabels,
  serverOffsetMs,
  viewedCompanyKey,
  onSelect,
  onSelectOther,
  onSelectDeparture,
  onSelectEarlier,
  onMoveToIdle,
  onDragHover,
  onMove,
  moveError,
  departures,
}: PhoneBoardProps) {
  const search = usePhoneSearch(pool);
  const keyboardInset = useKeyboardInset();
  const [laneIndex, setLaneIndex] = useState(0);
  // The lanes are unmounted while results show, so the kept index puts a returning scroller back on its lane
  const laneIndexRef = useRef(0);
  laneIndexRef.current = laneIndex;
  const placeLanes = useRef((el: HTMLDivElement | null) => {
    if (el) el.scrollLeft = laneIndexRef.current * el.clientWidth;
  }).current;
  const othersTotal = groups.others.reduce((sum, g) => sum + g.rows.length, 0);
  // The Working lane keeps its order while a finger, the pointer or focus is on it, and the rows read live data
  const hold = useLaneHold();
  const workingByKey = new Map(
    groups.working.map((session) => [sessionKey(session), session]),
  );
  const workingShown = useHeldOrder(
    groups.working.map(sessionKey),
    hold.held,
  ).flatMap((key) => workingByKey.get(key) ?? []);
  const row = (session: SessionDto, select: (key: string) => void) => (
    <BoardRow
      key={sessionKey(session)}
      phone
      session={session}
      selectedKey={selectedKey}
      seenKeys={seenKeys}
      offlineMachineIds={offlineMachineIds}
      tagLabels={tagLabels}
      serverOffsetMs={serverOffsetMs}
      onSelect={select}
      onMoveToIdle={onMoveToIdle}
      onRequestRename={() => {}}
    />
  );
  return (
    <div
      data-testid="phone-board"
      className="relative flex h-full min-h-0 flex-col"
    >
      <div className="relative shrink-0 px-10 pb-6">
        <input
          ref={searchRef}
          value={search.query}
          onChange={(event) => search.setQuery(event.target.value)}
          type="search"
          aria-label="Search employees"
          placeholder="Search employees"
          className="h-44 w-full border-2 border-border bg-bg-dark pr-44 pl-10 text-base"
        />
        {search.searching && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={search.clear}
            className="absolute top-0 right-10 size-44 text-base"
          >
            ✕
          </button>
        )}
      </div>
      {moveError && (
        <p
          role="alert"
          className="shrink-0 border-y-2 border-warning px-12 py-6 text-xs font-bold text-warning"
        >
          {moveError}
        </p>
      )}
      {search.result ? (
        <div
          data-testid="phone-results-scroll"
          className="min-h-0 flex-1 overflow-y-auto"
          style={{ paddingBottom: keyboardInset }}
        >
          <PhoneSearchResults
            result={search.result}
            companyName={companyName}
            allCompanies={search.allCompanies}
            searchingEarlier={search.searchingEarlier}
            earlierFailed={search.earlierFailed}
            onSearchAll={search.searchAll}
            selectedKey={selectedKey}
            offlineMachineIds={offlineMachineIds}
            tagLabels={tagLabels}
            serverOffsetMs={serverOffsetMs}
            // Opens like a Needs you copy, which clears a repo filter that hides the match
            onSelect={(key) => onSelectOther(key, viewedCompanyKey)}
            onSelectDeparture={onSelectDeparture}
            onSelectEarlier={onSelectEarlier}
            onSelectElsewhere={onSelectOther}
            onMoveToIdle={onMoveToIdle}
          />
        </div>
      ) : (
        <>
          <div
            ref={placeLanes}
            data-testid="phone-board-lanes"
            className="flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overscroll-x-contain"
            onScroll={(event) => {
              const el = event.currentTarget;
              setLaneIndex(Math.round(el.scrollLeft / el.clientWidth));
            }}
          >
            <PhoneLane
              id="needs-you"
              title="Needs you"
              count={groups.needsYou.length + othersTotal}
              emptyText="Nobody needs you"
              bottomInset={keyboardInset}
            >
              <ul>
                {groups.needsYou.map((session) => row(session, onSelect))}
              </ul>
              {groups.others.map((group) => (
                <div key={group.companyKey}>
                  <h3
                    data-testid="phone-other-company"
                    className="px-12 pt-8 text-xs font-bold text-text-muted"
                  >
                    {group.companyName}
                  </h3>
                  <ul>
                    {group.rows.map((session) =>
                      row(session, (key) =>
                        onSelectOther(key, group.companyKey),
                      ),
                    )}
                  </ul>
                </div>
              ))}
            </PhoneLane>
            <PhoneLane
              id="working"
              title="Working"
              count={groups.working.length}
              emptyText="Nobody is working"
              bottomInset={keyboardInset}
              laneProps={hold.laneProps}
            >
              <ul>{workingShown.map((session) => row(session, onSelect))}</ul>
            </PhoneLane>
            <PhoneLane
              id="idle"
              title="Idle"
              count={groups.idle.online.length + groups.idle.offline.length}
              emptyText="Nobody is idle"
              bottomInset={keyboardInset}
            >
              <ul>
                {groups.idle.online.map((session) => row(session, onSelect))}
              </ul>
              {groups.idle.offline.length > 0 && (
                <>
                  <h3 className="px-12 pt-8 text-xs font-bold text-text-muted">
                    Mac offline
                  </h3>
                  <ul>
                    {groups.idle.offline.map((session) =>
                      row(session, onSelect),
                    )}
                  </ul>
                </>
              )}
            </PhoneLane>
            <PhoneLane
              id="asleep"
              title="Asleep"
              count={groups.asleep.length}
              emptyText="Nobody is asleep"
              bottomInset={keyboardInset}
              action={
                <WakeAllButton
                  phone
                  sessionKeys={groups.asleep.map(sessionKey)}
                />
              }
            >
              <ul>{groups.asleep.map((session) => row(session, onSelect))}</ul>
            </PhoneLane>
            <PhoneLane
              id="went-home"
              title="Went home"
              count={departures.length}
              emptyText="Nobody has gone home today"
              bottomInset={keyboardInset}
            >
              <DepartureRows
                testId="went-home-list"
                departures={departures}
                onSelectDeparture={onSelectDeparture}
              />
            </PhoneLane>
            <AllLane
              employees={employees}
              selectedKey={selectedKey}
              seenKeys={seenKeys}
              offlineMachineIds={offlineMachineIds}
              tagLabels={tagLabels}
              serverOffsetMs={serverOffsetMs}
              bottomInset={keyboardInset}
              onSelect={onSelect}
              onMoveToIdle={onMoveToIdle}
              onDragHover={onDragHover}
              onMove={onMove}
            />
          </div>
          <div
            data-testid="phone-board-dots"
            className="flex shrink-0 justify-center gap-8 py-6"
          >
            {LANE_IDS.map((id, index) => (
              <span
                key={id}
                data-testid="phone-board-dot"
                data-active={index === laneIndex}
                className={`size-8 ${index === laneIndex ? "bg-accent-bright" : "bg-border"}`}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
