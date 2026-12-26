import { describe, expect, it } from "vitest";
import { boardGroups } from "./board";
import { sortByListOrder } from "./list-order";
import { type SessionDto, sessionKey } from "./session";

function session(
  sessionId: string,
  state: SessionDto["state"],
  extra: Partial<SessionDto> = {},
): SessionDto {
  return {
    machineId: "m1",
    machineName: "Mac",
    sessionId,
    cwd: "/x",
    state,
    startedAt: "2026-11-01T00:00:00.000Z",
    changedAt: "2026-11-01T00:00:00.000Z",
    ...extra,
  };
}

function groupsOf(
  rows: SessionDto[],
  extra: Partial<Parameters<typeof boardGroups>[0]> = {},
) {
  return boardGroups({
    sessions: rows,
    rows,
    departures: [],
    companyOf: (s) => ({
      companyKey: s.machineId === "m1" ? "m1/home" : `${s.machineId}/home`,
      companyName: s.machineId,
    }),
    viewedCompany: "m1/home",
    companyOrder: ["m1/home", "m2/home"],
    offlineMachineIds: new Set(),
    includeOtherCompanies: true,
    matches: () => true,
    ...extra,
  });
}

const ids = (rows: SessionDto[]) => rows.map((row) => row.sessionId);

describe("the status board's groups", () => {
  it("puts the desk with the newer last activity first in Working", () => {
    // Given two Working desks
    const rows = [
      session("old", "working", { activityAt: "2026-11-01T01:00:00.000Z" }),
      session("new", "working", { activityAt: "2026-11-01T02:00:00.000Z" }),
    ];

    // When the board groups them
    const { working } = groupsOf(rows);

    // Then the newer one is first
    expect(ids(working)).toEqual(["new", "old"]);
  });

  it("puts a Working desk without a time last and breaks ties by the owner's order", () => {
    // Given desks with equal times, one without a time, in the owner's order c, b, a
    const t = "2026-11-01T01:00:00.000Z";
    const rows = [
      session("c", "working", { activityAt: t }),
      session("none", "working"),
      session("b", "working", { activityAt: t }),
      session("a", "working", { activityAt: t }),
    ];

    // Then equal times keep the owner's order and the desk without a time is last
    expect(ids(groupsOf(rows).working)).toEqual(["c", "b", "a", "none"]);
  });

  it("puts the leader first in every group, asleep or awake, however new its row is", () => {
    // Given in each room an employee that the group's own order puts first, and a leader
    const early = "2026-11-01T01:00:00.000Z";
    const late = "2026-11-01T02:00:00.000Z";
    const lead = { leaderRole: "leader" as const };
    const both = (state: SessionDto["state"], extra: Partial<SessionDto>) =>
      groupsOf(
        sortByListOrder([
          session("anna", state, {
            stateSince: early,
            activityAt: late,
            rank: "b",
            ...extra,
          }),
          session("lead", state, {
            stateSince: late,
            activityAt: early,
            rank: "z",
            ...extra,
            ...lead,
          }),
        ]),
      );

    // Then the leader is first in each
    const expected = ["lead", "anna"];
    expect(ids(both("waitingForYou", {}).needsYou)).toEqual(expected);
    expect(ids(both("working", {}).working)).toEqual(expected);
    expect(ids(both("idle", {}).idle.online)).toEqual(expected);
    expect(ids(both("waitingForYou", { notRunning: true }).asleep)).toEqual(
      expected,
    );
  });

  it("shows every desk in exactly one group", () => {
    // Given a desk of every kind, online and on an offline Mac, matching and not
    const states: SessionDto["state"][] = [
      "working",
      "needsPermission",
      "waitingForYou",
      "review",
      "idle",
    ];
    const rows: SessionDto[] = [];
    for (const state of states) {
      for (const notRunning of [undefined, true] as const) {
        for (const machineId of ["m1", "off"]) {
          rows.push(
            session(`${state}-${notRunning}-${machineId}`, state, {
              machineId,
              notRunning,
            }),
          );
        }
      }
    }
    const matches = (s: SessionDto) => !s.sessionId.includes("review-true");

    // When the board groups them
    const g = groupsOf(rows, {
      offlineMachineIds: new Set(["off"]),
      matches,
      companyOf: () => ({ companyKey: "m1/home", companyName: "home" }),
    });

    // Then each matching desk is in one group and no desk is in two
    const placed = [
      ...g.needsYou,
      ...g.working,
      ...g.idle.online,
      ...g.idle.offline,
      ...g.asleep,
    ].map(sessionKey);
    expect(placed.sort()).toEqual(rows.filter(matches).map(sessionKey).sort());
    expect(new Set(placed).size).toBe(placed.length);
  });

  it("shows every desk in exactly one group when the desks belong to two companies", () => {
    // Given a desk of every kind in each of two companies, on online Macs
    const states: SessionDto["state"][] = [
      "working",
      "needsPermission",
      "waitingForYou",
      "review",
      "idle",
    ];
    const rows = ["m1", "m2"].flatMap((machineId) =>
      states.map((state) =>
        session(`${state}-${machineId}`, state, { machineId }),
      ),
    );

    // When the board groups them for the first company
    const g = groupsOf(rows);

    // Then the other company's needing desks sit under it and every desk is placed once
    const placed = [
      ...g.needsYou,
      ...g.others.flatMap((group) => group.rows),
      ...g.working,
      ...g.idle.online,
      ...g.idle.offline,
      ...g.asleep,
    ].map(sessionKey);
    expect(g.others.map((group) => group.companyKey)).toEqual(["m2/home"]);
    expect(placed.sort()).toEqual(rows.map(sessionKey).sort());
    expect(new Set(placed).size).toBe(placed.length);
  });

  it("puts an asleep desk on an offline Mac in Idle's offline part, after the online Idle desks", () => {
    // Given an online idle desk, and a sleeper and a working desk on an offline Mac
    const rows = [
      session("off-sleeper", "waitingForYou", {
        machineId: "off",
        notRunning: true,
      }),
      session("off-work", "working", { machineId: "off" }),
      session("on-idle", "idle"),
    ];

    // When the board groups them
    const g = groupsOf(rows, { offlineMachineIds: new Set(["off"]) });

    // Then the offline desks sit in Idle's offline part only
    expect(ids(g.idle.online)).toEqual(["on-idle"]);
    expect(ids(g.idle.offline)).toEqual(["off-sleeper", "off-work"]);
    expect(g.asleep).toEqual([]);
    expect(g.working).toEqual([]);
  });

  it("puts a sleeper on an online Mac in Asleep, not Needs you", () => {
    // Given a closed desk still waiting for the owner, and a live one
    const rows = [
      session("sleeper", "waitingForYou", { notRunning: true }),
      session("live", "waitingForYou"),
    ];

    // When the board groups them
    const g = groupsOf(rows);

    // Then the sleeper is in Asleep only
    expect(ids(g.asleep)).toEqual(["sleeper"]);
    expect(ids(g.needsYou)).toEqual(["live"]);
  });

  it("lists Needs you longest wait first, not in the owner's order", () => {
    // Given two needing desks, the owner's first one asking more recently
    const rows = [
      session("recent", "review", { stateSince: "2026-11-01T02:00:00.000Z" }),
      session("waiting", "review", { stateSince: "2026-11-01T01:00:00.000Z" }),
    ];

    // Then the longer wait comes first
    expect(ids(groupsOf(rows).needsYou)).toEqual(["waiting", "recent"]);
  });

  it("puts a desk moved to Idle that is still running in Idle", () => {
    // Given a desk the owner moved to Idle while a background job runs
    const rows = [session("moved", "idle", { stillRunning: true })];

    // Then it is in Idle
    expect(ids(groupsOf(rows).idle.online)).toEqual(["moved"]);
  });

  it("narrows the viewed company's Needs you by the tag pick but leaves other companies' rows whole", () => {
    // Given needing desks at home and in another company, and a pick that hides all but one
    const rows = [
      session("keep", "review"),
      session("hide", "review"),
      session("other", "review", { machineId: "m2" }),
    ];

    // When the board groups them
    const g = groupsOf([rows[0], rows[1]], {
      sessions: rows,
      matches: (s) => s.sessionId === "keep",
    });

    // Then own is narrowed and the other company's row stays
    expect(ids(g.needsYou)).toEqual(["keep"]);
    expect(g.others.map((o) => ids(o.rows))).toEqual([["other"]]);
  });

  it("keeps another company's sleeper in that company's rows", () => {
    // Given a sleeper in another company
    const rows = [
      session("zz", "waitingForYou", { machineId: "m2", notRunning: true }),
    ];

    // Then it stays in others, not in the viewed company's Asleep
    const g = groupsOf([], { sessions: rows });
    expect(g.others.map((o) => ids(o.rows))).toEqual([["zz"]]);
    expect(g.asleep).toEqual([]);
  });

  it("orders Went home newest first and equal times by key", () => {
    // Given departures with two at the same time
    const t = "2026-11-01T05:00:00.000Z";
    const departures = [
      session("b", "wentHome", { endedAt: t }),
      session("old", "wentHome", { endedAt: "2026-11-01T03:00:00.000Z" }),
      session("a", "wentHome", { endedAt: t }),
      session("new", "wentHome", { endedAt: "2026-11-01T06:00:00.000Z" }),
    ];

    // Then newest first, ties by key
    expect(ids(groupsOf([], { departures }).wentHome)).toEqual([
      "new",
      "a",
      "b",
      "old",
    ]);
  });

  it("returns empty groups when no company is viewed", () => {
    // Given desks but no viewed company
    const rows = [session("a", "working")];

    // Then every group is empty
    const g = groupsOf(rows, { viewedCompany: null });
    expect(g.working).toEqual([]);
    expect(g.needsYou).toEqual([]);
  });
});
