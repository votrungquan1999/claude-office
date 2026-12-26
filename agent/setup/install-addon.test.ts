import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type FakeHome, makeFakeHome } from "../test/fake-home";
import { installAddon } from "./install-addon";

let fake: FakeHome;
afterEach(() => fake.remove());

describe("the add-on that setup installs", () => {
  it("is found under the skills folder through the office's own link, also when setup runs again", () => {
    // Given a Mac with the office's link
    fake = makeFakeHome("machine-addon");
    fake.linkOffice();

    // When setup installs the add-on twice
    const results = [1, 2].map(() =>
      installAddon({ home: fake.home, print: () => {} }),
    );

    // Then the plugin stands where Claude Code looks for it
    expect(results).toEqual(["created", "unchanged"]);
    const plugin = join(
      fake.home,
      ".claude/skills/office-leader/.claude-plugin/plugin.json",
    );
    expect(JSON.parse(readFileSync(plugin, "utf8")).name).toBe("office-leader");
  });

  it("leaves something else at that place alone and says so", () => {
    // Given a folder of somebody else at the link's place
    fake = makeFakeHome("machine-addon");
    const other = join(fake.home, ".claude/skills/office-leader");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "SKILL.md"), "mine");

    // When setup runs
    const lines: string[] = [];
    const result = installAddon({
      home: fake.home,
      print: (line) => lines.push(line),
    });

    // Then nothing changed there and setup says why the add-on is missing
    expect(result).toBe("left");
    expect(readFileSync(join(other, "SKILL.md"), "utf8")).toBe("mine");
    expect(lines.join("\n")).toContain("something else is at");
  });
});
