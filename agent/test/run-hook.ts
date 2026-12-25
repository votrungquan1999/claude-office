import { spawn } from "node:child_process";
import { join } from "node:path";

const HOOK_PATH = join(process.cwd(), "hooks", "claude-office-hook.mjs");

/** How long a hook may run before the harness kills the child it started and reports a hang. */
const HANG_LIMIT_MS = 5000;

export interface HookResult {
  code: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  wallMs: number;
}

export interface RunningHook {
  /** Sends stdin (left open when started with `holdStdin`) and resolves when the process closes. */
  finish(): Promise<HookResult>;
  /** Signals the child started here, as Claude Code does when a hook times out. */
  kill(signal?: NodeJS.Signals): void;
  /** What the hook has printed so far. */
  stdoutSoFar(): string;
  /** Resolves when the process closes, whether or not `finish()` was called. */
  exited: Promise<HookResult>;
  /** The child's pid. */
  pid: number;
}

export interface StartHookOptions {
  holdStdin?: boolean;
  /** Another script than the office hook; the outer session's `CLAUDE*` variables are then removed too. */
  script?: string;
  /** Extra arguments after the script, as in the settings command. */
  scriptArgs?: string[];
  /** A whole shell command run through `sh -c` instead of a script, as Claude Code runs a settings entry. */
  command?: string;
  /** The shell that runs `command`, by full path when the environment has no usable PATH. */
  shell?: string;
  /** Hang limit; `Infinity` for a question the test ends itself. */
  hangLimitMs?: number;
}

/**
 * Starts the real hook script as Claude Code would: JSON on stdin, `HOME` pointing at a fake home.
 * @param home - The fake home folder.
 * @param payload - An event object, or a raw string for malformed input.
 * @param env - Extra environment variables.
 * @returns A handle whose `finish()` closes stdin and waits for the process.
 */
export function startHook(
  home: string,
  payload: object | string,
  env: Record<string, string> = {},
  {
    holdStdin = false,
    script,
    scriptArgs = [],
    command,
    shell = "sh",
    hangLimitMs = HANG_LIMIT_MS,
  }: StartHookOptions = {},
): RunningHook {
  const startedAt = Date.now();
  // Tests run inside a Claude Code session with Remote Control must not hand its id to the hook
  const { CLAUDE_CODE_BRIDGE_SESSION_ID: _outer, ...outerEnv } = process.env;
  // Another script must never see the outer session's own pid or conversation id.
  if (script !== undefined || command !== undefined) {
    for (const key of Object.keys(outerEnv)) {
      if (key.startsWith("CLAUDE")) delete outerEnv[key];
    }
  }
  const [program, args] =
    command === undefined
      ? [process.execPath, [script ?? HOOK_PATH, ...scriptArgs]]
      : [shell, ["-c", command]];
  const child = spawn(program, args, {
    env: { ...outerEnv, HOME: home, ...env },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  // Resolve on "close", not "exit": Claude Code reads the pipes to EOF, so a held pipe is a hang.
  let timedOut = false;
  const closed = new Promise<HookResult>((resolve) => {
    // Kills only the child started here, so a hung hook cannot outlive the test.
    const limit = Number.isFinite(hangLimitMs)
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, hangLimitMs)
      : undefined;
    child.on("close", (code) => {
      clearTimeout(limit);
      resolve({
        code,
        timedOut,
        stdout,
        stderr,
        wallMs: Date.now() - startedAt,
      });
    });
  });
  child.stdin.on("error", () => {});
  return {
    kill: (signal = "SIGKILL") => {
      child.kill(signal);
    },
    stdoutSoFar: () => stdout,
    exited: closed,
    pid: child.pid ?? 0,
    finish() {
      if (holdStdin) return closed;
      child.stdin.end(
        typeof payload === "string" ? payload : JSON.stringify(payload),
      );
      return closed;
    },
  };
}

/**
 * Runs the hook to completion for one event.
 * @param home - The fake home folder.
 * @param payload - An event object, or a raw string.
 * @returns Exit code, output and wall time.
 */
export function runHook(
  home: string,
  payload: object | string,
  env: Record<string, string> = {},
  options: StartHookOptions = {},
): Promise<HookResult> {
  return startHook(home, payload, env, options).finish();
}

/** Lets a hook that was started earlier finish booting, so its `hookTs` is older than the next one's. */
export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
