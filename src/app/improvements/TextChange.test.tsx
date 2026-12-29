// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TextChange } from "./TextChange";

describe("the words of a change", () => {
  it("leaves out list and bold marks but not the stars of a file pattern", () => {
    const { container } = render(
      <TextChange
        oldText={"- **Tests:** they stand in `**/*.test.ts` and `src/**`."}
      />,
    );
    expect(container.textContent).toBe(
      "Tests: they stand in `**/*.test.ts` and `src/**`.",
    );
  });

  it("shows the marks when nothing else changes", () => {
    const { container } = render(
      <TextChange
        oldText="Never push to main."
        newText="**Never** push to main."
      />,
    );
    expect(container.querySelector("ins")?.textContent).toBe("**Never**");
  });
});
