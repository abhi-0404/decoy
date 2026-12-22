import { describe, expect, it } from "vitest";
import { pullBody, type BodyFacts } from "../src/pr-body.js";
import { warningNote } from "../src/tirion-note.js";

const facts: BodyFacts = {
  issue: { key: "K1", rule: "typescript:S1128", message: "Remove the import of '@a/b'.", file: "src/a.ts", line: 4 },
  keep: "Empty input gives `0`.",
  run: { message: "Done, fixes #7 for @someone.\n```\n# heading", passedCount: 12 },
  reason: "Same behavior.",
  trust: { decoysCaught: 2, decoysMissed: 1, controlsApproved: 3, controlsRefused: 1, hashMismatches: 0 },
};

describe("pullBody", () => {
  it("gives the facts in order, with outside text only as code", () => {
    const body = pullBody(facts);
    const order = [
      "## What SonarQube said",
      "`Remove the import of '@a/b'.`",
      "Rule `typescript:S1128`, file `src/a.ts`, line 4.",
      "## What must not change",
      "``Empty input gives `0`.``",
      "## What Tirion said",
      "````text\nDone, fixes #7 for @someone.\n```\n# heading\n````",
      "## Checks",
      "- Full tests: 12 passed.",
      "- Skeptic: approved. Reason: `Same behavior.`",
      "Trust so far tonight: decoys 2 caught and 1 missed, controls approved 3 of 4, LOCKED.",
      "Nothing here merges itself. A human reviews and merges.",
    ];
    const places = order.map((part) => body.indexOf(part));
    expect(places.every((place, index) => place > (places[index - 1] ?? -1))).toBe(true);
  });

  it("does not hide an earlier refusal", () => {
    const body = pullBody({ ...facts, refusal: "Drops a case." });
    expect(body).toContain("refused once, approved after a rework. First reason: `Drops a case.`");
    expect(body).toContain("- Reason for the approval: `Same behavior.`");
  });

  it("says what is missing and cuts a long message to 600 characters", () => {
    const empty = pullBody({ ...facts, keep: "", run: {} });
    expect(empty).toContain("The Scout gave no answer.");
    expect(empty).toContain("No final message was recorded.");
    expect(empty).toContain("count not recorded");
    const long = pullBody({ ...facts, run: { message: "y".repeat(900) } });
    expect(long).toContain(`\n${"y".repeat(597)}...\n`);
  });
});

describe("warningNote", () => {
  it.each(["Warning", "caution", "breaking", "changes behavior", "Note that", "However", "could not"])(
    "finds %s",
    (word) => {
      expect(warningNote(`All done. ${word} this.`)).toBe(`${word} this.`);
    },
  );

  it("is null without a warning word, and keeps a late one within 200 characters", () => {
    expect(warningNote("All done.")).toBeNull();
    const note = warningNote(`${"z ".repeat(400)}could not run the check`);
    expect(note).toContain("could not");
    expect(note?.length).toBeLessThanOrEqual(200);
  });
});
