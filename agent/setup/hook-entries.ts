import { shellQuote } from "../terminal-launch";

export interface OfficeHookEntry {
  hooks: Array<{ type: "command"; command: string; async: true }>;
}

/** Every event the office reads; none needs a matcher. */
export const OFFICE_HOOK_EVENTS = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "PermissionDenied",
  "Notification",
  "Stop",
  "StopFailure",
  "Elicitation",
  "ElicitationResult",
  "SubagentStart",
  "SubagentStop",
] as const;

/**
 * The settings.json hook entries that feed the office.
 * @param home - The user's home folder.
 * @returns Entries keyed by hook event name.
 */
export function buildOfficeHookEntries(
  home: string,
): Record<string, OfficeHookEntry> {
  // Single quotes keep a path with spaces or `$` literal; `|| true` and the muted stderr mean a missing script or node never shows as a hook error.
  const script = `${home}/.claude/claude-office/hooks/claude-office-hook.mjs`;
  const command = `node '${script.replaceAll("'", "'\\''")}' 2>/dev/null || true`;
  // `async: true` keeps the session from waiting on the hook; no `timeout` since it is not enforced then.
  const entry: OfficeHookEntry = {
    hooks: [
      {
        type: "command",
        command,
        async: true,
      },
    ],
  };
  return Object.fromEntries(
    OFFICE_HOOK_EVENTS.map((event) => [event, structuredClone(entry)]),
  );
}

export interface WaitHookEntry {
  hooks: Array<{ type: "command"; command: string; timeout: number }>;
}

/** Where the waiting script runs and keeps its list; a trial names its own folder for both. */
export interface LeaderHookOptions {
  /** The script's path as the settings command names it. */
  script: string;
  /** A folder holding `leader.db` other than the Mac's usual one. */
  listDir?: string;
}

/** Seconds Claude Code lets each waiting entry run: a prompt may wait a week, a form a little over ten minutes, the end of a turn one minute, and a look at who sent a message a few seconds. */
const WAIT_TIMEOUTS = {
  PermissionRequest: 604800,
  Elicitation: 610,
  Stop: 60,
  UserPromptSubmit: 10,
} as const;

/**
 * The settings.json entries of the leader's waiting script.
 * @param options - The script and, for a trial, the list folder.
 * @returns Entries keyed by hook event name.
 */
export function buildLeaderHookEntries(
  options: LeaderHookOptions,
): Record<string, WaitHookEntry> {
  const list = options.listDir
    ? shellQuote(`${options.listDir}/leader.db`)
    : '"$HOME/.claude-office/leader/leader.db"';
  const script = shellQuote(options.script);
  const listArgument = options.listDir
    ? ` --list ${shellQuote(options.listDir)}`
    : "";
  // When a check fails, the command still ends with exit 0. `exec` lets a signal reach the script; without the check for node, a failed `exec` would end with 127 and show as a hook error.
  const command = `[ -f ${list} ] && [ -f ${script} ] && command -v node >/dev/null 2>&1 && exec node ${script}${listArgument} 2>/dev/null; exit 0`;
  return Object.fromEntries(
    Object.entries(WAIT_TIMEOUTS).map(([event, timeout]) => [
      event,
      { hooks: [{ type: "command", command, timeout }] },
    ]),
  );
}
