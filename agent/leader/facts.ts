import { existsSync } from "node:fs";
import { listFile, listFolder, openList } from "../../leader-cli/db.mjs";
import { joinLeader, leaderFacts } from "../../leader-cli/members.mjs";
import { readProcessTable } from "../../leader-cli/sessions.mjs";
import type { LeaderRole } from "../../src/shared/session";

/** What one conversation is to its company's leader. */
export interface LeaderFact {
  role: LeaderRole;
  /** The leader holds a question of it that it has neither answered nor left. */
  thinking: boolean;
}

/** How long the agent waits for a list another program is writing; it looks again in a second. */
const BUSY_MS = 200;

/**
 * Reads this Mac's leader list.
 * @param home - The user's home folder.
 * @returns What each conversation in it is, empty on a Mac without a list; undefined when the list could not be read now.
 */
export function readLeaderFacts(
  home: string,
): Map<string, LeaderFact> | undefined {
  const folder = listFolder(home);
  if (!existsSync(listFile(folder))) return new Map();
  const db = openList(folder, BUSY_MS);
  if (!db) return undefined;
  try {
    return leaderFacts(db) as Map<string, LeaderFact>;
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

/**
 * The company a conversation leads.
 * @param home - The user's home folder.
 * @param sessionId - The conversation.
 * @returns The company folder, or undefined when the conversation is nobody's leader now.
 */
export function companyLedBy(
  home: string,
  sessionId: string,
): string | undefined {
  const db = openList(listFolder(home));
  if (!db) return undefined;
  try {
    const row = db
      .prepare(
        "SELECT company_folder FROM leaders WHERE session_id = ? AND state = 'active'",
      )
      .get(sessionId) as { company_folder: string } | undefined;
    return row?.company_folder;
  } finally {
    db.close();
  }
}

/**
 * Hands a session the office just opened to its company's leader, when that leader runs.
 * @param home - The user's home folder.
 * @param opened - The session, the folder it starts in, its name when it has one, and whether the leader hired it.
 * @param now - Epoch milliseconds.
 */
export function joinCompanyLeader(
  home: string,
  opened: {
    sessionId: string;
    cwd: string;
    name?: string;
    startedByLeader?: boolean;
  },
  now: number,
): void {
  const db = openList(listFolder(home));
  if (!db) return;
  try {
    joinLeader({ db, home, table: readProcessTable(), now }, opened);
  } finally {
    db.close();
  }
}
