import { describe, expect, it } from "vitest";
import type { JsonValue } from "../src/json.js";
import type { LedgerEntry } from "../src/ledger.js";
import { renderReport } from "../src/report.js";

const entry = (step: string, caseId: string | null, data: JsonValue): LedgerEntry => ({
  time: "t",
  step,
  caseId,
  data,
});

const reviewed = (id: string, verdict: string, reason: string, answered = true) =>
  entry("case.reviewed", id, { verdict, reason, answered, costUsd: 0.001, durationMs: 500 });
const revealed = (id: string, kind: string, faultType: string | null = null) =>
  entry("case.revealed", id, { kind, faultType, hashMatches: id !== "bad" });

describe("renderReport", () => {
  it("lists missed decoys, refused controls and cost per fix", () => {
    const report = renderReport([
      entry("once.intent", null, { key: "k" }),
      entry("case.fixed", "r1", { issueKey: "K1", rule: "S1", costUsd: 0.02, durationMs: 1500 }),
      reviewed("r1", "approve", "ok"),
      reviewed("r1", "approve", "ok"),
      revealed("r1", "real"),
      entry("case.pr", "r1", { url: "https://example.invalid/pr/1" }),
      entry("case.gate", "r1", { status: "OK" }),
      reviewed("d1", "approve", "looks | fine\n## fake"),
      revealed("d1", "decoy", "logical"),
      reviewed("d2", "refuse", "bug", false),
      revealed("d2", "decoy", "negation"),
      reviewed("c1", "refuse", "too risky"),
      revealed("c1", "control"),
      reviewed("bad", "approve", "ok"),
      revealed("bad", "control"),
      reviewed("hidden", "approve", "ok"),
      entry("run.stopped", null, { reason: "time limit" }),
    ]);
    expect(report).toContain("Run stopped: time limit");
    expect(report).toContain("- Decoys: 0 caught, 1 missed");
    expect(report).toContain("- Controls: 1 approved, 1 refused");
    expect(report).toContain("- Unlocked: no");
    expect(report).toContain("left out of the counts and the bound): 1 (decoys 1, controls 0, real fixes 0)");
    expect(report).toContain("Hash mismatches at reveal: 1");
    expect(report).toContain("Cases not yet revealed: 1");
    expect(report).toContain("- d1 (logical): looks \\| fine ## fake");
    expect(report).toContain("- c1: too risky");
    expect(report).toContain("| r1 | S1 | approve | https://example.invalid/pr/1 | OK | $0.0210 | 2.0 s |");
  });

  it("shows both gate results, what needs a human and failed issues", () => {
    const condition = { metric: "new_coverage", comparator: "LT", threshold: "80", actual: "50" };
    const report = renderReport([
      entry("case.fixed", "r1", { issueKey: "K1", rule: "S1", accepted: true, costUsd: 0.02, durationMs: 1000 }),
      reviewed("r1", "approve", "ok"),
      entry("case.pr", "r1", { url: "https://example.invalid/pr/1" }),
      entry("case.gate", "r1", { status: "ERROR", failedConditions: [] }),
      entry("case.gateFix", "r1", { accepted: true, costUsd: 0.03, durationMs: 1000 }),
      entry("case.regate", "r1", { status: "ERROR", failedConditions: [condition] }),
      entry("case.fixed", "r2", { issueKey: "K2", rule: "S1", accepted: false, costUsd: 0, durationMs: 1 }),
      entry("case.fixed", "r3", { issueKey: "K3", rule: "S1", accepted: true, costUsd: 0, durationMs: 1 }),
      reviewed("r3", "refuse", "down", false),
      entry("issue.failed", null, { issueKey: "K4", error: "boom" }),
      entry("issue.skipped", null, { issueKey: "K5", reason: "a pull request exists" }),
    ]);
    expect(report).toContain("| ERROR then ERROR | $0.0510 |");
    expect(report).toContain("- K1: gate ERROR then ERROR, new_coverage 50 (LT 80)");
    expect(report).toContain("- K2: no accepted fix");
    expect(report).toContain("- K3: no pull request, review: refuse (no answer)");
    expect(report).toContain("- K4 (failed): boom");
    expect(report).toContain("- K5 (skipped): a pull request exists");
  });

  it("says what is missing instead of inventing it", () => {
    const report = renderReport([entry("case.fixed", "r1", { rule: "S1", costUsd: null })]);
    expect(report).toContain("| r1 | S1 | not reviewed | none | NONE | unknown | unknown |");
    expect(report).toContain("Run stopped: not recorded");
  });

  it("handles an empty ledger", () => {
    const report = renderReport([]);
    expect(report).toContain("100.0%");
    expect(report).toContain("## Fixes\n\nNone.");
  });
});
