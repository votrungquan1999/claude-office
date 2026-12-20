import { describe, expect, it } from "vitest";
import { isSectionOpen } from "./boardFolds";

describe("the Needs you sections' default folds", () => {
  it("opens the viewed company and folds the others until the owner changes one", () => {
    // Then with no folds the viewed company is open and another one folded
    expect(isSectionOpen({}, "personal", "personal")).toBe(true);
    expect(isSectionOpen({}, "work", "personal")).toBe(false);

    // And a fold the owner made wins over the default
    expect(isSectionOpen({ work: true }, "work", "personal")).toBe(true);
    expect(isSectionOpen({ personal: false }, "personal", "personal")).toBe(
      false,
    );
  });
});
