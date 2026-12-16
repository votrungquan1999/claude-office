import type { SessionDto } from "@/shared/session";
import { formatElapsed } from "./elapsed";
import { bandOf } from "./rowText";

/**
 * The time a row or card shows beside its state word.
 * @param session - The session shown.
 * @param offline - Whether the session's Mac is offline.
 * @param nowMs - The server's clock now, in milliseconds.
 * @returns "active 8s ago" for a desk shown as Working, else how long it has been in its state; null when there is nothing to say.
 */
export function rowTimeOf(
  session: SessionDto,
  offline: boolean,
  nowMs: number,
): string | null {
  // A Mac that is offline says nothing about how long the session has been in its state.
  if (offline && !session.notRunning) return null;
  // A Working step can run for minutes, so the time since the desk last did something says whether it is alive.
  if (bandOf(session, offline).key === "working" && session.activityAt)
    return `active ${formatElapsed(nowMs - Date.parse(session.activityAt))} ago`;
  if (!session.stateSince) return null;
  return formatElapsed(nowMs - Date.parse(session.stateSince));
}
