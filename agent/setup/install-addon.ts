import { lstatSync, mkdirSync, readlinkSync, symlinkSync } from "node:fs";
import { join } from "node:path";

/** What happened to the add-on's link. */
type AddonResult = "created" | "unchanged" | "left";

/**
 * Installs the add-on that compacts a conversation for its leader: Claude Code loads a plugin folder it finds under `~/.claude/skills` in every session by itself.
 * @param options - The home folder and where to print.
 * @returns "left" when something else stands at the link's place; it is never touched.
 */
export function installAddon(options: {
  home: string;
  print: (line: string) => void;
}): AddonResult {
  const { home, print } = options;
  // Through the link of installHooks, so moving the checkout or pulling a new version needs nothing here.
  const target = join(home, ".claude", "claude-office", "office-addon");
  const link = join(home, ".claude", "skills", "office-leader");
  const existing = lstatSync(link, { throwIfNoEntry: false });
  if (!existing) {
    mkdirSync(join(home, ".claude", "skills"), { recursive: true });
    symlinkSync(target, link);
    print("Add-on ~/.claude/skills/office-leader: created");
    return "created";
  }
  if (existing.isSymbolicLink() && readlinkSync(link) === target) {
    print("Add-on ~/.claude/skills/office-leader: unchanged");
    return "unchanged";
  }
  print(
    `Add-on: not installed, because something else is at ${link} and was left as it is; move it away and run setup again. Without the add-on a leader cannot compact its employees.`,
  );
  return "left";
}
