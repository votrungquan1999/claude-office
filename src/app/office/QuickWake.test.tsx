// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MacBlock } from "@/office/offline";
import { QuickWakeProvider, WakeAllButton } from "./QuickWake";

describe("Wake all", () => {
  afterEach(cleanup);

  it("leaves out sleepers on an offline or out-of-date Mac and sends at most 50 in one press", () => {
    // Given 60 sleepers on a Mac that takes orders, one on an offline Mac and one on an out-of-date Mac
    const keys = [
      "offline",
      "outdated",
      ...Array.from({ length: 60 }, (_, i) => `up-${i}`),
    ];
    const onWakeAll = vi.fn();
    render(
      <QuickWakeProvider
        value={{
          stateOf: (key) =>
            key === "offline"
              ? { block: MacBlock.Offline }
              : key === "outdated"
                ? { block: MacBlock.Outdated }
                : {},
          onWake: vi.fn(),
          onWakeAll,
        }}
      >
        <WakeAllButton sessionKeys={keys} />
      </QuickWakeProvider>,
    );

    // When the owner presses it
    fireEvent.click(screen.getByRole("button", { name: "Wake all (50)" }));

    // Then the 50 sent are all on the Mac that takes orders
    const [sent] = onWakeAll.mock.calls[0] as [string[]];
    expect(sent).toHaveLength(50);
    expect(sent.every((key) => key.startsWith("up-"))).toBe(true);
  });
});
