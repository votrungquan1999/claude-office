import { useEffect, useRef, useState } from "react";
import { remoteControlOf } from "@/office/remoteControl";
import { wentHomeDay, wentHomeTime } from "@/office/wentHome";
import { employeeName } from "@/shared/employee-name";
import { fieldsOf, matchEmployee, rankMatches } from "@/shared/employee-search";
import { NEEDS_YOU_STATES } from "@/shared/needs-you";
import { type SessionDto, sessionKey } from "@/shared/session";
import { bandOf } from "../rowText";
import { MatchWhy } from "./MatchWhy";
import { type PaletteCommand, placeCommands } from "./paletteCommands";
import { usePastDepartures } from "./usePastDepartures";

const GROUPS = [
  "Needs you",
  "Everyone",
  "Went home today",
  "Went home earlier",
] as const;

/**
 * The palette group an employee belongs to.
 * @param session - The employee's session.
 * @param offline - Whether its Mac is offline; an offline Mac's states are stale, so they do not ask for the owner.
 * @returns Went home today, Needs you or Everyone.
 */
function groupOf(
  session: SessionDto,
  offline: boolean,
): (typeof GROUPS)[number] {
  if (session.state === "wentHome") return "Went home today";
  const asks = (NEEDS_YOU_STATES as readonly string[]).includes(session.state);
  return asks && !offline ? "Needs you" : "Everyone";
}

/**
 * The highlighted row, remembered so rows arriving or leaving do not hand Enter to another one.
 * A command is kept by its id, a desk by its place among the desks only.
 */
type Highlight =
  | { kind: "top" }
  | { kind: "command"; id: string }
  | { kind: "desk"; index: number };

interface SearchPaletteProps {
  /** Every employee of every company, went-home ones of today included. */
  sessions: SessionDto[];
  /** The browser's local midnight as ISO; earlier departures are searched on the server. */
  dayStart: string;
  /** The name of the company a session belongs to. */
  companyNameOf: (session: SessionDto) => string;
  /** The Macs that are offline. */
  offlineMachineIds: ReadonlySet<string>;
  /** Office actions typed by name; each runs after the palette closes. */
  commands?: PaletteCommand[];
  /** Shows the employee in the office. */
  onShow: (session: SessionDto) => void;
  onClose: () => void;
}

/**
 * Whether two highlights point at the same row.
 * @param a - One highlight.
 * @param b - The other.
 * @returns True when both are the same command or the same place among the desks.
 */
function sameHighlight(a: Highlight, b: Highlight): boolean {
  if (a.kind === "command") return b.kind === "command" && a.id === b.id;
  if (a.kind === "desk") return b.kind === "desk" && a.index === b.index;
  return b.kind === "top";
}

/**
 * The Cmd+K palette: finds an employee in any company and says why it matched, and runs office actions by name.
 * @param props - The employees, the commands and what to do with a pick.
 * @returns The palette.
 */
export function SearchPalette({
  sessions,
  dayStart,
  companyNameOf,
  offlineMachineIds,
  commands = [],
  onShow,
  onClose,
}: SearchPaletteProps) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<Highlight>({ kind: "top" });
  // The match Cmd+Enter could not open, so its row can say why
  const [noRemoteKey, setNoRemoteKey] = useState<string | null>(null);
  // The effect below must outlive re-renders, which hand it a new onClose each time
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    // The drawers, dialogs and card listen for Escape on the document; capturing it first keeps them open under the palette
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener("keydown", onEscape, true);
    return () => document.removeEventListener("keydown", onEscape, true);
  }, []);
  const past = usePastDepartures(query, dayStart);
  const found = [...sessions].flatMap((session) => {
    const match = matchEmployee(query, fieldsOf(session));
    const offline = offlineMachineIds.has(session.machineId);
    return match
      ? [{ session, match, offline, group: groupOf(session, offline) }]
      : [];
  });
  // The server can be a poll ahead of the browser; an employee the palette already lists shows once
  const known = new Set(sessions.map(sessionKey));
  const foundEarlier = past.sessions.flatMap((session) => {
    const match = matchEmployee(query, fieldsOf(session));
    return match && !known.has(sessionKey(session))
      ? [
          {
            session,
            match,
            offline: false,
            group: "Went home earlier" as const,
          },
        ]
      : [];
  });
  const groups = GROUPS.map((name) => ({
    name,
    hits: rankMatches(
      [...found, ...foundEarlier].filter((hit) => hit.group === name),
    ),
  })).filter((group) => group.hits.length > 0);
  // Arrow keys walk the commands above, the groups, then the commands below, top to bottom
  const placed = placeCommands(query, commands);
  const matches = groups.flatMap((group) => group.hits);
  const belowFrom = placed.above.length + matches.length;
  const rowCount = belowFrom + placed.below.length;
  /** The screen position of the highlighted row; -1 when none is. */
  const positionOf = (now: Highlight): number => {
    if (now.kind === "desk") {
      return now.index < matches.length ? placed.above.length + now.index : -1;
    }
    if (now.kind === "command") {
      const above = placed.above.findIndex((command) => command.id === now.id);
      if (above !== -1) return above;
      const below = placed.below.findIndex((command) => command.id === now.id);
      return below === -1 ? -1 : belowFrom + below;
    }
    return -1;
  };
  const active = positionOf(highlight);
  const activeCommand =
    placed.above[active] ?? placed.below[active - belowFrom];
  const activeHit = matches[active - placed.above.length];
  // Enter does nothing here, so the footer must not promise it; "top" is the empty palette
  const nothingHighlighted = active === -1 && highlight.kind !== "top";
  /**
   * Highlights the row at a screen position.
   * @param index - The position, counting commands above the desks, the desks, then commands below.
   */
  const setActive = (index: number) => {
    const command = placed.above[index] ?? placed.below[index - belowFrom];
    const next: Highlight = command
      ? { kind: "command", id: command.id }
      : { kind: "desk", index: index - placed.above.length };
    // Every mouse move lands here; keeping the same object spares a redraw and a full search
    setHighlight((now) => (sameHighlight(now, next) ? now : next));
  };
  // Typing starts on the top row and pins it, or a command arriving above it later would take the Enter
  if (highlight.kind === "top" && rowCount > 0) setActive(0);
  /**
   * One block of command rows.
   * @param block - The commands to draw.
   * @param from - The screen position of the block's first row.
   * @param key - A key that differs between the blocks above and below the desks.
   * @returns The block under its heading.
   */
  const commandBlock = (block: PaletteCommand[], from: number, key: string) =>
    block.length > 0 && (
      // biome-ignore lint/a11y/useSemanticElements: a listbox group is not a form fieldset
      <div key={key} role="group" aria-label="Commands">
        <h3 className="px-12 pt-8 pb-2 text-xs text-text-muted">Commands</h3>
        {block.map((command, at) => {
          const index = from + at;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox input takes the keys
            <div
              key={command.id}
              id={`search-option-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === active}
              // Cmd or Ctrl means Remote Control, which a command has none of; the search box keeps the focus
              onMouseDown={(event) => {
                if (event.metaKey || event.ctrlKey) event.preventDefault();
              }}
              onClick={(event) => {
                if (!(event.metaKey || event.ctrlKey)) runCommand(command);
              }}
              onMouseMove={() => setActive(index)}
              ref={
                index === active
                  ? (row) => row?.scrollIntoView?.({ block: "nearest" })
                  : undefined
              }
              className={`flex cursor-pointer items-center gap-8 px-12 py-6 ${index === active ? "bg-btn-hover" : ""}`}
            >
              <span className="min-w-0 flex-1 truncate">
                {command.name}
                {command.count !== undefined && ` (${command.count})`}
              </span>
              {command.note && (
                <span className="shrink-0 text-xs text-text-muted">
                  {command.note}
                </span>
              )}
            </div>
          );
        })}
      </div>
    );
  /** Closes the palette, then runs the command. */
  const runCommand = (command: PaletteCommand) => {
    onClose();
    command.run();
  };
  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-black/50 pt-80">
      <section
        role="dialog"
        data-press-guard="palette"
        aria-modal="true"
        aria-label="Find an employee"
        className="flex max-h-[70%] w-[560px] max-w-[92%] flex-col border-2 border-border bg-bg-dark"
      >
        <input
          type="text"
          // biome-ignore lint/a11y/noAutofocus: the palette exists to be typed into
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="search-results"
          aria-activedescendant={
            active >= 0 ? `search-option-${active}` : undefined
          }
          aria-label="Find an employee"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight({ kind: "top" });
          }}
          onKeyDown={(event) => {
            // A Telex or other composition uses these keys to finish a letter; Safari ends it before the key reports 229
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              if (rowCount === 0) return;
              // With nothing highlighted, Down goes to the first row and Up to the last
              const from =
                active === -1 ? (step === 1 ? -1 : rowCount) : active;
              setActive(Math.min(Math.max(from + step, 0), rowCount - 1));
            } else if (event.key === "Enter" && activeCommand) {
              // Closing hands focus back to a button, and the key's press must not activate it
              event.preventDefault();
              if (!(event.metaKey || event.ctrlKey)) runCommand(activeCommand);
            } else if (event.key === "Enter" && activeHit) {
              event.preventDefault();
              const { session } = activeHit;
              if (!(event.metaKey || event.ctrlKey)) {
                onShow(session);
                return;
              }
              const url = remoteControlOf(session);
              if (url) window.open(url, "_blank", "noopener");
              else setNoRemoteKey(sessionKey(session));
            }
          }}
          className="h-48 border-b-2 border-border bg-transparent px-12 text-base outline-none"
        />
        <div
          id="search-results"
          role="listbox"
          aria-label="Matches"
          className="overflow-y-auto"
        >
          {commandBlock(placed.above, 0, "commands-top")}
          {groups.map((group) => (
            // biome-ignore lint/a11y/useSemanticElements: a listbox group is not a form fieldset
            <div key={group.name} role="group" aria-label={group.name}>
              <h3 className="px-12 pt-8 pb-2 text-xs text-text-muted">
                {group.name}
              </h3>
              {group.hits.map((hit) => {
                const { session, match, offline, group: hitGroup } = hit;
                const index = placed.above.length + matches.indexOf(hit);
                const key = sessionKey(session);
                return (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox input takes the keys
                  <div
                    key={key}
                    id={`search-option-${index}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === active}
                    onClick={() => onShow(session)}
                    onMouseMove={() => setActive(index)}
                    ref={
                      index === active
                        ? (row) => row?.scrollIntoView?.({ block: "nearest" })
                        : undefined
                    }
                    className={`flex cursor-pointer items-center gap-8 px-12 py-6 ${index === active ? "bg-btn-hover" : ""}`}
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{employeeName(session)}</span>
                      <MatchWhy match={match} />
                    </span>
                    {noRemoteKey === key && (
                      <span className="shrink-0 text-xs text-text-muted">
                        Remote Control off
                      </span>
                    )}
                    <span className="shrink-0 text-xs text-text-muted">
                      {bandOf(session, offline).text}
                      {session.state === "wentHome" && session.endedAt
                        ? ` ${hitGroup === "Went home earlier" ? wentHomeDay(session.endedAt) : wentHomeTime(session.endedAt)}`
                        : ""}
                    </span>
                    <span className="shrink-0 bg-accent/30 px-4 text-xs">
                      {companyNameOf(session)}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
          {commandBlock(placed.below, belowFrom, "commands-bottom")}
        </div>
        {(past.searching || past.failed) && (
          <p role="status" className="px-12 py-6 text-xs text-text-muted">
            {past.failed
              ? "Could not search earlier days"
              : "Searching earlier days…"}
          </p>
        )}
        <p className="flex flex-wrap gap-x-16 border-t-2 border-border px-12 py-6 text-xs text-text-muted">
          <span>↑ ↓ move</span>
          {activeCommand ? (
            <span>Enter run</span>
          ) : (
            !nothingHighlighted && (
              <>
                <span>Enter show in the office</span>
                <span>⌘ Enter open Remote Control</span>
              </>
            )
          )}
          <span>Search never changes your order</span>
        </p>
      </section>
    </div>
  );
}
