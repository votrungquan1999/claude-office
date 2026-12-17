// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BoardGroups } from "@/shared/board";
import type { SessionDto } from "@/shared/session";
import { StatusBoard } from "./StatusBoard";

const desk: SessionDto = {
  machineId: "m1",
  machineName: "Mac",
  sessionId: "s1",
  cwd: "/work/app",
  deskName: "Build the board",
  state: "working",
  startedAt: "2026-11-09T09:00:00Z",
  changedAt: "2026-11-09T09:00:00Z",
};

function groups(change: Partial<BoardGroups>): BoardGroups {
  return {
    needsYou: [],
    others: [],
    working: [],
    idle: { online: [], offline: [] },
    asleep: [],
    wentHome: [],
    ...change,
  };
}

function board(of: BoardGroups) {
  return (
    <StatusBoard
      answered
      topRow={null}
      groups={of}
      viewedCompany={{ key: "personal", name: "personal" }}
      folds={{ isOpen: () => true, toggle: vi.fn() }}
      selectedKey={null}
      seenKeys={null}
      offlineMachineIds={new Set()}
      tagLabels={new Map()}
      serverOffsetMs={0}
      onSelect={vi.fn()}
      onSelectOther={vi.fn()}
      onMoveToIdle={vi.fn()}
      onRename={vi.fn(async () => true)}
      departures={[]}
      onSelectDeparture={vi.fn()}
      openStrip={null}
      onPressStrip={vi.fn()}
      onCloseStrip={vi.fn()}
    />
  );
}

describe("renaming a desk from the board", () => {
  afterEach(cleanup);

  it("keeps the dialog open when the desk leaves the Working lane", () => {
    // Given the rename dialog opened from a Working desk's row
    const { rerender } = render(board(groups({ working: [desk] })));
    fireEvent.click(
      screen.getByRole("button", { name: "Rename Build the board" }),
    );

    // When the desk finishes its turn and moves to Idle
    rerender(
      board(
        groups({ idle: { online: [{ ...desk, state: "idle" }], offline: [] } }),
      ),
    );

    // Then the dialog is still open
    expect(
      screen.getByRole("dialog", { name: "Rename employee" }),
    ).toBeTruthy();
  });
});
