import { type HTMLAttributes, useState } from "react";

/**
 * Tells whether the pointer or keyboard focus is inside a lane, so the lane can hold its order.
 * @returns Whether the lane is held, and the handlers to spread on the lane.
 */
export function useLaneHold(): {
  held: boolean;
  laneProps: HTMLAttributes<HTMLElement>;
} {
  const [pointerIn, setPointerIn] = useState(false);
  const [focusIn, setFocusIn] = useState(false);
  return {
    held: pointerIn || focusIn,
    laneProps: {
      onPointerEnter: () => setPointerIn(true),
      onPointerLeave: () => setPointerIn(false),
      onFocus: () => setFocusIn(true),
      // Focus moving between two rows of the lane is not leaving it
      onBlur: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setFocusIn(false);
      },
    },
  };
}
