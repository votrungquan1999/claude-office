// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useBoardFolds } from "./useBoardFolds";

// Folds are remembered in localStorage, which jsdom keeps across tests in a file
beforeEach(() => window.localStorage?.clear());

const keys = (...list: string[]) => new Set(list);

interface Lane {
  viewed: string;
  own: Set<string>;
  existing: Set<string>;
}

/** A loaded board viewing personal, whose own section the owner folded; work starts folded. */
function foldedBoard(own: Set<string>, existing: Set<string>) {
  const hook = renderHook(
    (props: Lane) =>
      useBoardFolds(props.viewed, props.own, props.existing, true),
    { initialProps: { viewed: "personal", own, existing } as Lane },
  );
  act(() => hook.result.current.toggle("personal"));
  expect(hook.result.current.isOpen("personal")).toBe(false);
  expect(hook.result.current.isOpen("work")).toBe(false);
  return hook;
}

describe("reopening the viewed company's section for an arrival", () => {
  it("reopens it when a desk that was not waiting on the owner starts to", () => {
    const { result, rerender } = foldedBoard(keys("a"), keys("a"));

    rerender({
      viewed: "personal",
      own: keys("a", "b"),
      existing: keys("a", "b"),
    });

    expect(result.current.isOpen("personal")).toBe(true);
  });

  it("never reopens another company's section for an arrival there", () => {
    // Given work's desk x waiting and its section folded
    const { result, rerender } = foldedBoard(keys("a"), keys("a", "x"));

    // When another desk of work starts to wait on the owner
    rerender({
      viewed: "personal",
      own: keys("a"),
      existing: keys("a", "x", "y"),
    });

    // Then both sections stay folded
    expect(result.current.isOpen("work")).toBe(false);
    expect(result.current.isOpen("personal")).toBe(false);
  });

  it("does not count a desk that was already waiting elsewhere, such as on an offline Mac or in the company switched to, as an arrival", () => {
    // Given b waits on the owner but is not in the lane
    const { result, rerender } = foldedBoard(keys("a"), keys("a", "b"));

    // When b joins the lane
    rerender({
      viewed: "personal",
      own: keys("a", "b"),
      existing: keys("a", "b"),
    });

    // Then the section stays folded
    expect(result.current.isOpen("personal")).toBe(false);
  });
});
