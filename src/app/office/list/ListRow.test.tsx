// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionDto } from "@/shared/session";
import { ListRow } from "./ListRow";

function show(session: SessionDto) {
  render(
    <ListRow
      session={session}
      draggable={false}
      isNew={false}
      selected={false}
      revealToken={null}
      offline={false}
      tagLabels={new Map()}
      serverOffsetMs={0}
      onSelect={vi.fn()}
      onMoveToIdle={vi.fn()}
      onRequestRename={vi.fn()}
    />,
  );
}

describe("a list row's time", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("says how long ago a Working desk was last active, and keeps time in state for an Idle desk", () => {
    // Given a Working desk that last did something 8 s ago
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-09T10:00:00Z"));
    const base: SessionDto = {
      machineId: "m1",
      machineName: "Mac",
      sessionId: "s1",
      cwd: "/work/app",
      state: "working",
      startedAt: "2026-11-09T09:00:00Z",
      changedAt: "2026-11-09T09:00:00Z",
      stateSince: "2026-11-09T09:55:00Z",
      activityAt: "2026-11-09T09:59:52Z",
    };
    show(base);

    // Then the row's status line says so
    expect(screen.getByTestId("list-row-status").textContent).toBe(
      "Working · active 8s ago · working…",
    );
    cleanup();

    // And an Idle desk keeps its time in state
    show({ ...base, state: "idle" });
    expect(screen.getByTestId("list-row-status").textContent).toBe(
      "Idle · 5m 00s",
    );
  });
});
