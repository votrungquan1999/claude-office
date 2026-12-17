import { z } from "zod";

/** Which company sections of the Needs you lane the owner opened (true) or folded (false), by company key. */
export type BoardFolds = Readonly<Record<string, boolean>>;

const BOARD_FOLDS_STORAGE_KEY = "claude-office.board-folds";

// A company whose value is not true or false is dropped, so it takes its default
const foldsSchema = z
  .record(z.string(), z.unknown())
  .transform((entries) =>
    Object.fromEntries(
      Object.entries(entries).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    ),
  );

/**
 * Reads the stored section folds.
 * @param raw - The stored text, or null when nothing is stored.
 * @returns The folds the text holds readably; none for unreadable text.
 */
export function parseBoardFolds(raw: string | null): BoardFolds {
  if (raw === null) return {};
  // Storage text can be anything the browser kept
  try {
    const folds = foldsSchema.safeParse(JSON.parse(raw));
    return folds.success ? folds.data : {};
  } catch {
    return {};
  }
}

/**
 * The folds remembered in this browser.
 * @returns The folds; none when storage is unavailable.
 */
export function readBoardFolds(): BoardFolds {
  try {
    return parseBoardFolds(
      window.localStorage.getItem(BOARD_FOLDS_STORAGE_KEY),
    );
  } catch {
    return {};
  }
}

/**
 * Remembers the folds in this browser.
 * @param folds - Which sections are open.
 */
export function storeBoardFolds(folds: BoardFolds): void {
  try {
    window.localStorage.setItem(BOARD_FOLDS_STORAGE_KEY, JSON.stringify(folds));
  } catch {
    // The fold still works for this visit.
  }
}

/**
 * Whether a company's section is open: as the owner left it, else open for the viewed company and folded for the others.
 * @param folds - The remembered folds.
 * @param companyKey - The section's company.
 * @param viewedKey - The company being viewed.
 * @returns True when the section shows its rows.
 */
export function isSectionOpen(
  folds: BoardFolds,
  companyKey: string,
  viewedKey: string,
): boolean {
  return folds[companyKey] ?? companyKey === viewedKey;
}
