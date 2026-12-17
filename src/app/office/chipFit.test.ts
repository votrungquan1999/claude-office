import { describe, expect, it } from "vitest";
import { fitTwoLines } from "./chipFit";

// Lines 100 wide, chips 30 wide with a 5 gap: three chips per line (30 + 5 + 30 + 5 + 30 = 100)
const chips = (count: number) => Array.from({ length: count }, () => 30);

describe("folding the chip bar to two lines", () => {
  it("shows every chip when they fit in two lines", () => {
    const fit = fitTwoLines({
      widths: chips(6),
      gap: 5,
      lineWidth: 100,
      moreWidth: 30,
      keep: null,
    });

    expect(fit).toEqual({ shown: [0, 1, 2, 3, 4, 5], hidden: 0 });
  });

  it("gives the last slot of the second line to the more chip when chips do not fit", () => {
    const fit = fitTwoLines({
      widths: chips(9),
      gap: 5,
      lineWidth: 100,
      moreWidth: 30,
      keep: null,
    });

    // Then five chips show and the more chip takes the sixth place for the other four
    expect(fit).toEqual({ shown: [0, 1, 2, 3, 4], hidden: 4 });
  });

  it("drops more chips from the end when the more chip is wider than one", () => {
    const fit = fitTwoLines({
      widths: chips(9),
      gap: 5,
      lineWidth: 100,
      moreWidth: 60,
      keep: null,
    });

    expect(fit).toEqual({ shown: [0, 1, 2, 3], hidden: 5 });
  });

  it("keeps the picked chip in the last place before the more chip when it would hide", () => {
    const fit = fitTwoLines({
      widths: chips(9),
      gap: 5,
      lineWidth: 100,
      moreWidth: 30,
      keep: 7,
    });

    expect(fit).toEqual({ shown: [0, 1, 2, 3, 7], hidden: 4 });
  });

  it("puts a chip wider than a line on a line of its own", () => {
    const fit = fitTwoLines({
      widths: [30, 120, 30, 30],
      gap: 5,
      lineWidth: 100,
      moreWidth: 30,
      keep: null,
    });

    // All on line one, the wide chip fills line two, so the more chip needs a third line and the wide chip hides
    expect(fit).toEqual({ shown: [0], hidden: 3 });
  });
});
