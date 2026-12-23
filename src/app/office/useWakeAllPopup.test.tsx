// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SHOW_ALL } from "@/shared/tag-filter";
import {
  useWakeAllPopup,
  type WakeAllTarget,
  wakeAllOffer,
} from "./useWakeAllPopup";

const target = (company: string): WakeAllTarget => ({
  company,
  machine: "Air",
  keys: ["air:a1"],
});

describe("a company's Wake all in the palette", () => {
  it("counts and asks about at most 50 desks, and names the company's own Mac", () => {
    // Given 60 desks to wake in a company on the second Mac
    const keys = Array.from({ length: 60 }, (_, i) => `mini:s${i}`);
    const ask = vi.fn();
    const offer = wakeAllOffer({
      company: { name: "personal", machineId: "mini" },
      macs: [
        { machineId: "air", machineName: "Air" },
        { machineId: "mini", machineName: "Mini" },
      ],
      tags: { selection: SHOW_ALL, labels: new Map() },
      keys,
      ask,
    });

    // When it runs
    offer?.run();

    // Then the count and the pop-up hold the first 50
    expect(offer?.count).toBe(50);
    expect(ask).toHaveBeenCalledWith({
      company: "personal",
      machine: "Mini",
      narrowedBy: undefined,
      keys: keys.slice(0, 50),
    });
  });
});

describe("the Wake all pop-up's answer", () => {
  it("closes the pop-up that sent it", () => {
    const { result } = renderHook(() => useWakeAllPopup());
    act(() => result.current.show(target("personal")));
    const first = result.current.popup?.id ?? -1;

    act(() => result.current.close(first));

    expect(result.current.popup).toBeNull();
  });

  it("does not close a newer pop-up that opened while the answer was on its way", () => {
    // Given a pop-up that sent, was closed by Escape, and a new one opened meanwhile
    const { result } = renderHook(() => useWakeAllPopup());
    act(() => result.current.show(target("personal")));
    const first = result.current.popup?.id ?? -1;
    act(() => result.current.close(first));
    act(() => result.current.show(target("work")));

    // When the first one's answer arrives
    act(() => result.current.close(first));

    // Then the newer one is still open
    expect(result.current.popup?.target.company).toBe("work");
  });
});
