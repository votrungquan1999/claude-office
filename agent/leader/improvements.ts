import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { Db } from "mongodb";
import {
  type ImprovementContent,
  ImprovementDecision,
  type ImprovementDocument,
  ImprovementKind,
  ImprovementState,
  ownerAnswerSchema,
} from "../../src/shared/improvements";
import { writeFileAtomic } from "../config";
import { errorText } from "../helpers";
import { removeSecrets } from "./remove-secrets";

/** An item as the leader's list on this Mac holds it. */
interface ItemRow {
  id: string;
  kind: ImprovementKind;
  /** The item's `ImprovementContent` as JSON. */
  content: string;
  state: ImprovementState;
  note: string | null;
  created_at: number;
  decision: ImprovementDecision | null;
  comment: string | null;
  answered_at: number | null;
}

/** An item as the improving agent reads it. */
interface ItemFact extends ImprovementContent {
  state: ImprovementState;
  note: string | null;
  decision: ImprovementDecision | null;
  comment: string | null;
}

/**
 * Adds an item to the leader's list; the next look publishes it.
 * @param db - The list.
 * @param item - What it is and says, whether its change is made or why not, and when it was found.
 * @returns The item's id.
 */
export function addItem(
  db: DatabaseSync,
  item: {
    kind: ImprovementKind;
    content: ImprovementContent;
    state?: ImprovementState;
    note?: string;
    now: number;
  },
): string {
  const id = randomUUID();
  db.prepare(
    "INSERT INTO improvements (id, kind, content, state, note, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(
    id,
    item.kind,
    JSON.stringify(item.content),
    item.state ?? ImprovementState.Open,
    item.note ?? null,
    item.now,
  );
  return id;
}

/**
 * Replaces a text in a file on this Mac when it stands there exactly once.
 * @param change - The file, the text to find and the one to put in its place.
 * @returns Why the file was not changed; undefined when it was.
 */
export function replaceOnce(
  change: Pick<ImprovementContent, "file" | "oldText" | "newText">,
): string | undefined {
  const { file, oldText, newText = "" } = change;
  if (!file || !existsSync(file)) return "Its file is not on this Mac.";
  if (!oldText) return "It names no text to replace.";
  // One item that cannot be made must not stop the others.
  try {
    // A linked file is changed where it really is, so the link stays.
    const target = realpathSync(file);
    const parts = readFileSync(target, "utf8").split(oldText);
    if (parts.length === 1) return "The old text is not in the file.";
    if (parts.length > 2) {
      return `The old text stands in the file ${parts.length - 1} times.`;
    }
    writeFileAtomic(target, parts.join(newText), statSync(target).mode & 0o777);
    return undefined;
  } catch (error) {
    return `The file could not be changed: ${errorText(error)}`;
  }
}

/**
 * Makes the proposals the owner said yes to; one without a file stays as it is, and the next run gets the owner's answer.
 * @param db - The list.
 */
export function makeApproved(db: DatabaseSync): void {
  const approved = db
    .prepare(
      "SELECT id, content FROM improvements WHERE kind = ? AND state = ? AND decision = ? AND json_extract(content, '$.file') IS NOT NULL ORDER BY created_at, rowid",
    )
    .all(
      ImprovementKind.Proposal,
      ImprovementState.Open,
      ImprovementDecision.Yes,
    ) as unknown as ItemRow[];
  for (const { id, content } of approved) {
    const problem = replaceOnce(JSON.parse(content));
    db.prepare(
      "UPDATE improvements SET state = ?, note = ?, published = 0 WHERE id = ?",
    ).run(
      problem ? ImprovementState.NotMade : ImprovementState.Made,
      problem ?? null,
      id,
    );
  }
}

/**
 * Copies the owner's answers and comments from the office's database into the list; nothing else is read back.
 * @param db - The list.
 * @param cloud - The office's database.
 * @param machineId - This Mac.
 */
export async function takeAnswers(
  db: DatabaseSync,
  cloud: Db,
  machineId: string,
): Promise<void> {
  const answered = await cloud
    .collection<ImprovementDocument>("improvements")
    .find({ machineId, answeredAt: { $exists: true } })
    .toArray();
  const save = db.prepare(
    "UPDATE improvements SET decision = ?, comment = ?, answered_at = ? WHERE id = ?",
  );
  for (const item of answered) {
    const answer = ownerAnswerSchema.parse(item);
    save.run(
      answer.decision ?? null,
      answer.comment ?? null,
      answer.answeredAt.getTime(),
      item.itemId,
    );
  }
}

/**
 * Writes the items that are new or changed to the office's database, without passwords and keys of known shapes.
 * @param db - The list.
 * @param cloud - The office's database.
 * @param machineId - This Mac.
 */
export async function publishItems(
  db: DatabaseSync,
  cloud: Db,
  machineId: string,
): Promise<void> {
  const rows = db
    .prepare("SELECT * FROM improvements WHERE published = 0")
    .all() as unknown as ItemRow[];
  if (rows.length === 0) return;
  await cloud.collection<ImprovementDocument>("improvements").bulkWrite(
    rows.map((row) => ({
      updateOne: {
        filter: { machineId, itemId: row.id },
        update: {
          $set: {
            ...removeSecrets(JSON.parse(row.content) as ImprovementContent),
            kind: row.kind,
            state: row.state,
            note: removeSecrets(row.note),
            createdAt: new Date(row.created_at),
          },
        },
        upsert: true,
      },
    })),
  );
  const mark = db.prepare("UPDATE improvements SET published = 1 WHERE id = ?");
  for (const row of rows) mark.run(row.id);
}

/** What a run is told of an item. */
function factOf(row: ItemRow): ItemFact {
  const { state, note, decision, comment } = row;
  return { ...JSON.parse(row.content), state, note, decision, comment };
}

/**
 * The items the improving agent has to know; a clean-up list is not its work.
 * @param db - The list.
 * @returns The answered ones that no run was given yet, those that still wait for the owner, and a step that notes the answers as given.
 */
export function itemsForRun(db: DatabaseSync) {
  const select = (where: string) =>
    db
      .prepare(
        `SELECT * FROM improvements WHERE kind IN ('${ImprovementKind.Notes}', '${ImprovementKind.Proposal}') AND ${where} ORDER BY created_at, rowid`,
      )
      .all() as unknown as ItemRow[];
  const answered = select(
    "answered_at IS NOT NULL AND (given_at IS NULL OR given_at < answered_at)",
  );
  return {
    answered: answered.map(factOf),
    open: select(`state = '${ImprovementState.Open}' AND decision IS NULL`).map(
      factOf,
    ),
    /** Takes the list again, because a run lasts longer than one look keeps it open. */
    markGiven: (list: DatabaseSync) => {
      for (const { id, answered_at } of answered) {
        list
          .prepare("UPDATE improvements SET given_at = ? WHERE id = ?")
          .run(answered_at, id);
      }
    },
  };
}
