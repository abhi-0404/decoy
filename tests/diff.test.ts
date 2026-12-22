import { describe, expect, it } from "vitest";
import { applyDiff, changedLines, exactDiff, formatDiff } from "../src/diff.js";

const lines = (...parts: string[]) => parts.join("\n");

describe("diff", () => {
  it("finds changed and inserted lines in the new text", () => {
    expect([...changedLines(lines("a", "b", "c"), lines("a", "B", "c", "d"))]).toEqual([2, 4]);
  });

  it("finds no changed lines after a pure removal", () => {
    expect(changedLines(lines("a", "b"), "a").size).toBe(0);
  });

  it("writes a unified diff with no context", () => {
    expect(exactDiff(lines("a", "b", "c"), lines("a", "B", "c", "d"))).toBe(
      lines("@@ -2,1 +2,1 @@", "-b", "+B", "@@ -3,0 +4,1 @@", "+d"),
    );
  });

  it.each<[string, string]>([
    ["", ""],
    ["", "a\n"],
    ["a\n", ""],
    ["a\nb\nc\n", "a\nb\nc"],
    ["a\nb", "a\nb\n"],
    ["a\r\nb\r\n", "a\nb\r\n"],
    ["1\n2\n3\n4", "0\n1\n3\n4\n5"],
    ["x\nx\nx", "x\n@@ -1,1 +1,1 @@\n-x\n+x\nx"],
    ["keep\n-old\n+odd", "keep\n+odd\n-old"],
  ])("rebuilds the new text of %j to %j", (before, after) => {
    expect(applyDiff(before, exactDiff(before, after))).toBe(after);
  });

  it("refuses a diff that belongs to another file", () => {
    const diff = exactDiff("a\nb", "a\nc");
    expect(() => applyDiff("a\nz", diff)).toThrow("does not fit");
    expect(() => applyDiff("", diff)).toThrow("does not fit");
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
