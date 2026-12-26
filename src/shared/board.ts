import { leaderFirst } from "./list-order";
import {
  NEEDS_YOU_STATES,
  type NeedsYouGroup,
  selectNeedsYou,
} from "./needs-you";
import { isSleeping, type SessionDto, sessionKey } from "./session";

/** Where the board puts every desk of the viewed company. */
export interface BoardGroups {
  needsYou: SessionDto[];
  /** Other companies' needing desks, as the Needs you section lists them; never narrowed by the tag pick. */
  others: NeedsYouGroup[];
  working: SessionDto[];
  /** Desks on an online Mac, then desks on an offline Mac; each in the owner's order. */
  idle: { online: SessionDto[]; offline: SessionDto[] };
  asleep: SessionDto[];
  wentHome: SessionDto[];
}

interface BoardInput {
  /** Every session the device knows, for the other companies' Needs you rows. */
  sessions: Iterable<SessionDto>;
  /** The viewed company's live desks in the owner's order. */
  rows: readonly SessionDto[];
  /** Today's departures of the viewed company. */
  departures: readonly SessionDto[];
  companyOf: (
    session: SessionDto,
  ) => { companyKey: string; companyName: string } | null;
  viewedCompany: string | null;
  companyOrder: readonly string[];
  offlineMachineIds: ReadonlySet<string>;
  includeOtherCompanies: boolean;
  /** The tag pick's test. */
  matches: (session: SessionDto) => boolean;
}

/**
 * Compares two times as numbers, newest first, with a missing or unreadable one last.
 * @param a - ISO time or undefined.
 * @param b - ISO time or undefined.
 * @returns Below zero when `a` is newer.
 */
function newestFirst(a: string | undefined, b: string | undefined): number {
  const x = Date.parse(a ?? "");
  const y = Date.parse(b ?? "");
  if (Number.isNaN(x) && Number.isNaN(y)) return 0;
  if (Number.isNaN(x)) return 1;
  if (Number.isNaN(y)) return -1;
  return y - x;
}

/**
 * Compares two keys by character code, so every device agrees.
 * @param a - One key.
 * @param b - Another key.
 * @returns Below zero when `a` is smaller.
 */
function byKey(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Places every desk of the viewed company in exactly one group of the status board.
 * @param input - The desks, today's departures, the offline Macs and the tag pick.
 * @returns The board's groups, each in its set order.
 */
export function boardGroups(input: BoardInput): BoardGroups {
  const empty: BoardGroups = {
    needsYou: [],
    others: [],
    working: [],
    idle: { online: [], offline: [] },
    asleep: [],
    wentHome: [],
  };
  if (input.viewedCompany === null) return empty;

  const ownerIndex = new Map(
    input.rows.map((row, i) => [sessionKey(row), i] as const),
  );
  const needing = new Set<string>();
  const working: SessionDto[] = [];
  const idle: BoardGroups["idle"] = { online: [], offline: [] };
  const asleep: SessionDto[] = [];

  // One chain per desk, so no two rules can both claim it
  for (const row of input.rows.filter(input.matches)) {
    if (input.offlineMachineIds.has(row.machineId)) idle.offline.push(row);
    else if (isSleeping(row)) asleep.push(row);
    else if ((NEEDS_YOU_STATES as readonly string[]).includes(row.state))
      needing.add(sessionKey(row));
    else if (row.state === "working") working.push(row);
    else idle.online.push(row);
  }

  const needs = selectNeedsYou({
    sessions: input.sessions,
    companyOf: input.companyOf,
    viewedCompany: input.viewedCompany,
    companyOrder: input.companyOrder,
    offlineMachineIds: input.offlineMachineIds,
    includeOtherCompanies: input.includeOtherCompanies,
  });

  return {
    needsYou: needs.own.filter((row) => needing.has(sessionKey(row))),
    others: needs.others,
    // The leader first; a desk with no recorded time sorts last; ties keep the owner's order
    working: working.sort(
      (a, b) =>
        leaderFirst(a, b) ||
        newestFirst(a.activityAt, b.activityAt) ||
        (ownerIndex.get(sessionKey(a)) ?? 0) -
          (ownerIndex.get(sessionKey(b)) ?? 0) ||
        byKey(sessionKey(a), sessionKey(b)),
    ),
    idle,
    asleep,
    wentHome: input.departures
      .filter(input.matches)
      .sort(
        (a, b) =>
          newestFirst(a.endedAt, b.endedAt) ||
          byKey(sessionKey(a), sessionKey(b)),
      ),
  };
}
