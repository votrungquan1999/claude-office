// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionDto } from "@/shared/session";
import { WakeAllPopup } from "../WakeAllPopup";
import { SearchPalette } from "./SearchPalette";
import { useSearchPalette } from "./useSearchPalette";

const ledger: SessionDto = {
  machineId: "m1",
  machineName: "Mac",
  sessionId: "a",
  cwd: "/Users/q/personal/a",
  deskName: "Ledger",
  state: "idle",
  startedAt: "2026-11-14T00:00:00.000Z",
  changedAt: "2026-11-14T00:00:00.000Z",
};

/**
 * Opens the real palette with one employee found, beside the hook that guards it.
 * @returns The search box, and the spy told which employee to show.
 */
function openPalette() {
  // No earlier departures on the server
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ sessions: [] }),
  );
  const onShow = vi.fn();
  renderHook(() => useSearchPalette(true));
  render(
    <SearchPalette
      sessions={[ledger]}
      dayStart="2026-11-14T00:00:00.000Z"
      companyNameOf={() => "personal"}
      offlineMachineIds={new Set()}
      onShow={onShow}
      onClose={() => {}}
    />,
  );
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "ledger" } });
  return { input, onShow };
}

/**
 * Presses Enter on a button as a browser does: the key clicks it unless the page prevents that.
 * @param button - The focused button.
 * @param repeat - Whether the key is being held.
 */
function pressEnter(button: HTMLElement, repeat: boolean) {
  if (fireEvent.keyDown(button, { key: "Enter", repeat }))
    fireEvent.click(button);
}

describe("the guards against accidental presses", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("ignores a repeated Enter while the palette is open", () => {
    const { input, onShow } = openPalette();

    // One repeat only: a second could hide a missing guard by undoing the first
    fireEvent.keyDown(input, { key: "Enter", repeat: true });
    expect(onShow).not.toHaveBeenCalled();

    // A fresh Enter still shows the employee
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it("ignores a repeated Enter while the Wake all pop-up is open", () => {
    // Given a pop-up old enough to accept presses
    vi.useFakeTimers();
    const onWakeAll = vi.fn(() => new Promise<void>(() => {}));
    renderHook(() => useSearchPalette(true));
    render(
      <WakeAllPopup
        target={{ company: "personal", machine: "Mac", keys: ["m1:a"] }}
        stillWakeable={(keys) => keys}
        onWakeAll={onWakeAll}
        onClose={() => {}}
      />,
    );
    act(() => vi.advanceTimersByTime(600));
    const wake = screen.getByRole("button", { name: "Wake" });

    pressEnter(wake, true);
    expect(onWakeAll).not.toHaveBeenCalled();

    // A fresh Enter still wakes
    pressEnter(wake, false);
    expect(onWakeAll).toHaveBeenCalledTimes(1);
  });

  it("ignores the second press of a double-click on a palette row", () => {
    // Given a button on the page behind the palette
    openPalette();
    const behind = vi.fn();
    render(
      <button type="button" onClick={behind}>
        Behind
      </button>,
    );
    const button = screen.getByRole("button", { name: "Behind" });
    const place = { detail: 1, clientX: 40, clientY: 40 };

    // When a row is clicked and the second click lands on that button
    fireEvent.click(screen.getByRole("option"), place);
    fireEvent.click(button, place);

    // Then the button is not pressed, while a click elsewhere on it works
    expect(behind).not.toHaveBeenCalled();
    fireEvent.click(button, { ...place, clientX: 90 });
    expect(behind).toHaveBeenCalledTimes(1);
  });
});
