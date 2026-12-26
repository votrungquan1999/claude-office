import { useSortable } from "@dnd-kit/sortable";
import { useEffect, useRef } from "react";
import { CharacterMugShot } from "@/office/components/CharacterMugShot";
import { remoteControlOf } from "@/office/remoteControl";
import { lookOf } from "@/office/sceneSync";
import { employeeName } from "@/shared/employee-name";
import type { EmployeeMatch } from "@/shared/employee-search";
import {
  canMoveToIdle,
  isLeader,
  isSleeping,
  type SessionDto,
  sessionKey,
} from "@/shared/session";
import { LEADER_ROLE_TEXT, LeaderMark } from "../LeaderMark";
import { QuickWakeButton } from "../QuickWake";
import { type BandKey, bandOf, contextLineOf } from "../rowText";
import { rowTimeOf } from "../rowTime";
import { useNow } from "../useNow";
import { MatchWhy } from "./MatchWhy";

export interface ListRowProps {
  session: SessionDto;
  /** Whether the owner can drag this row to a new place. */
  draggable: boolean;
  /** Whether only the grip drags it, after a hold (touch screens), so the rest of the row still taps and scrolls. */
  touchGrip?: boolean;
  /** Whether this conversation arrived after this device first showed the list and has not been opened yet. */
  isNew: boolean;
  /** Whether this is the employee whose card is open. */
  selected: boolean;
  /** Changes each time the owner picks this employee in the office, so its row scrolls into view; null otherwise. */
  revealToken: number | null;
  /** Whether the session's Mac is offline. */
  offline: boolean;
  /** How each repo tag of the viewed company is written, by tag key. */
  tagLabels: ReadonlyMap<string, string>;
  /** How far the server's clock is ahead of this browser's. */
  serverOffsetMs: number;
  /** Opens the employee's card and selects it in the office. */
  onSelect: (key: string) => void;
  /** Moves the employee's Review or Waiting for you to Idle. */
  onMoveToIdle: (key: string) => void;
  /** Asks for the rename dialog of this employee. */
  onRequestRename: (key: string) => void;
  /** On a phone: touch-sized buttons and no rename button. */
  phone?: boolean;
  /** Lets the status line wrap onto more lines instead of cutting it short. */
  wrapStatus?: boolean;
  /** Why a search found this employee; its line shows under the row's own and the grip hides. */
  why?: EmployeeMatch;
}

/** The colours of a row's state bar and word. */
interface RowStyle {
  bar: string;
  text: string;
  /** What the badge on the picture says; none for a state that needs nothing from the owner. */
  badge?: string;
}

const ROW_STYLES = {
  working: { bar: "bg-room-working", text: "text-room-working" },
  needsPermission: {
    bar: "bg-room-permission",
    text: "text-room-permission",
    badge: "!",
  },
  waitingForYou: {
    bar: "bg-room-waiting-for-you",
    text: "text-room-waiting-for-you",
    badge: "…",
  },
  review: { bar: "bg-room-review", text: "text-room-review", badge: "✓" },
  idle: { bar: "bg-room-idle", text: "text-room-idle" },
  wentHome: { bar: "bg-pill-offline", text: "text-text-muted" },
  offline: { bar: "bg-pill-offline", text: "text-text-muted" },
  notRunning: { bar: "bg-pill-offline", text: "text-text-muted" },
  waitingAtMac: { bar: "bg-room-permission", text: "text-room-permission" },
  starting: { bar: "bg-room-idle", text: "text-room-idle" },
  leaderThinking: {
    bar: "bg-accent-bright",
    text: "text-accent-bright",
    badge: "…",
  },
} satisfies Record<BandKey, RowStyle>;

/** Tag chips shown on a row before the rest fold into "+N". */
const SHOWN_TAGS = 1;

/**
 * One employee in the list: its picture, name, state word, time, context line and buttons.
 * @param props - The session and the handlers.
 * @returns The row.
 */
export function ListRow({
  session,
  draggable,
  touchGrip = false,
  isNew,
  selected,
  revealToken,
  offline,
  tagLabels,
  serverOffsetMs,
  onSelect,
  onMoveToIdle,
  onRequestRename,
  phone = false,
  wrapStatus = false,
  why,
}: ListRowProps) {
  // The clock lives in the row, so only the rows re-render every second.
  const nowMs = useNow() + serverOffsetMs;
  const rowRef = useRef<HTMLLIElement>(null);
  const sortable = useSortable({
    id: sessionKey(session),
    // The leader's place is fixed: it is not dragged, and nothing drops on it
    disabled: !draggable || isLeader(session),
  });
  // Keeps the row in sight after a pick in the office; a pick in the list must not move it under the pointer.
  useEffect(() => {
    if (revealToken !== null)
      rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [revealToken]);
  const key = sessionKey(session);
  const name = employeeName(session);
  const band = bandOf(session, offline);
  const style: RowStyle = ROW_STYLES[band.key];
  const context = contextLineOf(session, offline);
  const inState = rowTimeOf(session, offline, nowMs);
  const rest = [inState, context].filter(Boolean).join(" · ");
  // A window with no process, or still opening, has nothing to link to.
  const remoteControl = remoteControlOf(session);
  const approving = session.state === "needsPermission" && !offline;
  // The phone's square button has room only for the arrow.
  const labelled = approving && !phone;
  const tags = session.tags ?? [];
  const leader = isLeader(session);
  const grip = touchGrip ? "Hold and drag to reorder" : "Drag to reorder";
  // With a mouse the buttons stay out of sight until the row is pointed at or holds keyboard focus; a finger cannot hover, so touch screens and the phone always show them
  const quiet = phone
    ? ""
    : "[@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100";
  // With a mouse the quiet buttons take no width: they float over the row's right end, left of Wake and Approve, on the row's colour with a short fade, so the name and status use the whole row
  const tray =
    "[@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:absolute [@media(hover:hover)]:top-1/2 [@media(hover:hover)]:right-full [@media(hover:hover)]:-translate-y-1/2 [@media(hover:hover)]:bg-[linear-gradient(to_right,transparent,var(--row-bg,var(--color-bg))_20px)] [@media(hover:hover)]:py-4 [@media(hover:hover)]:pl-24 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:*:pointer-events-auto group-hover:opacity-100 group-focus-within:opacity-100";
  // A positioned row with its own background paints over the rows it passes; without them its neighbours show through.
  const rowLook = sortable.isDragging
    ? "relative z-10 bg-btn-bg [--row-bg:var(--color-btn-bg)] outline-2 outline-accent-bright shadow-[6px_6px_0_var(--color-bg-dark)]"
    : selected
      ? "bg-btn-hover [--row-bg:var(--color-btn-hover)] shadow-[inset_4px_0_0_var(--color-accent-bright)]"
      : "";
  const idleButton = canMoveToIdle(session) && (
    <button
      type="button"
      aria-label="Move to Idle"
      onClick={() => onMoveToIdle(key)}
      className={`shrink-0 hover:bg-btn-hover ${phone ? "h-44 min-w-44 border-2 border-room-review px-8 text-xs" : `h-24 border border-room-review px-6 text-2xs text-text-muted hover:text-text ${quiet}`}`}
    >
      Idle
    </button>
  );
  const renameButton = !phone && (
    <button
      type="button"
      aria-label={`Rename ${name}`}
      onClick={() => onRequestRename(key)}
      className={`size-24 shrink-0 border border-border text-2xs text-text-muted hover:bg-btn-hover hover:text-text ${quiet}`}
    >
      ✎
    </button>
  );
  const link = remoteControl && (
    <a
      href={remoteControl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={
        approving ? "Approve in Remote Control" : "Open Remote Control"
      }
      className={`flex shrink-0 items-center justify-center border-border ${phone ? "size-44 border-2" : labelled ? "h-30 border-2 px-8 text-xs font-bold" : `size-24 border text-2xs ${quiet}`} ${
        approving
          ? "bg-approve text-bg-dark hover:brightness-110"
          : phone
            ? "bg-btn-bg hover:bg-btn-hover"
            : "text-text-muted hover:bg-btn-hover hover:text-text"
      }`}
    >
      {labelled ? "Approve ↗" : "↗"}
    </a>
  );
  return (
    <li
      ref={(node) => {
        rowRef.current = node;
        sortable.setNodeRef(node);
      }}
      style={{
        transform: sortable.transform
          ? `translate3d(${sortable.transform.x}px, ${sortable.transform.y}px, 0)`
          : undefined,
        transition: sortable.transition,
      }}
      {...(touchGrip ? {} : sortable.listeners)}
      data-testid="list-row"
      data-key={key}
      aria-current={selected ? "true" : undefined}
      className={`group flex items-stretch gap-8 border-b border-bg-thumb px-8 py-8 ${phone ? "min-h-56" : ""} ${offline ? "opacity-60" : ""} ${rowLook}`}
    >
      {draggable && !why && leader && (
        // Keeps the leader's picture in line with the rows that have a grip
        <span
          aria-hidden="true"
          className={`shrink-0 ${touchGrip ? "w-30" : "w-18"}`}
        />
      )}
      {draggable && !why && !leader && (
        <span
          ref={sortable.setActivatorNodeRef}
          {...(touchGrip ? sortable.listeners : {})}
          role="img"
          data-testid="row-grip"
          aria-label={grip}
          aria-describedby={sortable.attributes["aria-describedby"]}
          title={grip}
          // A long press on the grip must not open a callout or a context menu, and a swipe on it must not scroll.
          onContextMenu={
            touchGrip ? (event) => event.preventDefault() : undefined
          }
          className={`flex shrink-0 items-center justify-center text-text-muted ${touchGrip ? "w-30 touch-none select-none [-webkit-touch-callout:none]" : "w-18 cursor-grab"}`}
        >
          <svg
            aria-hidden="true"
            width="8"
            height="14"
            viewBox="0 0 8 14"
            fill="currentColor"
          >
            <rect x="0" y="0" width="3" height="3" />
            <rect x="5" y="0" width="3" height="3" />
            <rect x="0" y="5.5" width="3" height="3" />
            <rect x="5" y="5.5" width="3" height="3" />
            <rect x="0" y="11" width="3" height="3" />
            <rect x="5" y="11" width="3" height="3" />
          </svg>
        </span>
      )}
      <span aria-hidden="true" className={`w-4 shrink-0 ${style.bar}`} />
      <span className="relative flex shrink-0 items-center self-center">
        <span aria-hidden="true" className="contents">
          <CharacterMugShot {...lookOf(key)} />
          {style.badge && (
            <span
              className={`absolute -top-6 -right-6 flex size-16 items-center justify-center border border-bg-dark text-xs font-bold text-bg-dark ${style.bar}`}
            >
              {style.badge}
            </span>
          )}
        </span>
        <LeaderMark role={session.leaderRole} />
      </span>
      <button
        type="button"
        onClick={() => onSelect(key)}
        className={`flex min-w-0 flex-1 flex-col justify-center gap-4 text-left ${phone ? "min-h-44" : ""}`}
      >
        <span className="flex w-full items-start gap-6">
          {isNew && (
            <span
              role="img"
              aria-label="new"
              data-testid="list-row-new"
              className="mt-4 size-8 shrink-0 bg-accent-bright"
            />
          )}
          <span
            data-testid="list-row-name"
            className="line-clamp-2 min-w-0 flex-1 text-base leading-[1.15] font-bold break-words"
          >
            {name}
          </span>
        </span>
        {(leader || tags.length > 0) && (
          <span className="flex w-full min-w-0 gap-4 text-xs">
            {leader && (
              <span
                data-testid="list-row-leader"
                className="shrink-0 bg-bg-thumb px-4"
              >
                {LEADER_ROLE_TEXT.leader}
              </span>
            )}
            {tags.slice(0, SHOWN_TAGS).map((tag) => (
              <span
                key={tag.key}
                data-testid="list-row-tag"
                className="min-w-0 truncate bg-bg-thumb px-4"
              >
                #{tagLabels.get(tag.key) ?? tag.name}
              </span>
            ))}
            {tags.length > SHOWN_TAGS && (
              <span className="shrink-0 bg-bg-thumb px-4">
                +{tags.length - SHOWN_TAGS}
              </span>
            )}
          </span>
        )}
        <span
          data-testid="list-row-status"
          className={`w-full text-xs ${wrapStatus ? "break-words" : "truncate"}`}
        >
          <span className={style.text}>{band.text}</span>
          {rest && <span className="text-text-muted"> · {rest}</span>}
        </span>
        {why && <MatchWhy match={why} />}
      </button>
      <span className="relative flex shrink-0 items-center gap-8 self-center">
        <QuickWakeButton
          sessionKey={key}
          asleep={isSleeping(session)}
          phone={phone}
        />
        {phone ? (
          <>
            {idleButton}
            {link}
          </>
        ) : (
          (idleButton || renameButton || (link && !approving)) && (
            <span className={`flex items-center gap-8 ${tray}`}>
              {idleButton}
              {renameButton}
              {!approving && link}
            </span>
          )
        )}
        {!phone && approving && link}
      </span>
    </li>
  );
}
