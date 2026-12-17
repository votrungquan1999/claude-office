import { describe, expect, it } from "vitest";
import { isSectionOpen, parseBoardFolds } from "./boardFolds";

describe("the remembered Needs you sections", () => {
  it("keeps each company the text holds as true or false and drops the rest, and holds nothing for unreadable text", () => {
    // Given stored text with one open company, one folded, one wrong type, and garbage
    const partial = parseBoardFolds('{"work":true,"home":false,"odd":"yes"}');
    const list = parseBoardFolds("[true]");
    const garbage = parseBoardFolds("{not json");

    // Then only the readable companies are kept, and the rest hold nothing
    expect(partial).toEqual({ work: true, home: false });
    expect(list).toEqual({});
    expect(garbage).toEqual({});
  });

  it("opens the viewed company and folds the others when nothing is remembered", () => {
    // Given nothing stored
    const folds = parseBoardFolds(null);

    // Then the viewed company is open and another one folded
    expect(isSectionOpen(folds, "personal", "personal")).toBe(true);
    expect(isSectionOpen(folds, "work", "personal")).toBe(false);
  });
});
