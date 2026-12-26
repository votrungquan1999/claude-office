import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { officeDir } from "../config";

/** A conversation's mark may be a moment older than its registry entry. */
const MARK_MS = 60_000;

/** A request or a result waits this long for a leader that listens. */
const NEWS_MS = 24 * 3_600_000;

/**
 * Removes what the add-on left for conversations that ended; a woken one makes its mark again.
 * @param home - The user's home folder.
 * @param running - The conversations that run now.
 * @param now - Epoch milliseconds.
 */
export function cleanAddonFiles(
  home: string,
  running: ReadonlySet<string>,
  now: number,
): void {
  const dir = join(officeDir(home), "addon");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    // No conversation on this Mac has the add-on yet.
    return;
  }
  for (const name of names) {
    if (running.has(name.replace(/\.\w+$/, ""))) continue;
    const file = join(dir, name);
    const at = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    const keepMs = name.endsWith(".loaded") ? MARK_MS : NEWS_MS;
    if (at !== undefined && now - at > keepMs) rmSync(file, { force: true });
  }
}
