import { describe, expect, it } from "vitest";
import type { SessionDto } from "@/shared/session";
import { rowTimeOf } from "./rowTime";

const NOW = Date.parse("2026-11-09T10:00:00Z");

function session(extra: Partial<SessionDto> = {}): SessionDto {
  return {
    machineId: "m1",
    machineName: "Mac",
    sessionId: "s1",
    cwd: "/work/app",
    state: "working",
    startedAt: "2026-11-09T09:00:00Z",
    changedAt: "2026-11-09T09:00:00Z",
    stateSince: "2026-11-09T09:55:00Z",
    activityAt: "2026-11-09T09:59:52Z",
    ...extra,
  };
}

describe("the time a row shows beside its state word", () => {
  it("reads how long ago a Working desk was active, and keeps time in state for every other word, a desk with no activity time and a pending move to Idle, and nothing for an offline Mac", () => {
    expect(rowTimeOf(session(), false, NOW)).toBe("active 8s ago");
    expect(rowTimeOf(session({ activityAt: undefined }), false, NOW)).toBe(
      "5m 00s",
    );
    expect(rowTimeOf(session({ state: "idle" }), false, NOW)).toBe("5m 00s");
    expect(rowTimeOf(session({ starting: true }), false, NOW)).toBe("5m 00s");
    expect(rowTimeOf(session({ waitingAtMac: true }), false, NOW)).toBe(
      "5m 00s",
    );
    expect(rowTimeOf(session({ notRunning: true }), true, NOW)).toBe("5m 00s");
    expect(rowTimeOf(session(), true, NOW)).toBeNull();
    expect(
      rowTimeOf(
        session({ stateSince: undefined, activityAt: undefined }),
        false,
        NOW,
      ),
    ).toBeNull();
  });
});
