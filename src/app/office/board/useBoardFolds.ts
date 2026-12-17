import { useEffect, useRef, useState } from "react";
import { hasArrival } from "../list/arrivals";
import {
  type BoardFolds,
  isSectionOpen,
  readBoardFolds,
  storeBoardFolds,
} from "./boardFolds";

/**
 * Which company sections of the Needs you lane are open, remembered on this device.
 * @param viewedKey - The company being viewed.
 * @param ownKeys - The keys of the viewed company's desks in the Needs you lane.
 * @param existingKeys - The keys of every desk that needs the owner anywhere, in the lane or not (another company, an offline Mac, asleep).
 * @param loaded - Whether the first answer is in; before it the sets are empty and no key is an arrival.
 * @returns Whether a section is open and the way to fold or open it.
 */
export function useBoardFolds(
  viewedKey: string,
  ownKeys: ReadonlySet<string>,
  existingKeys: ReadonlySet<string>,
  loaded: boolean,
) {
  const [folds, setFolds] = useState<BoardFolds>(readBoardFolds);
  const lastExisting = useRef<ReadonlySet<string> | null>(null);
  // The sets change identity on every render, so the effect watches their content
  const signature = [...ownKeys].sort().join("|");
  const existingSignature = [...existingKeys].sort().join("|");

  // biome-ignore lint/correctness/useExhaustiveDependencies: the signatures stand for the sets' content
  useEffect(() => {
    if (!loaded) return;
    // The first look records what is there; a desk already waiting elsewhere (offline Mac, the company switched from) is no arrival
    // Only the viewed company's section reopens; other companies' sections never open on their own
    if (hasArrival(lastExisting.current, ownKeys)) {
      setFolds((current) => {
        const next = { ...current, [viewedKey]: true };
        storeBoardFolds(next);
        return next;
      });
    }
    lastExisting.current = existingKeys;
  }, [signature, existingSignature, loaded]);

  /**
   * Opens or folds a company's section and remembers it.
   * @param companyKey - The section's company.
   */
  const toggle = (companyKey: string) =>
    setFolds((current) => {
      const next = {
        ...current,
        [companyKey]: !isSectionOpen(current, companyKey, viewedKey),
      };
      storeBoardFolds(next);
      return next;
    });

  return {
    isOpen: (companyKey: string) => isSectionOpen(folds, companyKey, viewedKey),
    toggle,
  };
}

export type BoardFoldState = ReturnType<typeof useBoardFolds>;
