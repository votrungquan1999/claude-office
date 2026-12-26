import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

/** Where `claude` usually lives when the agent's own PATH is short (a login job). */
const FALLBACK_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];

/**
 * Finds the claude binary a window should run.
 * @param home - The user's home folder.
 * @returns An executable path, or undefined when claude is not installed where the agent can see.
 */
export function findClaude(home: string): string | undefined {
  const dirs = [
    ...(process.env.PATH ?? "").split(delimiter),
    ...FALLBACK_BIN_DIRS,
    join(home, ".local", "bin"),
  ];
  for (const dir of dirs) {
    const candidate = join(dir, "claude");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}
