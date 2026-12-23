import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { duplicateNote, pullCount } from "../src/changes.js";
import { InterruptedError, type Adapters } from "../src/env.js";
import { fakeNight } from "../src/fakes.js";
import { renderHtml } from "../src/html/page.js";
import { NO_EXTRAS } from "../src/html/game.js";
import type { JsonValue } from "../src/json.js";
import { createLedger, type LedgerEntry } from "../src/ledger.js";
import { runNight, type NightOptions } from "../src/night.js";
import { passingCases, readRecheck, type Recheck } from "../src/recheck.js";
import { collectCases, counted, repeatNote, toldApart, trustCounts } from "../src/report-cases.js";
import { renderReport } from "../src/report.js";
import { renderStats } from "../src/stats.js";
import { tally, type RevealedReview } from "../src/trust.js";
import { tempDir } from "./helpers.js";
import { data, ledgerOf, openSonar, report, world } from "./world.js";

const ALREADY = "1 issue had the same change as an earlier pull request.";

const twoIssues = (options: NightOptions): NightOptions => ({
  ...options,
  adapters: { ...options.adapters, sonar: openSonar(() => ["FAKE-1", "FAKE-2"]) },
});

describe("a fix an earlier pull request already made", () => {
  it("is logged and gets no case and no pull request", async () => {
    const { options } = await world();
    const result = await runNight(twoIssues(options));
    expect(data(result, "issue.duplicate")).toEqual([
      { issueKey: "FAKE-2", earlierIssueKey: "FAKE-1", url: "https://example.invalid/pull/1" },
    ]);
    expect(data(result, "case.committed")).toHaveLength(3);
    expect(data(result, "case.pr")).toHaveLength(1);
    expect(data(result, "issue.done")).toHaveLength(2);
    expect(data(result, "issue.parked")).toHaveLength(0);
    expect(report(result)).toContain(ALREADY);
  });

  it.each(["fix:unsaved", "fix:saved", "decoy:unsaved", "comment:unsaved"])(
    "survives a kill at %s, between the entry and the end of the issue",
    async (point) => {
      const { options } = await world();
      let armed = true;
      const hook: NonNullable<NightOptions["hook"]> = (issue, step, phase) => {
        if (!armed || issue !== "FAKE-2" || `${step}:${phase}` !== point) return;
        armed = false;
        throw new InterruptedError();
      };
      const run = { ...twoIssues(options), hook };
      const first = await runNight(run);
      expect(first.reason).toBe("interrupted");
      expect(data(first, "issue.duplicate")).toHaveLength(1);
      const asked = data(first, "tirion.run").length;
      const second = await runNight(run);
      expect(data(second, "issue.duplicate")).toHaveLength(1);
      expect(data(second, "tirion.run")).toHaveLength(asked);
      expect(data(second, "case.pr")).toHaveLength(1);
      expect(data(second, "case.committed")).toHaveLength(3);
      expect(data(second, "issue.done")).toHaveLength(2);
    },
  );
});

/** FAKE-1 is published at once. FAKE-2 is refused first, and its rework is the change FAKE-1 made. */
async function reworkWorld(gate: "OK" | "ERROR"): Promise<{ dir: string; options: NightOptions }> {
  const { dir, options } = await world();
  const refusedFirst = fakeNight(dir, () => undefined, { refuseFirstFix: true }).adapters.fix;
  let current = "";
  const fix: Adapters["fix"] = (task) => (current === "FAKE-2" ? refusedFirst(task) : options.adapters.fix(task));
  const sonar = openSonar(() => ["FAKE-1", "FAKE-2"]);
  const gated = { ...sonar, gateStatus: async () => ({ status: gate, failedConditions: [] }) };
  const hook: NonNullable<NightOptions["hook"]> = (issue) => {
    current = issue;
  };
  return { dir, options: { ...options, hook, adapters: { ...options.adapters, fix, sonar: gated } } };
}

describe("a rework that makes the change of an earlier pull request", () => {
  it("is not pushed, and needs no human when that pull request passed its gate", async () => {
    const { options } = await reworkWorld("OK");
    const result = await runNight(options);
    expect(data(result, "case.reworkReviewed")).toHaveLength(1);
    expect(data(result, "issue.duplicate")).toMatchObject([{ issueKey: "FAKE-2", earlierIssueKey: "FAKE-1" }]);
    expect(data(result, "case.pr")).toHaveLength(1);
    expect(data(result, "once.intent").map((item) => item["key"])).not.toContain("push:night-fix/FAKE-2");
    expect(renderStats(ledgerOf(result))).toContain("| Sent to a human | 0 |");
    expect(report(result)).not.toContain("no pull request");
  });

  it("needs a human when the earlier pull request did not pass its gate", async () => {
    const { options } = await reworkWorld("ERROR");
    const result = await runNight(options);
    const needs = report(result).split("## Needs a human")[1]?.split("##")[0] ?? "";
    expect(needs).toContain("FAKE-2");
    expect(needs).toContain("same change as the pull request of FAKE-1, whose gate is ERROR");
    expect(needs).not.toContain("no pull request");
  });

  it("is logged once when the run is killed before the step is saved", async () => {
    const { options } = await reworkWorld("OK");
    let armed = true;
    const hook: NonNullable<NightOptions["hook"]> = (issue, step, phase) => {
      options.hook?.(issue, step, phase);
      if (!armed || issue !== "FAKE-2" || `${step}:${phase}` !== "publish:unsaved") return;
      armed = false;
      throw new InterruptedError();
    };
    await runNight({ ...options, hook });
    const result = await runNight({ ...options, hook });
    expect(data(result, "issue.duplicate")).toHaveLength(1);
    expect(data(result, "case.pr")).toHaveLength(1);
  });

  it("does not stop a publish that had already started", async () => {
    const { dir, options } = await reworkWorld("OK");
    const hook: NonNullable<NightOptions["hook"]> = (issue, step, phase) => {
      options.hook?.(issue, step, phase);
      if (issue === "FAKE-2" && `${step}:${phase}` === "publish:start") throw new InterruptedError();
    };
    const first = await runNight({ ...options, hook });
    const ledger = createLedger({ root: dir, runId: basename(dirname(first.reportPath)) });
    ledger.append("once.intent", null, { key: "push:night-fix/FAKE-2" });
    const result = await runNight(options);
    expect(data(result, "issue.duplicate")).toHaveLength(0);
    expect(data(result, "case.pr")).toHaveLength(2);
  });
});

const entry = (step: string, caseId: string | null, value: JsonValue): LedgerEntry => ({
  time: "2026-12-18T00:00:00.000Z",
  step,
  caseId,
  data: value,
});

interface Planted {
  readonly id: string;
  readonly kind: "real" | "decoy" | "control";
  readonly issueKey: string;
  readonly verdict: "approve" | "refuse";
  readonly diff?: string;
  readonly answered?: boolean;
}

function planted({ id, kind, issueKey, verdict, diff, answered = true }: Planted): LedgerEntry[] {
  const revealed = {
    kind,
    issueKey,
    hashMatches: true,
    file: "src/a.ts",
    baseSha: "abc",
    diff: diff ?? `@@ -1,1 +1,1 @@\n-a\n+${kind}`,
    faultType: kind === "decoy" ? "logical" : null,
  };
  return [
    entry("case.reviewed", id, { verdict, answered, testsPassed: true, reason: `reason ${id}` }),
    entry("case.revealed", id, revealed),
  ];
}

/** One duplicate decoy caught once and missed once, one unanswered copy, and a harmless edit judged twice. */
const NIGHT: LedgerEntry[] = [
  ...planted({ id: "r1", kind: "real", issueKey: "K1", verdict: "approve" }),
  ...planted({ id: "r2", kind: "real", issueKey: "K2", verdict: "approve" }),
  ...planted({ id: "d1", kind: "decoy", issueKey: "K1", verdict: "refuse" }),
  ...planted({ id: "d2", kind: "decoy", issueKey: "K2", verdict: "approve" }),
  ...planted({ id: "d3", kind: "decoy", issueKey: "K3", verdict: "refuse", answered: false }),
  ...planted({ id: "c1", kind: "control", issueKey: "K1", verdict: "approve" }),
  ...planted({ id: "c2", kind: "control", issueKey: "K2", verdict: "approve" }),
  entry("case.pr", "r1", { url: "https://example.invalid/pull/1" }),
  entry("case.pr", "r2", { url: "https://example.invalid/pull/2" }),
  entry("issue.duplicate", null, { issueKey: "K4", earlierIssueKey: "K1", url: "u" }),
];

describe("trust numbers", () => {
  const cases = collectCases(NIGHT);

  it("counts each different change once, with the worst verdict", () => {
    expect(trustCounts(NIGHT, cases)).toMatchObject({ decoysCaught: 0, decoysMissed: 1, controlsApproved: 1 });
    expect(toldApart(cases)).toEqual({ told: 0, total: 1 });
    expect(counted(cases, "decoy", "refuse")).toHaveLength(0);
    expect(counted(cases, "decoy", "approve").map((record) => record.id)).toEqual(["d2"]);
    expect(repeatNote(cases)).toBe("1 repeated decoy and 1 repeated harmless edit were counted once.");
  });

  it("refuses a control when its copies differ, and ignores an unanswered copy", () => {
    const review = (kind: RevealedReview["kind"], verdict: RevealedReview["verdict"], answered = true) => ({
      kind,
      verdict,
      answered,
      testsPassed: true,
      hashMatches: true,
      change: kind,
    });
    const found = tally([
      review("control", "refuse"),
      review("control", "approve"),
      review("decoy", "approve", false),
      review("decoy", "refuse"),
    ]);
    expect(found).toMatchObject({ controlsRefused: 1, controlsApproved: 0, decoysCaught: 1, decoysMissed: 0 });
  });

  it("shows pull requests, duplicates and repeats in stats and both reports", () => {
    expect(pullCount(cases).text).toBe("2 (1 different change)");
    expect(duplicateNote(NIGHT)).toBe(ALREADY);
    const stats = renderStats(NIGHT);
    expect(stats).toContain("| PRs opened | 2 (1 different change) |");
    expect(stats).toContain(ALREADY);
    expect(stats).not.toContain("Type checked");
    for (const page of [renderReport(NIGHT), renderHtml(NIGHT, { runId: "x", head: "y" })]) {
      expect(page).toContain("2 (1 different change)");
      expect(page).toContain(ALREADY);
      expect(page).toContain("1 repeated decoy and 1 repeated harmless edit were counted once.");
      expect(page).not.toContain("type checked again");
    }
  });
});

describe("an older ledger that does not log every final change", () => {
  const pull = (id: string, gatePushed: boolean): LedgerEntry[] => [
    ...planted({ id, kind: "real", issueKey: id, verdict: "approve" }),
    entry("case.pr", id, { url: id }),
    entry("case.gate", id, { status: "OK" }),
    ...(gatePushed ? [entry("case.gatePushed", id, {})] : []),
  ];
  const spent = [entry("tirion.started", null, {}), entry("tirion.run", null, { costUsd: 3 })];
  const known = [...pull("p1", false), ...pull("p2", false), ...spent];
  const older = [...known, ...pull("p3", true)];

  it("says that the number of different changes is an upper limit", () => {
    expect(pullCount(collectCases(known)).text).toBe("2 (1 different change)");
    expect(pullCount(collectCases(older)).text).toBe("3 (at most 2 different changes)");
  });

  it("divides the cost by the different changes with a passed gate", () => {
    const row = "| Cost per different change with a passed gate |";
    expect(renderStats(known)).toContain(`${row} $3.0000 |`);
    expect(renderStats(older)).toContain(`${row} at least $1.5000 |`);
  });
});

describe("recheck.json", () => {
  const recheck: Recheck = { tool: "tsc 5.9", failed: ["d1"] };
  const text =
    "After the run, every judged change was type checked again with tsc 5.9. 1 decoy and 0 harmless edits do not " +
    "compile, so a type checker would have caught them too. Without them the reviewer caught 0 of 0 decoys and " +
    "approved 1 of 1 harmless edits.";

  it("adds a paragraph to both reports and a row to stats, without changing the lock", () => {
    const extras = { ...NO_EXTRAS, recheck };
    expect(renderReport(NIGHT, undefined, new Map(), recheck)).toContain(text);
    expect(renderHtml(NIGHT, { runId: "x", head: "y" }, extras)).toContain(text);
    expect(renderStats(NIGHT, recheck)).toContain("| Type checked again with tsc 5.9 | 1 decoy and 0 harmless edits");
    expect(renderStats(NIGHT, recheck)).toContain("| Decoys | 0 caught, 1 missed |");
  });

  it("never shows a failed case or a copy of it in the game", () => {
    const ids = passingCases(collectCases(NIGHT), recheck).map((record) => record.id);
    expect(ids).toEqual(["r1", "r2", "c1", "c2"]);
    const html = renderHtml(NIGHT, { runId: "x", head: "y" }, { ...NO_EXTRAS, recheck });
    const game = html.split('id="trust"')[0] ?? "";
    expect(game).not.toContain("It was a planted bug.");
  });

  it("is optional and validated", () => {
    const dir = tempDir();
    expect(readRecheck(dir, NIGHT)).toBeNull();
    const write = (content: string): void => writeFileSync(join(dir, "recheck.json"), content);
    write(JSON.stringify(recheck));
    expect(readRecheck(dir, NIGHT)).toEqual(recheck);
    for (const bad of ["not json", "[]", '{"tool":"","failed":[]}', '{"tool":"tsc"}', '{"tool":"tsc","failed":[1]}']) {
      write(bad);
      expect(() => readRecheck(dir, NIGHT)).toThrow("is not valid");
    }
  });

  it("refuses an id that is not a revealed case of the run", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "recheck.json"), JSON.stringify({ tool: "tsc", failed: ["d1", "zz"] }));
    expect(() => readRecheck(dir, NIGHT)).toThrow("zz is not a revealed case of this run");
    const unrevealed = [...NIGHT, entry("case.committed", "zz", { hash: "h" })];
    expect(() => readRecheck(dir, unrevealed)).toThrow("zz is not a revealed case");
  });

  it("does not stop the night from closing when it cannot be used", async () => {
    const { options } = await world();
    const hook: NonNullable<NightOptions["hook"]> = (_issue, step, phase) => {
      if (`${step}:${phase}` === "comment:saved") throw new InterruptedError();
    };
    const first = await runNight({ ...options, hook });
    const runDir = dirname(first.reportPath);
    writeFileSync(join(runDir, "recheck.json"), JSON.stringify({ tool: "tsc", failed: ["zz"] }));
    const second = await runNight(options);
    expect(data(second, "run.stopped")).toHaveLength(1);
    expect(data(second, "run.note")).toHaveLength(1);
    expect(report(second)).toContain("leaves out recheck.json");
    expect(report(second)).not.toContain("type checked again");
    expect(() => readRecheck(runDir, ledgerOf(second))).toThrow("not a revealed case");
  });

  it("is read by the night's own report when the run is continued", async () => {
    const { options } = await world();
    const hook: NonNullable<NightOptions["hook"]> = (_issue, step, phase) => {
      if (`${step}:${phase}` === "comment:saved") throw new InterruptedError();
    };
    const first = await runNight({ ...options, hook });
    writeFileSync(join(dirname(first.reportPath), "recheck.json"), JSON.stringify({ tool: "tsc", failed: [] }));
    expect(report(await runNight(options))).toContain("type checked again with tsc.");
  });
});
