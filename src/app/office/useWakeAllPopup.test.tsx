// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MacBlock } from "@/office/offline";
import { type SessionDto, sessionKey } from "@/shared/session";
import { SHOW_ALL, TagFilterKind } from "@/shared/tag-filter";
import {
  useWakeAllPopup,
  type WakeAllTarget,
  wakeAllOffer,
  wakeAllOffers,
} from "./useWakeAllPopup";

const target = (company: string): WakeAllTarget => ({
  company,
  machine: "Air",
  keys: ["air:a1"],
});

/** A desk asleep in a company; the folder names the company. */
function sleeper(
  machineId: string,
  company: string,
  sessionId: string,
  extra: Partial<SessionDto> = {},
): SessionDto {
  return {
    machineId,
    machineName: machineId,
    sessionId,
    cwd: company,
    state: "waitingForYou",
    notRunning: true,
    startedAt: "2026-11-01T00:00:00.000Z",
    changedAt: "2026-11-01T00:00:00.000Z",
    ...extra,
  };
}

const COMPANIES = [
  { machineId: "air", machineName: "Air", name: "bakery" },
  { machineId: "air", machineName: "Air", name: "garden" },
  { machineId: "mini", machineName: "Mini", name: "library" },
].map((company) => ({
  ...company,
  key: `${company.machineId}/${company.name}`,
}));

const API_PICKED = {
  selection: { kind: TagFilterKind.Tag, key: "api-key" },
  labels: new Map([["api-key", "api"]]),
};

/** The offers with bakery on screen, no tag picked and every desk free to wake, unless told otherwise. */
function offersOf(
  desks: SessionDto[],
  extra: Partial<Parameters<typeof wakeAllOffers>[0]> = {},
) {
  const ask = vi.fn<(target: WakeAllTarget) => void>();
  const { wakeAll, wakeAllIn } = wakeAllOffers({
    companies: COMPANIES,
    viewedKey: "air/bakery",
    macs: COMPANIES,
    tags: { selection: SHOW_ALL, labels: new Map() },
    shownSleepers: desks.filter((desk) => desk.cwd === "bakery"),
    sessions: new Map(desks.map((desk) => [sessionKey(desk), desk])),
    companyKeyOf: (desk) => `${desk.machineId}/${desk.cwd}`,
    stateOf: () => ({}),
    ask,
    ...extra,
  });
  return {
    wakeAll,
    wakeAllIn,
    ask,
    whole: wakeAllIn.map(({ company, count }) => [company.name, count]),
  };
}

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

describe("the Wake all commands the palette offers", () => {
  it("with no tag picked, offers Wake all for the viewed company and one command per other company, in tab order", () => {
    const { wakeAll, whole } = offersOf([
      sleeper("mini", "library", "l1"),
      sleeper("air", "garden", "g1"),
      sleeper("air", "garden", "g2"),
      sleeper("air", "bakery", "b1"),
    ]);

    expect(wakeAll).toMatchObject({ company: "bakery", count: 1 });
    expect(whole).toEqual([
      ["garden", 2],
      ["library", 1],
    ]);
  });

  it.each([
    { pick: API_PICKED, narrowedBy: "tagged api" },
    {
      pick: { selection: { kind: TagFilterKind.NoTag }, labels: new Map() },
      narrowedBy: "with no tag",
    },
  ])(
    "with only desks $narrowedBy shown, Wake all asks about those and the whole viewed company is offered too",
    ({ pick, narrowedBy }) => {
      // Given a pick that shows one of bakery's two sleepers
      const shown = sleeper("air", "bakery", "b1");
      const { wakeAll, wakeAllIn, whole, ask } = offersOf(
        [
          shown,
          sleeper("air", "bakery", "b2"),
          sleeper("air", "garden", "g1"),
          sleeper("air", "garden", "g2"),
        ],
        { tags: pick, shownSleepers: [shown] },
      );
      expect(whole).toEqual([
        ["bakery", 2],
        ["garden", 2],
      ]);

      // When Wake all and then the whole bakery run
      wakeAll?.run();
      wakeAllIn[0].run();

      // Then only the first is narrowed
      expect(ask.mock.calls).toEqual([
        [{ company: "bakery", machine: "Air", narrowedBy, keys: ["air/b1"] }],
        [
          {
            company: "bakery",
            machine: "Air",
            narrowedBy: undefined,
            keys: ["air/b1", "air/b2"],
          },
        ],
      ]);
    },
  );

  it("with a tag picked that shows every sleeper, does not offer the whole viewed company", () => {
    const { wakeAll, whole } = offersOf(
      [sleeper("air", "bakery", "b1"), sleeper("air", "garden", "g1")],
      { tags: API_PICKED },
    );

    expect(wakeAll?.count).toBe(1);
    expect(whole).toEqual([["garden", 1]]);
  });

  it("counts only desks that are asleep, and offers nothing for a company without any", () => {
    // Given garden with a sleeper among desks that are not asleep, and library with only a running desk
    const { wakeAll, whole } = offersOf([
      sleeper("air", "garden", "g1"),
      sleeper("air", "garden", "asks", { notRunning: undefined }),
      sleeper("air", "garden", "works", {
        state: "working",
        notRunning: undefined,
      }),
      sleeper("air", "garden", "left", { state: "wentHome" }),
      sleeper("mini", "library", "l1", { notRunning: undefined }),
    ]);

    expect(wakeAll).toBeUndefined();
    expect(whole).toEqual([["garden", 1]]);
  });

  it("leaves out desks on an offline or out-of-date Mac and desks whose wake is on its way, in every company", () => {
    // Given one free sleeper beside three that cannot be woken, in bakery and in garden
    const states = {
      free: {},
      offline: { block: MacBlock.Offline },
      outdated: { block: MacBlock.Outdated },
      waking: { wake: { orderId: "o1" } },
    };
    const names = Object.keys(states) as Array<keyof typeof states>;
    const { wakeAll, wakeAllIn, ask } = offersOf(
      ["bakery", "garden"].flatMap((company) =>
        names.map((name) => sleeper("air", company, `${company}-${name}`)),
      ),
      {
        stateOf: (key) => states[key.split("-")[1] as keyof typeof states],
      },
    );

    // When both commands run
    wakeAll?.run();
    wakeAllIn[0].run();

    // Then each asks about the free sleeper alone
    expect(ask.mock.calls.map(([target]) => target.keys)).toEqual([
      ["air/bakery-free"],
      ["air/garden-free"],
    ]);
  });

  it.each([
    { asleep: 50, shown: 49, wakeAllCount: 49, wholeCounts: [50] },
    { asleep: 50, shown: 50, wakeAllCount: 50, wholeCounts: [] },
    { asleep: 51, shown: 49, wakeAllCount: 49, wholeCounts: [50] },
    // One request wakes 50 either way, so the whole company adds nothing
    { asleep: 51, shown: 50, wakeAllCount: 50, wholeCounts: [] },
    { asleep: 60, shown: 10, wakeAllCount: 10, wholeCounts: [50] },
    { asleep: 60, shown: 55, wakeAllCount: 50, wholeCounts: [] },
  ])(
    "with $asleep asleep and a tag picked that shows $shown, Wake all counts $wakeAllCount and the whole company $wholeCounts",
    ({ asleep, shown, wakeAllCount, wholeCounts }) => {
      const desks = Array.from({ length: asleep }, (_, i) =>
        sleeper("air", "bakery", `b${i}`),
      );
      const { wakeAll, wakeAllIn, ask } = offersOf(desks, {
        tags: API_PICKED,
        shownSleepers: desks.slice(0, shown),
      });
      expect(wakeAll?.count).toBe(wakeAllCount);
      expect(wakeAllIn.map(({ count }) => count)).toEqual(wholeCounts);

      // When every command runs
      wakeAll?.run();
      for (const { run } of wakeAllIn) run();

      // Then each pop-up holds as many desks as its row counts
      expect(ask.mock.calls.map(([target]) => target.keys.length)).toEqual([
        wakeAllCount,
        ...wholeCounts,
      ]);
    },
  );

  it("with no tag picked, never offers the whole viewed company, even while the board still takes its Mac for offline and shows no sleeper", () => {
    const { wakeAll, whole } = offersOf(
      [sleeper("air", "bakery", "b1"), sleeper("mini", "library", "l1")],
      { shownSleepers: [] },
    );

    expect(wakeAll).toBeUndefined();
    expect(whole).toEqual([["library", 1]]);
  });

  it("with a tag picked that shows no sleeper, offers the whole viewed company without Wake all", () => {
    const { wakeAll, whole } = offersOf([sleeper("air", "bakery", "b1")], {
      tags: API_PICKED,
      shownSleepers: [],
    });

    expect(wakeAll).toBeUndefined();
    expect(whole).toEqual([["bakery", 1]]);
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
