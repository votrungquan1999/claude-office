// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionDto } from "@/shared/session";
import type { PaletteCommand } from "./paletteCommands";
import { SearchPalette } from "./SearchPalette";

const session = (id: string, extra: Partial<SessionDto> = {}): SessionDto => ({
  machineId: "m1",
  machineName: "Mac",
  sessionId: id,
  cwd: `/Users/q/personal/${id}`,
  state: "idle",
  startedAt: "2026-11-14T00:00:00.000Z",
  changedAt: "2026-11-14T00:00:00.000Z",
  ...extra,
});

function open(sessions: SessionDto[], onShow = vi.fn()) {
  // No earlier departures on the server
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ sessions: [] }),
  );
  render(
    <SearchPalette
      sessions={sessions}
      dayStart="2026-11-14T00:00:00.000Z"
      companyNameOf={() => "personal"}
      offlineMachineIds={new Set()}
      onShow={onShow}
      onClose={() => {}}
    />,
  );
  const input = screen.getByRole("combobox", { name: "Find an employee" });
  return { input, onShow };
}

describe("the Cmd+K palette", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("ignores the Enter that finishes an IME composition, also when the browser reports it only as key code 229", () => {
    // Given a palette with one match
    const { input, onShow } = open([session("a", { deskName: "Ledger" })]);
    fireEvent.change(input, { target: { value: "ledger" } });

    // When Safari reports the composition's Enter as keyCode 229 with no isComposing
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });

    // Then nothing is shown
    expect(onShow).not.toHaveBeenCalled();

    // When a plain Enter follows
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });

    // Then the match is shown
    expect(onShow).toHaveBeenCalledWith(
      expect.objectContaining({ machineId: "m1", sessionId: "a" }),
    );
  });

  it("writes when a match went home next to its state, as the Went home list does", () => {
    // Given a match that went home at 09:05 local time
    const endedAt = new Date(2026, 10, 14, 9, 5).toISOString();
    const { input } = open([
      session("gone", {
        deskName: "Ledger gone",
        state: "wentHome",
        hadPrompt: true,
        endedAt,
      }),
    ]);

    // When the owner searches it
    fireEvent.change(input, { target: { value: "ledger" } });

    // Then its row says when it went home
    expect(screen.getByRole("option").textContent).toContain("Went home 09:05");
  });

  it.each<[string, Partial<SessionDto>]>([
    ["went home", { state: "wentHome", hadPrompt: true }],
    ["not running", { notRunning: true }],
    ["launching", { waitingAtMac: true }],
  ])(
    "does not open Remote Control for a %s match, and says it is off",
    (_name, extra) => {
      // Given a match whose card shows no link although it still has a bridge id
      const open$ = vi.spyOn(window, "open").mockReturnValue(null);
      const { input } = open([
        session("a", {
          deskName: "Ledger",
          bridgeSessionId: "bridge-1",
          ...extra,
        }),
      ]);
      fireEvent.change(input, { target: { value: "ledger" } });

      // When the owner presses Cmd+Enter
      fireEvent.keyDown(input, { key: "Enter", keyCode: 13, metaKey: true });

      // Then no page opens and the row says Remote Control is off
      expect(open$).not.toHaveBeenCalled();
      expect(screen.getByRole("option").textContent).toContain(
        "Remote Control off",
      );
    },
  );

  describe("which row stays highlighted when the rows change", () => {
    const command = (name: string, run = vi.fn()): PaletteCommand => ({
      id: name,
      name,
      run,
    });

    /** Renders the palette and returns a way to hand it other commands. */
    function openWithCommands(
      sessions: SessionDto[],
      commands: PaletteCommand[],
      onShow = vi.fn(),
    ) {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ sessions: [] }),
      );
      const element = (next: PaletteCommand[]) => (
        <SearchPalette
          sessions={sessions}
          dayStart="2026-11-14T00:00:00.000Z"
          companyNameOf={() => "personal"}
          offlineMachineIds={new Set()}
          commands={next}
          onShow={onShow}
          onClose={() => {}}
        />
      );
      const { rerender } = render(element(commands));
      return {
        input: screen.getByRole("combobox", { name: "Find an employee" }),
        onShow,
        setCommands: (next: PaletteCommand[]) => rerender(element(next)),
      };
    }

    it("keeps the top command highlighted when a higher-ranked command appears", () => {
      // Given the top row is the command "Beta tools", which the text only starts
      const tools = vi.fn();
      const whole = vi.fn();
      const { input, setCommands } = openWithCommands(
        [],
        [command("Beta tools", tools)],
      );
      fireEvent.change(input, { target: { value: "beta" } });

      // When the command "Beta", which the text spells in full, appears above it
      setCommands([command("Beta", whole), command("Beta tools", tools)]);
      fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });

      // Then Enter still runs "Beta tools"
      expect(tools).toHaveBeenCalledTimes(1);
      expect(whole).not.toHaveBeenCalled();
    });

    it("keeps a highlighted desk when a command appears above it and when it goes again", () => {
      // Given two matching desks with the second highlighted
      const { input, onShow, setCommands } = openWithCommands(
        [
          session("one", { deskName: "Ledger one" }),
          session("two", { deskName: "Ledger two" }),
        ],
        [],
      );
      fireEvent.change(input, { target: { value: "ledger" } });
      fireEvent.keyDown(input, { key: "ArrowDown" });

      // When a command the text starts appears above the desks
      setCommands([command("Ledger tools")]);
      fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });

      // Then Enter still shows the second desk
      expect(onShow).toHaveBeenLastCalledWith(
        expect.objectContaining({ sessionId: "two" }),
      );

      // When the command goes away again
      setCommands([]);
      fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });

      // Then Enter still shows the second desk
      expect(onShow).toHaveBeenCalledTimes(2);
      expect(onShow).toHaveBeenLastCalledWith(
        expect.objectContaining({ sessionId: "two" }),
      );
    });

    it("keeps the top desk highlighted when a command appears above it before any arrow key", () => {
      // Given a desk on top, highlighted by typing alone
      const run = vi.fn();
      const { input, onShow, setCommands } = openWithCommands(
        [session("one", { deskName: "Ledger one" })],
        [],
      );
      fireEvent.change(input, { target: { value: "ledger" } });

      // When a command the text starts appears above the desk
      setCommands([command("Ledger tools", run)]);
      fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });

      // Then Enter shows the desk and does not run the command
      expect(onShow).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: "one" }),
      );
      expect(run).not.toHaveBeenCalled();
    });

    it("highlights nothing when the highlighted command goes away, and the arrows then start from an end", () => {
      // Given a command and a desk, with the command highlighted
      const run = vi.fn();
      const { input, onShow, setCommands } = openWithCommands(
        [session("one", { deskName: "Ledger one" })],
        [command("Ledger tools", run)],
      );
      fireEvent.change(input, { target: { value: "ledger" } });

      // When the command goes away
      setCommands([]);
      fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });

      // Then Enter does nothing
      expect(run).not.toHaveBeenCalled();
      expect(onShow).not.toHaveBeenCalled();

      // And the footer offers no Enter or Cmd+Enter hint
      expect(screen.getByText("↑ ↓ move")).toBeTruthy();
      expect(screen.queryAllByText(/Enter/)).toHaveLength(0);

      // When the arrow up is pressed
      fireEvent.keyDown(input, { key: "ArrowUp" });
      fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });

      // Then the last row, the desk, is shown
      expect(onShow).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: "one" }),
      );
    });

    describe("under the mouse", () => {
      afterEach(() => {
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      });

      /** Opens the palette on two commands above two desks, in that order, and records which rows are scrolled into view. */
      function openRows() {
        const scrolled: Array<string | null> = [];
        // jsdom has no scrollIntoView
        Element.prototype.scrollIntoView = function (this: Element) {
          scrolled.push(this.textContent);
        };
        const { input } = openWithCommands(
          [
            session("one", { deskName: "Ledger one" }),
            session("two", { deskName: "Ledger two" }),
          ],
          [command("Ledger tools"), command("Ledger totals")],
        );
        fireEvent.change(input, { target: { value: "ledger" } });
        return { input, scrolled, rows: screen.getAllByRole("option") };
      }

      /** The place of the highlighted row among all rows. */
      const highlighted = () =>
        screen
          .getAllByRole("option")
          .findIndex((row) => row.getAttribute("aria-selected") === "true");

      it.each([
        ["command", 1],
        ["employee", 3],
      ])(
        "does not scroll the highlighted %s row into view again when the mouse moves within it",
        (_kind, at) => {
          // Given the mouse highlighted the row, which scrolled it into view
          const { rows, scrolled } = openRows();
          fireEvent.mouseMove(rows[at]);
          expect(highlighted()).toBe(at);
          expect(scrolled.length).toBeGreaterThan(0);
          scrolled.length = 0;

          // When the mouse moves again within the same row
          fireEvent.mouseMove(rows[at]);

          // Then the row stays highlighted and is not scrolled
          expect(highlighted()).toBe(at);
          expect(scrolled).toEqual([]);
        },
      );

      it("follows the mouse to another row, and the arrows go on from there", () => {
        const { input, rows } = openRows();

        // Between two commands, on to the desks, and between two desks
        for (const at of [0, 1, 2, 3]) {
          fireEvent.mouseMove(rows[at]);
          expect(highlighted()).toBe(at);
        }

        // Up from the last desk to the last command, then down again
        fireEvent.keyDown(input, { key: "ArrowUp" });
        expect(highlighted()).toBe(2);
        fireEvent.keyDown(input, { key: "ArrowUp" });
        expect(highlighted()).toBe(1);
        fireEvent.keyDown(input, { key: "ArrowDown" });
        expect(highlighted()).toBe(2);
      });
    });
  });
});
