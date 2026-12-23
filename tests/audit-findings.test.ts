import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { InterruptedError } from "../src/env.js";
import { makeControl } from "../src/inspector.js";
import type { JsonValue } from "../src/json.js";
import { createLedger, type LedgerEntry } from "../src/ledger.js";
import { runNight } from "../src/night.js";
import { renderReport } from "../src/report.js";
import { activeFile } from "../src/run-setup.js";
import { renderStats } from "../src/stats.js";
import { writeJson } from "../src/store.js";
import { addedErrors, createCopyTypeCheck } from "../src/typecheck.js";
import { verifyRun } from "../src/verify-run.js";
import { tempDir, writeFiles } from "./helpers.js";
import { data, fakeClock, ledgerOf, world } from "./world.js";

const at = (step: string, caseId: string | null, value: JsonValue = {}, time = "00:00"): LedgerEntry => ({
  time: `2026-12-22T${time}:00.000Z`,
  step,
  caseId,
  data: value,
});

function caseOf(id: string, kind: string, issueKey: string, verdict: string, faultType: string | null = null) {
  return [
    at("case.reviewed", id, { verdict, reason: `${id} reason`, answered: true, testsPassed: true }),
    at("case.revealed", id, { kind, faultType, issueKey, hashMatches: true }),
  ];
}

/** K1 is told apart. K2's reviewer refused both, then approved the rework. */
const LEDGER: LedgerEntry[] = [
  at("run.start", null, { unknownRunUsd: 1 }),
  at("tirion.started", null),
  at("tirion.run", null, { costUsd: 2 }, "00:05"),
  ...caseOf("r1", "real", "K1", "approve"),
  ...caseOf("d1", "decoy", "K1", "refuse", "logical"),
  ...caseOf("r2", "real", "K2", "refuse"),
  ...caseOf("d2", "decoy", "K2", "refuse", "logical"),
  ...caseOf("d3", "decoy", "K3", "approve", "negation"),
  at("case.fixed", "r2", { issueKey: "K2", accepted: true, costUsd: 1, durationMs: 1 }),
  at("case.reworkReviewed", "r2", { verdict: "approve", answered: true }),
  at("case.pr", "r2", { number: 4, url: "u" }),
  at("case.gate", "r2", { status: "OK" }),
  at("issue.done", null, { issueKey: "K2" }, "00:10"),
];

describe("the stricter trust numbers", () => {
  it("shows what was told apart, the fault types and a refusal before the rework", () => {
    const report = renderReport(LEDGER);
    expect(report).toContain("- Decoys told apart: 1 of 3");
    expect(report).toContain("| logical | 2 | 0 |\n| negation | 0 | 1 |");
    expect(report).toContain("refused once, approved after a rework. First reason: r2 reason");
  });

  it("puts the same numbers in one table", () => {
    const table = renderStats(LEDGER);
    for (const row of [
      "| Start | 2026-12-22 05:30 IST |",
      "| Active time | 0.2 hours |",
      "| Issues handled | 1 |",
      "| Tirion runs | 1 |",
      "| PRs opened | 1 |",
      "| First quality gate | 1 passed, 0 failed |",
      "| Decoys | 2 caught, 1 missed |",
      "| Told apart | 1 of 3 |",
      "| Fixes refused at first, rescued by a rework | 1 refused, 1 rescued |",
      "| Cost per different change with a passed gate | $2.0000 |",
    ]) {
      expect(table).toContain(row);
    }
    expect(renderStats([])).toContain("| Start | unknown |");
  });
});

describe("a kill between the commitments and the saved step", () => {
  it("still reveals the committed cases when the time limit ends the run", async () => {
    const { dir, options } = await world();
    const time = fakeClock();
    const timed = { ...options, clock: time.clock, sleep: time.sleep };
    const controller = new AbortController();
    const hook = (_issue: string, step: string, phase: string): void => {
      if (step !== "commit" || phase !== "unsaved") return;
      controller.abort();
      throw new InterruptedError();
    };
    const first = await runNight({ ...timed, signal: controller.signal, hook });
    expect(data(first, "case.committed")).toHaveLength(3);
    await time.sleep(2 * 3_600_000);
    const result = await runNight(timed);
    expect(result.reason).toBe("time limit");
    expect(data(result, "case.revealed").map((item) => item["hashMatches"])).toEqual([true, true, true]);
    expect(ledgerOf(result).some((entry) => entry.step === "issue.abandoned")).toBe(true);
    const checked = verifyRun(dir, result.runId);
    expect(checked.text).toContain("Run state: finished\nAnchors: not checked\nNo problems found.");
  });

  it("says that an unfinished run is unfinished, and counts the anchors", async () => {
    const { dir, options } = await world();
    const controller = new AbortController();
    controller.abort();
    const result = await runNight({ ...options, signal: controller.signal });
    const head = /Ledger head: (\w+)/.exec(verifyRun(dir, result.runId).text)?.[1];
    const checked = verifyRun(dir, result.runId, `Ledger head: ${head}`);
    expect(checked).toMatchObject({ ok: true, text: expect.stringContaining("Run state: unfinished or cut short\nAnchors: checked 1") });
  });

  function ledgerWith(steps: readonly string[], active: boolean): string {
    const root = tempDir();
    const ledger = createLedger({ root, runId: "r", secrets: [] });
    for (const step of steps) ledger.append(step, null, {});
    if (active) writeJson(activeFile(root, "night"), { runId: "r" });
    return verifyRun(root, "r").text;
  }

  it("does not call a run without run.stopped finished, and keeps the problem", () => {
    const text = ledgerWith(["run.start"], false);
    expect(text).toContain("Run state: unfinished or cut short\n");
    expect(text).toContain("- the run is finished but has no run.stopped");
  });

  it("calls a stopped run unfinished while a mode still names it", () => {
    expect(ledgerWith(["run.start", "run.stopped"], true)).toContain("Run state: unfinished\n");
  });
});

describe("type errors", () => {
  it("counts only the errors the real fix does not have", () => {
    expect(addedErrors(["a", "b"], ["b", "a"])).toEqual([]);
    expect(addedErrors(["a"], ["a", "a", "c"])).toEqual(["a", "c"]);
  });

  function project(config: string): string {
    const dir = tempDir();
    writeFiles(dir, { "src/a.ts": "export const a: number = 1;\n", "tsconfig.json": config });
    return dir;
  }

  const check = (repoDir: string, file = "src/a.ts") =>
    createCopyTypeCheck({ repoDir, file, modulesDir: resolve("node_modules") });

  it("uses the target's compiler on a copy", async () => {
    const typeCheck = check(project('{"compilerOptions":{"strict":true,"types":[]},"include":["src"]}'));
    expect(await typeCheck("export const a: number = 2;\n")).toEqual([]);
    const errors = await typeCheck('export const a: number = "2";\n');
    expect(errors).toEqual([expect.stringMatching(/^src\/a\.ts TS2322 /)]);
  });

  it("cannot check without a tsconfig.json, or a file the project leaves out", async () => {
    const bare = tempDir();
    writeFiles(bare, { "src/a.ts": "export {};\n" });
    expect(await check(bare)("export {};\n")).toBeNull();
    const other = project('{"compilerOptions":{"types":[]},"files":["src/a.ts"]}');
    writeFiles(other, { [join("src", "b.ts")]: "export {};\n" });
    expect(await check(other, "src/b.ts")("export {};\n")).toBeNull();
  });

  const fix = { file: "a.ts", before: "", after: "export function f(a: number) {\n  return a + 1;\n}" };
  const runTests = async () => ({ passed: true, failingFiles: [] });

  it("uses no control that adds a type error, and says when it could not check", async () => {
    const strict = async (source: string) => (source === fix.after ? [] : ["new error"]);
    expect(await makeControl(fix, { seed: "s", runTests, typeCheck: strict })).toBeNull();
    let unchecked = 0;
    const made = await makeControl(fix, { seed: "s", runTests, onUnchecked: () => (unchecked += 1) });
    expect(made).not.toBeNull();
    expect(unchecked).toBe(1);
  });
});
