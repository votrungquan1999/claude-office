import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { OfficeStatusFile, officeStatusPath } from "./office-status";

it("keeps a turn's end and message across a restart until the session ends another turn", () => {
  // Given a file written by an earlier run, with a finished turn
  const home = mkdtempSync(join(tmpdir(), "office-status-"));
  const first = new OfficeStatusFile(home, () => 1);
  first.set("a", {
    state: "idle",
    stateSince: 1,
    lastTurnEndedAt: 5,
    lastMessage: "done",
  });
  first.write();
  first.stop();

  // When a new run publishes the same session without a turn end
  const second = new OfficeStatusFile(home, () => 2);
  second.set("a", { state: "idle", stateSince: 2 });
  second.write();
  second.stop();

  // Then the earlier turn end and message are still in the file
  const file = JSON.parse(readFileSync(officeStatusPath(home), "utf8"));
  expect(file.sessions.a).toMatchObject({
    lastTurnEndedAt: 5,
    lastMessage: "done",
  });
});
