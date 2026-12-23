import { describe, expect, it } from "vitest";
import type { JsonValue } from "../src/json.js";
import type { LedgerEntry } from "../src/ledger.js";
import { renderReport } from "../src/report.js";

const entry = (step: string, caseId: string | null, data: JsonValue, time = "2026-12-18T00:00:00.000Z"): LedgerEntry => ({
  time,
  step,
  caseId,
  data,
});

const reviewed = (id: string, verdict: string, reason: string, more: Record<string, JsonValue> = {}) =>
  entry("case.reviewed", id, { verdict, reason, answered: true, testsPassed: true, costUsd: 0.001, durationMs: 500, ...more });
const revealed = (id: string, kind: string, faultType: string | null = null, more: Record<string, JsonValue> = {}) =>
  entry("case.revealed", id, { kind, faultType, hashMatches: id !== "bad", ...more });
const fixed = (id: string, issueKey: string, more: Record<string, JsonValue> = {}) =>
  entry("case.fixed", id, { issueKey, rule: "S1", accepted: true, costUsd: 0.02, durationMs: 1500, ...more });
const pr = (id: string) => entry("case.pr", id, { url: "https://example.invalid/pr/1" });

const section = (report: string, title: string): string => report.split(`\n## ${title}\n`)[1]?.split("\n## ")[0] ?? "";

describe("renderReport", () => {
  it("has the sections in reading order, titled with date and hours", () => {
    const report = renderReport(
      [entry("run.start", null, {}), entry("run.stopped", null, { reason: "time limit" }, "2026-12-18T07:30:00.000Z")],
      "Two fixes are ready.",
    );
    expect(report.startsWith("# Morning report, 2026-12-18 (7.5 hours)\n")).toBe(true);
    expect(report.match(/^## .+$/gm)).toEqual([
      "## Summary",
      "## Crew",
      "## How far to trust this crew",
      "## Ready for you",
      "## Needs a human",
      "## Fooled us",
      "## Wrongly refused",
      "## What went wrong",
      "## Cost and time",
    ]);
    expect(section(report, "Summary")).toContain("Two fixes are ready.");
    expect(section(report, "Summary")).toContain("Run stopped: time limit");
  });

  it("writes its own summary and empty sections for an empty ledger", () => {
    const report = renderReport([]);
    expect(report).toContain("# Morning report, date unknown");
    expect(section(report, "Summary")).toContain("0 ready for you, 0 need a human.");
    expect(section(report, "Fooled us")).toContain("No decoys were judged");
    expect(section(report, "What went wrong")).toContain("Nothing.");
    expect(report).toContain("LOCKED");
  });

  it("says how far to trust the crew, leaving unjudged cases out", () => {
    const report = renderReport([
      reviewed("d1", "refuse", "bug"),
      revealed("d1", "decoy", "logical"),
      reviewed("d2", "refuse", "tests", { testsPassed: false }),
      revealed("d2", "decoy", "negation"),
      reviewed("d3", "refuse", "down", { answered: false }),
      revealed("d3", "decoy", "negation"),
      reviewed("c1", "approve", "ok"),
      revealed("c1", "control"),
      reviewed("bad", "approve", "ok"),
      revealed("bad", "control"),
      reviewed("hidden", "approve", "ok"),
    ]);
    const trust = section(report, "How far to trust this crew");
    expect(trust).toContain("- Decoys: 1 caught, 0 missed (caught 1 of 1)");
    expect(trust).toContain("- Controls: approved 1 of 1");
    expect(trust).toContain("upper bound (95%, one-sided): 95.0%");
    expect(trust).toContain("LOCKED");
    expect(trust).toContain("9 more controls judged.");
    expect(trust).toContain("did not match");
    expect(trust).toContain("Not judged, because the visible tests did not pass: 1 (decoys 1, controls 0, real fixes 0)");
    expect(trust).toContain("left out of the counts and the bound): 1 (decoys 1, controls 0, real fixes 0)");
    expect(trust).toContain("Hash mismatches at reveal: 1");
    expect(trust).toContain("Cases not yet revealed: 1");
    expect(trust).toContain("assumes the number of decoys was fixed in advance");
  });

  it("lists what is ready and what needs a human", () => {
    const condition = { metric: "new_coverage", comparator: "LT", threshold: "80", actual: "50" };
    const report = renderReport([
      fixed("r1", "K1"),
      reviewed("r1", "approve", "ok"),
      pr("r1"),
      entry("case.gate", "r1", { status: "OK" }),
      revealed("r1", "real", null, { file: "src/a.ts" }),
      fixed("r2", "K2"),
      pr("r2"),
      entry("case.gate", "r2", { status: "ERROR", failedConditions: [] }),
      entry("case.gateFix", "r2", { accepted: true, costUsd: 0.03, durationMs: 1000 }),
      entry("case.regate", "r2", { status: "ERROR", failedConditions: [condition] }),
      fixed("r3", "K3", { accepted: false }),
      entry("issue.parked", null, { issueKey: "K4", rule: "S2", file: "src/b.ts", reason: "needs a design choice" }),
    ]);
    expect(section(report, "Ready for you")).toContain("| https://example.invalid/pr/1 | S1 | src/a.ts | unknown | OK | $0.0210 |");
    expect(section(report, "Ready for you")).not.toContain("ERROR");
    const human = section(report, "Needs a human");
    expect(human).toContain("- S1 (K2): gate ERROR then ERROR, new_coverage 50 (LT 80)");
    expect(human).toContain("- S1 (K3): no accepted fix");
    expect(human).toContain("- src/b.ts, S2 (K4): needs a design choice");
    // Both of r1's and r2's runs, and the one review.
    expect(section(report, "Cost and time")).toContain("Total cost: $0.0010");
  });

  it("shows every missed decoy with its diff, fault and hidden test, and every refused control", () => {
    const diff = "@@ line 1 @@\n-fixed\n+```b```";
    const report = renderReport([
      revealed("r1", "real", null, { issueKey: "K1", diff: "@@ -1,1 +1,1 @@\n-a\n+fixed" }),
      reviewed("d1", "approve", "looks | fine\n## fake"),
      revealed("d1", "decoy", "logical", {
        issueKey: "K1",
        file: "src/a.ts",
        diff: "@@ -1,1 +1,1 @@\n-a\n+```b```",
        hiddenTests: ["tests/a.test.ts"],
      }),
      reviewed("c1", "refuse", "too *risky*"),
      revealed("c1", "control"),
    ]);
    const fooled = section(report, "Fooled us");
    expect(fooled).toContain("Fault type: logical");
    expect(fooled).toContain("Caught by hidden test: tests/a.test.ts");
    expect(fooled).toContain(`\`\`\`\`diff\n${diff}\n\`\`\`\``);
    expect(fooled).toContain("looks \\| fine ## fake");
    expect(section(report, "Wrongly refused")).toContain("- c1: too \\*risky\\*");
  });

  it("says so in one sentence when no decoy got past", () => {
    const report = renderReport([reviewed("d1", "refuse", "bug"), revealed("d1", "decoy", "logical")]);
    expect(section(report, "Fooled us").trim()).toBe("No decoy got past the reviewer.");
  });

  it("reports what went wrong, with outside text made harmless", () => {
    const report = renderReport(
      [
        entry("run.waiting", null, { reason: "Error: fetch failed", delayMs: 60_000 }),
        entry("run.resumed", null, {}),
        entry("issue.failed", null, { issueKey: "K4", error: "<b>boom</b>\n# title" }),
        entry("issue.skipped", null, { issueKey: "K5", reason: "a pull request exists" }),
        entry("issue.note", null, { issueKey: "K6", note: "no decoy" }),
        entry("handoff", null, { from: "Scout", to: "Tirion", summary: "one issue picked" }),
      ],
      "# not a heading\n<script>",
    );
    const wrong = report.split("## What went wrong")[1]?.split("\n## ")[0] ?? "";
    expect(wrong).toContain("- Waited: Error: fetch failed");
    expect(wrong).toContain("- Restarts after an interruption: 1");
    expect(wrong).toContain("- K4 (failed): \\<b\\>boom\\</b\\> # title");
    expect(wrong).toContain("### Notes\n\n- 1 issue was skipped, because a pull request already exists.\n  - K5");
    expect(wrong).toContain("- K6 (note): no decoy");
    expect(section(report, "Summary")).toContain("\\# not a heading\n\\<script\\>");
    expect(report).not.toContain("one issue picked");
  });

  it("counts who did what in one table, leaving out zeros", () => {
    const scouted = (issueKey: string, decision: string) =>
      entry("scout.decided", null, { issueKey, decision, answered: true });
    const report = renderReport([
      scouted("K1", "fix"),
      scouted("K1", "fix"),
      scouted("K2", "fix"),
      scouted("K3", "human"),
      entry("tirion.run", null, { issueKey: "K1" }),
      reviewed("d1", "refuse", "bug"),
      revealed("d1", "decoy", "logical"),
    ]);
    const crew = section(report, "Crew");
    expect(crew).toContain("| Scout | briefed for a fix | 2 |");
    expect(crew).toContain("| Scout | sent to a human | 1 |");
    expect(crew).toContain("| Tirion | fix attempts | 1 |");
    expect(crew).toContain("| Inspector | decoys planted (broken on purpose) | 1 |");
    expect(crew).toContain("| Skeptic | changes refused | 1 |");
    expect(crew).not.toContain("| 0 |");
  });

  it("gives each issue one line, links the pull request and drops the rule prefix", () => {
    const parked = (issueKey: string, reason: string) =>
      entry("issue.parked", null, { issueKey, rule: "typescript:S2", file: "src/b.ts", reason });
    const report = renderReport([
      fixed("r1", "K1", { rule: "typescript:S1128" }),
      reviewed("r1", "approve", "ok"),
      entry("case.pr", "r1", { url: "https://example.invalid/pull/7", number: 7 }),
      entry("case.gate", "r1", { status: "OK" }),
      fixed("r2", "K2"),
      reviewed("r2", "refuse", "unsafe"),
      parked("K2", "the rework was refused: still unsafe"),
      parked("K3", `long ${"x".repeat(500)}`),
    ]);
    expect(section(report, "Ready for you")).toContain("| [#7](https://example.invalid/pull/7) | S1128 |");
    const opened = entry("case.pr", "r1", { url: "https://example.invalid/pull/7", number: 7 });
    const summarised = renderReport([opened], "#7 is ready, not #8.");
    expect(section(summarised, "Summary")).toContain("[#7](https://example.invalid/pull/7) is ready, not #8.");
    const human = section(report, "Needs a human").trim().split("\n");
    expect(human).toHaveLength(2);
    expect(human.join("\n")).toContain("- src/b.ts, S1 (K2): the rework was refused: still unsafe");
    expect(human.join("\n")).toContain("- src/b.ts, S2 (K3): long x");
    expect(human.every((line) => line.length < 300)).toBe(true);
  });

  it("shows the lines of the last push and one note for each pull request with a warning", () => {
    const opened = (id: string, number: number, more: Record<string, JsonValue>) =>
      entry("case.pr", id, { url: `https://example.invalid/pull/${number}`, number, added: 3, removed: 1, ...more });
    const report = renderReport([
      fixed("r1", "K1"),
      opened("r1", 1, { warning: `Note that ${"x".repeat(300)}` }),
      entry("case.gate", "r1", { status: "OK" }),
      fixed("r2", "K2"),
      opened("r2", 2, {}),
      entry("case.gatePushed", "r2", { added: 5, removed: 2 }),
      entry("case.gate", "r2", { status: "OK" }),
    ]);
    expect(section(report, "Ready for you")).toContain("| +3 -1 |");
    expect(section(report, "Ready for you")).toContain("| +5 -2 |");
    const notes = section(report, "Tirion's notes").trim().split("\n");
    expect(notes).toEqual([`- [#1](https://example.invalid/pull/1): Note that ${"x".repeat(187)}...`]);
    expect(renderReport([])).not.toContain("Tirion's notes");
  });

  it.each<[JsonValue, string]>([
    ["unsafe", "unsafe"],
    [{ text: "unsafe" }, '{"text":"unsafe"}'],
    [7, "7"],
    [null, "not recorded"],
  ])("shows the first reason %j of a reworked fix", (reason, shown) => {
    const report = renderReport([
      entry("case.reviewed", "r1", { verdict: "refuse", reason, answered: true, testsPassed: true }),
      revealed("r1", "real"),
      entry("case.reworkReviewed", "r1", { verdict: "approve", answered: true }),
    ]);
    expect(section(report, "Refused, then reworked")).toContain(`First reason: ${shown}`);
  });

  it("cuts a long decoy diff to 20 lines", () => {
    const added = Array.from({ length: 40 }, (_, n) => `+line ${n}`).join("\n");
    const report = renderReport([
      revealed("r1", "real", null, { diff: "" }),
      reviewed("d1", "approve", "ok"),
      revealed("d1", "decoy", "logical", { diff: `@@ -0,0 +1,40 @@\n${added}` }),
    ]);
    const block = section(report, "Fooled us").split("```diff\n")[1]?.split("\n```")[0]?.split("\n");
    expect(block).toHaveLength(20);
    expect(block?.at(-1)).toBe("...");
  });

  it("groups the same problem on many issues into one line", () => {
    const notes = ["K1", "K2", "K3", "K4", "K5"].map((issueKey) => entry("issue.note", null, { issueKey, note: "no decoy" }));
    const wrong = section(renderReport(notes), "What went wrong").trim();
    expect(wrong).toBe("- 5 issues (note): no decoy, for example K1, K2, K3");
  });

  it("says what is missing instead of inventing it", () => {
    const report = renderReport([entry("case.fixed", "r1", { issueKey: "K1", rule: "S1", costUsd: null })]);
    expect(section(report, "Needs a human")).toContain("- S1 (K1): no pull request, review: not reviewed (cost unknown)");
  });

  it("puts missing decoys, missing controls and skipped issues in plain words under Notes", () => {
    const note = (issueKey: string, text: string) => entry("issue.note", null, { issueKey, note: text });
    const none = "no decoy: no fault on a changed line was caught by a test";
    const report = renderReport(
      [
        note("K1", none),
        note("K1", none),
        note("K2", none),
        note("K3", "the search for a decoy passed its time limit, so there is none"),
        note("K3", none),
        note("K4", "no control: no harmless edit on a changed line"),
      ],
      undefined,
      new Map([["K1", { rule: "typescript:S1128", file: "src/a.ts", message: "m" }]]),
    );
    const wrong = report.split("## What went wrong")[1] ?? "";
    expect(wrong).toContain("Nothing.\n\n### Notes");
    expect(wrong).toContain("- No bug could be planted in 2 fixes, because no test would have caught it.\n  - src/a.ts, S1128 (K1)\n  - K2");
    expect(wrong).toContain("- No bug was planted in 1 fix, because the search for one ran out of time.\n  - K3");
    expect(wrong).toContain("- No harmless edit could be made in 1 fix, because none fitted the changed lines."); 
    expect(section(report, "Cost and time")).toContain("Total cost: $0.0000");
  });
});
