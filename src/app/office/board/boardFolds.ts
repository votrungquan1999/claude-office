/** Which company sections of the Needs you lane the owner opened (true) or folded (false), by company key. */
export type BoardFolds = Readonly<Record<string, boolean>>;

/**
 * Whether a company's section is open: as the owner left it while viewing this company, else open for the viewed company and folded for the others.
 * @param folds - The owner's folds made while viewing this company.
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
