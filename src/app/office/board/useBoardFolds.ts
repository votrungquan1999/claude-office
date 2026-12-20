import { useEffect, useRef, useState } from "react";
import { hasArrival } from "../list/arrivals";
import { type BoardFolds, isSectionOpen } from "./boardFolds";

/** The owner's folds and the company they were made in. */
interface ViewFolds {
  viewedKey: string;
  folds: BoardFolds;
}

/**
 * Which company sections of the Needs you lane are open. Every company switch starts fresh: the viewed company open, the others folded.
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
  const [state, setState] = useState<ViewFolds>({ viewedKey, folds: {} });
  // Folds made while viewing another company do not apply here
  const folds = state.viewedKey === viewedKey ? state.folds : {};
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
      setState((current) => ({
        viewedKey,
        folds: {
          ...(current.viewedKey === viewedKey ? current.folds : {}),
          [viewedKey]: true,
        },
      }));
    }
    lastExisting.current = existingKeys;
  }, [signature, existingSignature, loaded]);

  /**
   * Opens or folds a company's section until the owner switches company.
   * @param companyKey - The section's company.
   */
  const toggle = (companyKey: string) =>
    setState((current) => {
      const own = current.viewedKey === viewedKey ? current.folds : {};
      return {
        viewedKey,
        folds: {
          ...own,
          [companyKey]: !isSectionOpen(own, companyKey, viewedKey),
        },
      };
    });

  return {
    isOpen: (companyKey: string) => isSectionOpen(folds, companyKey, viewedKey),
    toggle,
  };
}

export type BoardFoldState = ReturnType<typeof useBoardFolds>;
