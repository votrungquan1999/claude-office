import { spawn } from "node:child_process";
import { join } from "node:path";

const LEAD_PATH = join(process.cwd(), "leader-cli", "lead.mjs");

/** How long a `lead` command may run before the harness kills the child it started. */
const HANG_LIMIT_MS = 15_000;

export interface LeadResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the real `lead` command as a leader's session would: `HOME` pointing at a fake home, and the caller named by `CLAUDE_PID`.
 * The outer session's own `CLAUDE*` variables are removed first, so the command never mistakes the test runner for a caller.
 * @param home - The fake home folder.
 * @param args - The command's arguments.
 * @param env - Extra environment variables, such as `CLAUDE_PID`.
 * @param cwd - The folder the command runs in; the repo when absent.
 * @returns Exit code and output.
 */
export function runLead(
  home: string,
  args: string[],
  env: Record<string, string> = {},
  cwd?: string,
): Promise<LeadResult> {
  const clean = { ...process.env };
  for (const key of Object.keys(clean)) {
    if (key.startsWith("CLAUDE")) delete clean[key];
  }
  const child = spawn(process.execPath, [LEAD_PATH, ...args], {
    cwd,
    env: { ...clean, HOME: home, ...env },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return new Promise((resolve) => {
    // Kills only the child started here, so a hung command cannot outlive the test.
    const limit = setTimeout(() => child.kill("SIGKILL"), HANG_LIMIT_MS);
    child.on("close", (code) => {
      clearTimeout(limit);
      resolve({ code, stdout, stderr });
    });
  });
}
