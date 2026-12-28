import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { listFolder, openList } from "../../leader-cli/db.mjs";
import {
  cleanupFileSchema,
  ImprovementKind,
} from "../../src/shared/improvements";
import { addItem } from "./improvements";

/** Loads a prepared clean-up list into the leader's list, for the owner to answer on the improvements page; no rule file is read or changed. */
function main(): void {
  const file = process.argv[2];
  if (!file) throw new Error("Usage: npm run cleanup-list -- <list file>");
  const { lines, ...list } = cleanupFileSchema.parse(
    JSON.parse(readFileSync(file, "utf8")),
  );
  const db = openList(listFolder(homedir()));
  if (!db) throw new Error("There is no leader list on this Mac.");
  const now = Date.now();
  db.exec("BEGIN IMMEDIATE");
  const listId = addItem(db, {
    kind: ImprovementKind.Cleanup,
    content: {
      title: "Rules clean-up",
      cause: "Every session loads these rules.",
      list,
    },
    now,
  });
  for (const [place, line] of lines.entries()) {
    const { title, why, oldText, newText, ...rest } = line;
    addItem(db, {
      kind: ImprovementKind.CleanupLine,
      content: {
        title,
        cause: why,
        oldText,
        newText: newText ?? undefined,
        line: { ...rest, listId, place },
      },
      now,
    });
  }
  db.exec("COMMIT");
  db.close();
  console.log(
    `Loaded ${lines.length} lines; the office shows them on its Improvements page within 5 minutes.`,
  );
}

main();
