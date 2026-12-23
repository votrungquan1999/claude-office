import { useEffect, useRef, useState } from "react";

/** A row of the palette. */
const PALETTE_ROW_SELECTOR = '[data-press-guard="palette"] [role="option"]';

/** What must be open for a fresh Enter to begin a hold: the palette, or the Wake all pop-up it opens. */
const HOLD_SELECTOR = "[data-press-guard]";

/** A second press this soon after a click on a palette row, and this close to it, counts as the same click. */
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_PX = 10;

/** Where and when the owner last clicked a palette row. */
interface RowClick {
  x: number;
  y: number;
  at: number;
}

/**
 * Whether the Cmd+K search is open, the shortcut that opens it, and the guards that keep a held Enter or a double-click in it from pressing what it opens.
 * @param enabled - Whether the shortcut works on this screen.
 * @returns Whether the palette is open, and how to open and close it.
 */
export function useSearchPalette(enabled: boolean) {
  const [open, setOpen] = useState(false);
  // What had the focus before the palette, so closing gives it back
  const openedFrom = useRef<Element | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k")
        return;
      event.preventDefault();
      // Another dialog is in the way; stacking the palette over it would trap the owner
      if (document.querySelector('[aria-modal="true"]')) return;
      openedFrom.current = document.activeElement;
      setOpen(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
  // True from an Enter pressed while the palette or the Wake all pop-up is open until the key is released, so a hold begun there stays ignored after they close
  const enterHeld = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    // Capture on the document so the page behind the palette never sees a repeat: it would press the button that regains focus, close Settings or type into the Hire form
    const onEnterDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter") return;
      if (!event.repeat) {
        // Wherever the focus is: a click on the palette's footer or the pop-up's text leaves it on the page.
        // With neither open, a fresh Enter ends a hold whose release was missed
        enterHeld.current = document.querySelector(HOLD_SELECTOR) !== null;
        return;
      }
      // While either is open every repeat is ignored, also one whose key went down before they opened
      if (!enterHeld.current && document.querySelector(HOLD_SELECTOR) === null)
        return;
      // Without preventDefault the browser still clicks the focused button or types a line
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const release = () => {
      enterHeld.current = false;
    };
    const onEnterUp = (event: KeyboardEvent) => {
      if (event.key === "Enter") release();
    };
    document.addEventListener("keydown", onEnterDown, true);
    document.addEventListener("keyup", onEnterUp, true);
    window.addEventListener("blur", release);
    return () => {
      document.removeEventListener("keydown", onEnterDown, true);
      document.removeEventListener("keyup", onEnterUp, true);
      window.removeEventListener("blur", release);
    };
  }, [enabled]);
  // The row is gone after its click, so only its place and time are kept
  const rowClick = useRef<RowClick | null>(null);
  useEffect(() => {
    if (!enabled) return;
    // Capture on the document so a double-click's second press never reaches what the first one opened, such as the scrim that closes Settings
    const onPress = (event: MouseEvent) => {
      // A click made by the keyboard has no place
      if (event.type === "click" && event.detail === 0) return;
      const last = rowClick.current;
      if (
        last &&
        event.timeStamp - last.at <= DOUBLE_CLICK_MS &&
        Math.hypot(event.clientX - last.x, event.clientY - last.y) <=
          DOUBLE_CLICK_PX
      ) {
        event.stopImmediatePropagation();
        // The browser's own mousedown would take the focus from what the first click opened, such as the Hire form's message box
        if (event.type !== "pointerdown") event.preventDefault();
        return;
      }
      if (
        event.type === "click" &&
        event.target instanceof Element &&
        event.target.closest(PALETTE_ROW_SELECTOR)
      ) {
        rowClick.current = {
          x: event.clientX,
          y: event.clientY,
          at: event.timeStamp,
        };
      }
    };
    const types = ["pointerdown", "mousedown", "click"] as const;
    for (const type of types) document.addEventListener(type, onPress, true);
    return () => {
      for (const type of types)
        document.removeEventListener(type, onPress, true);
    };
  }, [enabled]);
  return {
    open: enabled && open,
    openPalette: () => {
      openedFrom.current = document.activeElement;
      setOpen(true);
    },
    closePalette: () => {
      setOpen(false);
      if (openedFrom.current instanceof HTMLElement) openedFrom.current.focus();
    },
  };
}
