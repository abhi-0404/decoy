import { describe, expect, it } from "vitest";
import { changedLines, formatDiff } from "../src/diff.js";

const lines = (...parts: string[]) => parts.join("\n");

describe("diff", () => {
  it("finds changed and inserted lines in the new text", () => {
    expect([...changedLines(lines("a", "b", "c"), lines("a", "B", "c", "d"))]).toEqual([2, 4]);
  });

  it("finds no changed lines after a pure removal", () => {
    expect(changedLines(lines("a", "b"), "a").size).toBe(0);
  });

  it("formats separate hunks without file headers", () => {
    const before = lines("1", "2", "3", "4", "5", "6", "7");
    const after = lines("one", "2", "3", "4", "5", "6", "seven");
    expect(formatDiff(before, after, 1)).toBe(
      lines("@@ line 1 @@", "-1", "+one", " 2", "@@ line 6 @@", " 6", "-7", "+seven"),
    );
    expect(formatDiff(before, before)).toBe("");
  });
});
