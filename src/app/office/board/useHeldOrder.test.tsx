// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useHeldOrder } from "./useHeldOrder";

describe("a lane that holds its order", () => {
  it("keeps the order it had when the hold began while the board's order changes", () => {
    // Given a lane showing a, b, c that the pointer has just entered
    const { result, rerender } = renderHook(
      ({ keys, held }) => useHeldOrder(keys, held),
      { initialProps: { keys: ["a", "b", "c"], held: false } },
    );
    rerender({ keys: ["a", "b", "c"], held: true });

    // When the board's order changes to c, b, a
    rerender({ keys: ["c", "b", "a"], held: true });

    // Then the lane still shows a, b, c
    expect(result.current).toEqual(["a", "b", "c"]);
  });

  it("shows the board's order again once the hold ends", () => {
    // Given a held lane whose board order changed underneath it
    const { result, rerender } = renderHook(
      ({ keys, held }) => useHeldOrder(keys, held),
      { initialProps: { keys: ["a", "b", "c"], held: true } },
    );
    rerender({ keys: ["c", "b", "a"], held: true });

    // When the hold ends
    rerender({ keys: ["c", "b", "a"], held: false });

    // Then the lane catches up
    expect(result.current).toEqual(["c", "b", "a"]);
  });

  it("drops a desk that left the lane at once and puts a desk that joined at the bottom", () => {
    // Given a held lane showing a, b, c
    const { result, rerender } = renderHook(
      ({ keys, held }) => useHeldOrder(keys, held),
      { initialProps: { keys: ["a", "b", "c"], held: true } },
    );

    // When b leaves and d joins, the board wanting d first
    rerender({ keys: ["d", "c", "a"], held: true });

    // Then b is gone and d is last
    expect(result.current).toEqual(["a", "c", "d"]);
  });
});
