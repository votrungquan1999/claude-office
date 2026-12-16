import { useRef } from "react";

/**
 * Keeps a lane's order steady while the owner is reaching for a row.
 * @param keys - The lane's keys in the order the board wants now.
 * @param held - Whether the order should stay as it was when the hold began.
 * @returns The keys to show.
 */
export function useHeldOrder(keys: readonly string[], held: boolean): string[] {
  const shown = useRef<string[] | null>(null);
  if (!held) {
    shown.current = null;
    return [...keys];
  }
  const now = new Set(keys);
  const kept = (shown.current ?? []).filter((key) => now.has(key));
  const known = new Set(kept);
  // A joiner goes last, so no row moves under the pointer
  shown.current = [...kept, ...keys.filter((key) => !known.has(key))];
  return [...shown.current];
}
