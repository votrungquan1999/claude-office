// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionDto } from "@/shared/session";
import {
  buildTagFilter,
  SHOW_ALL,
  TagFilterKind,
  type TagFilterSelection,
} from "@/shared/tag-filter";
import { TagChipBar } from "./TagChipBar";

// jsdom has no ResizeObserver and no layout, so the bar never folds here
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);

/**
 * A live session of one Mac with the given repo tag names.
 * @param id - The session id.
 * @param tags - Its repo tag names.
 * @returns The session as the browser receives it.
 */
function session(id: string, tags: string[]): SessionDto {
  return {
    machineId: "m1",
    machineName: "Air",
    sessionId: id,
    cwd: "/personal",
    state: "idle",
    startedAt: "2026-11-09T09:00:00.000Z",
    changedAt: "2026-11-09T09:00:00.000Z",
    ...(tags.length ? { tags: tags.map((name) => ({ name, key: name })) } : {}),
  };
}

describe("the tag chip bar", () => {
  afterEach(cleanup);

  it("lists All, each tag and No tag with their counts, marks the pick pressed, and reports a press", () => {
    // Given three desks, two tagged api, one of them also web, and one with no tag
    const view = buildTagFilter(
      [session("a", ["api", "web"]), session("b", ["api"]), session("c", [])],
      { kind: TagFilterKind.Tag, key: "api" } as TagFilterSelection,
    );
    const onSelect = vi.fn();

    // When the bar renders
    render(<TagChipBar view={view} onSelect={onSelect} />);

    // Then every chip shows with its count and the api chip is pressed
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["All 3", "api 2", "web 1", "No tag 1"]);
    expect(
      screen
        .getByRole("button", { name: "api 2" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    // When the owner presses No tag
    fireEvent.click(screen.getByRole("button", { name: "No tag 1" }));

    // Then the pick is reported
    expect(onSelect).toHaveBeenCalledWith({ kind: TagFilterKind.NoTag });
  });

  it("renders nothing when no desk has a tag", () => {
    // Given desks without tags
    const view = buildTagFilter([session("a", []), session("b", [])], SHOW_ALL);

    // When the bar renders
    const { container } = render(<TagChipBar view={view} onSelect={vi.fn()} />);

    // Then nothing is drawn
    expect(container.innerHTML).toBe("");
  });
});
