import { type HTMLAttributes, useEffect, useRef, useState } from "react";

/**
 * Tells whether a pointer, keyboard focus or a finger is inside a lane, so the lane can hold its order.
 * @returns Whether the lane is held, and the handlers to spread on the lane.
 */
export function useLaneHold(): {
  held: boolean;
  laneProps: HTMLAttributes<HTMLElement>;
} {
  const [pointerIn, setPointerIn] = useState(false);
  const [focusIn, setFocusIn] = useState(false);
  const [touching, setTouching] = useState(false);
  const lane = useRef<HTMLElement | null>(null);
  // Where the finger went down, which a hold-driven row removal can detach
  const touched = useRef<Node | null>(null);
  const stopListening = useRef<(() => void) | null>(null);

  const lift = () => {
    stopListening.current?.();
    stopListening.current = null;
    touched.current = null;
    setTouching(false);
  };

  // A removed row gets no blur and no touchend that reaches the lane, so the hold re-reads what is still there
  useEffect(() => {
    if (focusIn && !lane.current?.contains(document.activeElement))
      setFocusIn(false);
    if (touching && !touched.current?.isConnected) lift();
  });
  useEffect(() => () => stopListening.current?.(), []);

  return {
    held: pointerIn || focusIn || touching,
    laneProps: {
      // A touch scroll ends the pointer events while the finger is still down, so touch events own touch
      onPointerEnter: (event) => {
        if (event.pointerType !== "touch") setPointerIn(true);
      },
      onPointerLeave: (event) => {
        if (event.pointerType !== "touch") setPointerIn(false);
      },
      onFocus: (event) => {
        lane.current = event.currentTarget;
        setFocusIn(true);
      },
      // Focus moving between two rows of the lane is not leaving it
      onBlur: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setFocusIn(false);
      },
      onTouchStart: (event) => {
        lane.current = event.currentTarget;
        const target = event.target as Node;
        touched.current = target;
        setTouching(true);
        // The touch's own end goes to the row it began on, even once that row left the page
        stopListening.current?.();
        const end = (touchEvent: Event) => {
          if ((touchEvent as TouchEvent).touches.length === 0) lift();
        };
        target.addEventListener("touchend", end);
        target.addEventListener("touchcancel", end);
        stopListening.current = () => {
          target.removeEventListener("touchend", end);
          target.removeEventListener("touchcancel", end);
        };
      },
    },
  };
}
