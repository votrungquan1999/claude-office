import { getDb } from "@/db/mongo";
import {
  type ImprovementDocument,
  ImprovementKind,
} from "@/shared/improvements";

/**
 * Reads the items that the Macs published, newest first.
 * @param kinds - Which kinds.
 * @returns The items, without the database's own id.
 */
export async function readImprovements(
  kinds: ImprovementKind[],
): Promise<ImprovementDocument[]> {
  return (await getDb())
    .collection<ImprovementDocument>("improvements")
    .find({ kind: { $in: kinds } }, { projection: { _id: 0 } })
    .sort({ createdAt: -1, machineId: 1, itemId: 1 })
    .toArray();
}

/**
 * Finds the clean-up list that the pages show: the newest one.
 * @returns The list, or undefined when none was loaded.
 */
export async function readCleanup(): Promise<ImprovementDocument | undefined> {
  return (await readImprovements([ImprovementKind.Cleanup])).at(0);
}
