// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useHeldOrder } from "./useHeldOrder";
import { useLaneHold } from "./useLaneHold";

function Lane({ keys }: { keys: string[] }) {
  const { held, laneProps } = useLaneHold();
  const shown = useHeldOrder(keys, held);
  return (
    <section data-testid="lane" {...laneProps}>
      {shown.map((key) => (
        <button type="button" key={key}>
          {key}
        </button>
      ))}
      <p>outside</p>
    </section>
  );
}

const order = () =>
  screen.getAllByRole("button").map((button) => button.textContent);

describe("a lane held by the pointer or focus", () => {
  afterEach(cleanup);

  it("keeps its order while the pointer is inside and catches up when it leaves", () => {
    // Given a lane the pointer is inside
    const { rerender } = render(<Lane keys={["a", "b"]} />);
    fireEvent.pointerEnter(screen.getByTestId("lane"));

    // When the board's order changes
    rerender(<Lane keys={["b", "a"]} />);

    // Then the lane holds, and catches up once the pointer leaves
    expect(order()).toEqual(["a", "b"]);
    fireEvent.pointerLeave(screen.getByTestId("lane"));
    expect(order()).toEqual(["b", "a"]);
  });

  it("keeps its order while focus is inside, also after the pointer has left, and catches up when focus leaves", () => {
    // Given a lane with a row focused and the pointer outside
    const { rerender } = render(<Lane keys={["a", "b"]} />);
    fireEvent.pointerEnter(screen.getByTestId("lane"));
    fireEvent.pointerLeave(screen.getByTestId("lane"));
    act(() => screen.getByRole("button", { name: "a" }).focus());

    // When the board's order changes
    rerender(<Lane keys={["b", "a"]} />);

    // Then the lane still holds, also while focus moves to another row, and catches up once focus leaves it
    expect(order()).toEqual(["a", "b"]);
    // Focus leaving a row for another row of the lane, as its own event
    fireEvent.focusOut(screen.getByRole("button", { name: "a" }), {
      relatedTarget: screen.getByRole("button", { name: "b" }),
    });
    expect(order()).toEqual(["a", "b"]);
    act(() => screen.getByRole("button", { name: "b" }).focus());
    act(() => screen.getByRole("button", { name: "b" }).blur());
    expect(order()).toEqual(["b", "a"]);
  });
});
