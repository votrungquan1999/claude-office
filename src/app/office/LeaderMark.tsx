import type { LeaderRole } from "@/shared/session";

/** What each role is called on the details card and in a mark's hint. */
export const LEADER_ROLE_TEXT: Record<LeaderRole, string> = {
  leader: "Leader",
  started: "Started by leader",
  handled: "Handled by leader",
};

/** The look of an employee's mark: filled for one the leader hired, an outline for one it took over, which most employees are. */
const MARK_LOOKS = {
  started: "border-bg-dark bg-accent text-text",
  handled: "border-border bg-bg-dark text-text-muted",
};

/**
 * The small "L" on the picture of an employee that has a leader.
 * @param props - What the employee is to the leader.
 * @returns The mark; nothing for the leader itself, whose row says so in a word, or for an employee without one.
 */
export function LeaderMark({ role }: { role?: LeaderRole }) {
  if (role === undefined || role === "leader") return null;
  return (
    <span
      role="img"
      data-testid="leader-mark"
      data-role={role}
      aria-label={LEADER_ROLE_TEXT[role]}
      title={LEADER_ROLE_TEXT[role]}
      className={`absolute -bottom-6 -left-6 flex size-14 items-center justify-center border text-2xs leading-none ${MARK_LOOKS[role]}`}
    >
      L
    </span>
  );
}
