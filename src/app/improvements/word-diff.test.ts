import { describe, expect, it } from "vitest";
import { wordDiff } from "./word-diff";

describe("comparing the old and the new words of a change", () => {
  it("marks what was added and removed inside the words that stay", () => {
    expect(
      wordDiff(
        "Change only the files the request names; mention problems you notice instead of fixing them.",
        "Change only the files the request names; mention other problems instead of fixing them. Ask first.",
      ),
    ).toEqual([
      {
        kind: "same",
        text: "Change only the files the request names; mention ",
      },
      { kind: "added", text: "other " },
      { kind: "same", text: "problems " },
      { kind: "removed", text: "you notice " },
      { kind: "same", text: "instead of fixing them. " },
      { kind: "added", text: "Ask first." },
    ]);
  });

  it("joins replaced words that stand next to each other into one removed and one added piece", () => {
    expect(
      wordDiff(
        "Tell the owner what you did not check today.",
        "Tell the owner which facts you did not check today.",
      ),
    ).toEqual([
      { kind: "same", text: "Tell the owner " },
      { kind: "removed", text: "what " },
      { kind: "added", text: "which facts " },
      { kind: "same", text: "you did not check today." },
    ]);
  });

  it("keeps the space between the last word that stays and a removed end", () => {
    expect(
      wordDiff(
        "Fix the cause first, and ask when unsure.",
        "Fix the cause first,",
      ),
    ).toEqual([
      { kind: "same", text: "Fix the cause first, " },
      { kind: "removed", text: "and ask when unsure." },
    ]);
  });

  it("gives up on two texts that share too little", () => {
    expect(
      wordDiff(
        "Post what the owner dictated at its length and substance.",
        "A reviewed document keeps its words, and a new format changes only the format.",
      ),
    ).toBeUndefined();
  });
});
