import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Config } from "../src/config.js";
import { InterruptedError, type Adapters } from "../src/env.js";
import { FAKE_ISSUE, fakeNight, fakeTestRunner, readLines, setUpFakeWorld } from "../src/fakes.js";
import type { LedgerEntry } from "../src/ledger.js";
import { isTransient } from "../src/errors.js";
import { runNight, type NightOptions, type NightResult } from "../src/night.js";
import { selectIssues } from "../src/queue.js";
import type { GateResult, SonarClient, SonarIssue } from "../src/sonar.js";
import { isRecord, parseJson, type JsonRecord } from "../src/json.js";
import { tempDir } from "./helpers.js";

async function world(): Promise<{ dir: string; options: NightOptions }> {
  const dir = tempDir();
  await setUpFakeWorld(dir);
  return { dir, options: fakeNight(dir, () => undefined) };
}

function withAdapters(options: NightOptions, adapters: Partial<Adapters>): NightOptions {
  return { ...options, adapters: { ...options.adapters, ...adapters } };
}

function withConfig(options: NightOptions, config: Partial<Config>): NightOptions {
  return { ...options, config: { ...options.config, ...config } };
}

function ledgerOf(result: NightResult): LedgerEntry[] {
  const path = join(result.reportPath, "..", "ledger.jsonl");
  return readLines(path).map((line) => parseJson(line) as LedgerEntry);
}

function data(result: NightResult, step: string): JsonRecord[] {
  return ledgerOf(result)
    .filter((entry) => entry.step === step)
    .map((entry) => (isRecord(entry.data) ? entry.data : {}));
}

const report = (result: NightResult): string => readFileSync(result.reportPath, "utf8");

/** Any number of issues, each passing its gate at once. */
function openSonar(keys: readonly string[], gate: GateResult["status"] = "OK"): SonarClient {
  const issues: SonarIssue[] = keys.map((key, index) => ({ ...FAKE_ISSUE, key, line: index + 1 }));
  return {
    listIssues: async () => issues,
    analysis: async () => ({ commit: null, date: "2999-01-01T00:00:00Z" }),
    gateStatus: async () => ({ status: gate, failedConditions: [] }),
  };
}

function fakeClock(): Pick<NightOptions, "clock" | "sleep"> & { waits: number[] } {
  let now = Date.parse("2026-12-23T00:00:00Z");
  const waits: number[] = [];
  return {
    waits,
    clock: () => new Date(now),
    sleep: async (ms) => {
      waits.push(ms);
      now += ms;
    },
  };
}

describe("a night", () => {
  it("takes one issue to a pull request, a second gate pass and a reveal with matching hashes", async () => {
    const { dir, options } = await world();
    const result = await runNight(options);
    expect(result.reason).toBe("queue empty");
    const steps = ledgerOf(result).map((entry) => entry.step);
    expect(steps.indexOf("run.start")).toBeLessThan(steps.indexOf("tirion.started"));
    const seedSha256 = createHash("sha256").update("plug-test").digest("hex");
    expect(data(result, "run.start")[0]).toMatchObject({
      seedSha256,
      models: { fixer: "fake-model", scout: "fake-skeptic", skeptic: "fake-skeptic", reporter: "fake-skeptic" },
      versions: { fake: "yes" },
      paceMinutes: 0,
      limits: { hours: 1, usd: 5 },
      excludePaths: [],
      lockThreshold: expect.stringMatching(/10% or less.*10 controls.*80%.*hash mismatch/),
    });
    expect(data(result, "run.start")[0]).not.toHaveProperty("seed");
    expect(data(result, "run.stopped")[0]).toMatchObject({ seed: "plug-test" });
    expect(report(result)).toMatch(/## Summary\n\nThe lock is closed/);
    expect(data(result, "case.revealed").map((entry) => entry["kind"]).sort()).toEqual(["control", "decoy", "real"]);
    expect(data(result, "case.revealed").every((entry) => entry["hashMatches"] === true)).toBe(true);
    expect(data(result, "case.gate")[0]).toMatchObject({ status: "ERROR" });
    expect(data(result, "case.regate")[0]).toMatchObject({ status: "OK" });
    expect(data(result, "run.heartbeat")).not.toHaveLength(0);
    expect(report(result)).toContain("| ERROR then OK | $0.0800 |");
    expect(existsSync(join(dir, "runs", "active-night.json"))).toBe(false);

    const next = await runNight(options);
    expect(next.runId).not.toBe(result.runId);
    expect(data(next, "issue.skipped")[0]).toMatchObject({ reason: "a pull request exists" });
    expect(data(next, "tirion.started")).toHaveLength(0);
  });

  it("sends the failed conditions once, and stops after a second failure", async () => {
    const { dir, options } = await world();
    const prompts: string[] = [];
    const condition = { metric: "new_coverage", comparator: "LT", threshold: "80", actual: "50" };
    const sonar: SonarClient = {
      ...options.adapters.sonar,
      gateStatus: async () => ({ status: "ERROR", failedConditions: [condition] }),
    };
    const fix: Adapters["fix"] = (task) => {
      prompts.push(task.prompt);
      return options.adapters.fix(task);
    };
    const result = await runNight(withAdapters(options, { sonar, fix }));
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("Brief from a first look (advice only): Use an if statement.");
    expect(data(result, "issue.parked")[0]).toMatchObject({ reason: "the quality gate ended ERROR" });
    expect(prompts[1]).toContain("new_coverage: actual 50, fails when LT 80");
    expect(data(result, "case.gate")[0]).toMatchObject({ status: "ERROR" });
    expect(data(result, "case.regate")[0]).toMatchObject({ status: "ERROR" });
    expect(readLines(join(dir, "actions.log"))).toEqual(["push", "pr", "push", "comment"]);
    expect(report(result)).toContain("- src/limit.ts, S3358 (FAKE-1): gate ERROR then ERROR, new_coverage 50 (LT 80)");
  });

  it("never commits or pushes a decoy or control source", async () => {
    const { dir, options } = await world();
    const result = await runNight(options);
    const saved = parseJson(readFileSync(join(result.reportPath, "..", "issues", "FAKE-1", "steps", "commit.json"), "utf8"));
    const cases = (saved as { cases: { kind: string; source: string }[] }).cases;
    const objects = (repo: string): string =>
      execFileSync("git", ["cat-file", "--batch-all-objects", "--batch"], { cwd: join(dir, repo), encoding: "utf8" });
    for (const repo of ["target", "remote.git"]) {
      const stored = objects(repo);
      for (const item of cases.filter((entry) => entry.kind !== "real")) expect(stored).not.toContain(item.source);
      expect(stored).toContain(cases.find((entry) => entry.kind === "real")?.source);
    }
  });

  it("gives each new attempt the exact previous failure, and gives up after three", async () => {
    const { options } = await world();
    const prompts: string[] = [];
    const fix: Adapters["fix"] = async (task) => {
      prompts.push(task.prompt);
      if (prompts.length === 1) {
        return { accepted: false, reason: "touched package.json", changedFiles: [], costUsd: null, durationMs: 1 };
      }
      return options.adapters.fix(task);
    };
    const failure = { passed: false, failingFiles: ["tests/a.test.ts"], output: "expected 3, got 5" };
    // The base commit passes, so only the fixes fail.
    const testRunner: Adapters["testRunner"] = () => async (source) =>
      source.includes("value + 0") ? { passed: true, failingFiles: [] } : failure;
    const result = await runNight(withAdapters(options, { fix, testRunner }));
    expect(prompts).toHaveLength(3);
    expect(prompts[1]).toContain("The previous attempt failed with exactly this:\ntouched package.json");
    expect(prompts[2]).toContain("the tests failed:\nexpected 3, got 5");
    expect(data(result, "case.fixed")[0]).toMatchObject({ accepted: false, attempts: 3, costUsd: null });
    expect(data(result, "case.pr")).toHaveLength(0);
    expect(data(result, "issue.parked")[0]).toMatchObject({
      issueKey: "FAKE-1",
      rule: FAKE_ISSUE.rule,
      file: FAKE_ISSUE.file,
      reason: "no accepted fix: the tests failed: expected 3, got 5",
    });
  });

  it("reports reviewer outages apart from the trust counts and opens no pull request", async () => {
    const { options } = await world();
    const model: Adapters["model"] = {
      ...options.adapters.model,
      generate: async () => {
        throw new Error("outage");
      },
    };
    const result = await runNight(withAdapters(options, { model }));
    expect(data(result, "case.pr")).toHaveLength(0);
    expect(data(result, "case.rework")).toHaveLength(0);
    expect(data(result, "issue.parked")[0]).toMatchObject({
      reason: "the fix was not reviewed: the Skeptic did not answer",
    });
    expect(data(result, "scout.decided")[0]).toMatchObject({ answered: false, decision: "fix", brief: "" });
    expect(data(result, "report.summarised")[0]).toMatchObject({ answered: false });
    expect(report(result)).toContain("- Decoys: 0 caught, 0 missed");
    expect(report(result)).toContain("3 (decoys 1, controls 1, real fixes 1)");
  });

  it("prices Skeptic tokens when the config gives prices", async () => {
    const { options } = await world();
    const skeptic = { usdPerMillionInputTokens: 10, usdPerMillionOutputTokens: 100 };
    const result = await runNight(withConfig(options, { skeptic }));
    expect(data(result, "case.reviewed")[0]).toMatchObject({ costUsd: 0.002 });
  });

  it("skips a failing issue and carries on with the next", async () => {
    const { options } = await world();
    const sonar = openSonar(["BAD", "GOOD"]);
    const listed = await sonar.listIssues();
    const broken = { ...sonar, listIssues: async () => listed.map((i) => (i.key === "BAD" ? { ...i, file: "no.ts" } : i)) };
    const result = await runNight(withAdapters(options, { sonar: broken }));
    expect(result.reason).toBe("queue empty");
    expect(data(result, "issue.failed").map((entry) => entry["issueKey"])).toEqual(["BAD"]);
    expect(data(result, "issue.done").map((entry) => entry["issueKey"])).toEqual(["GOOD"]);
  });

  it("retries network failures with backoff and resumes without repeating work", async () => {
    const { dir, options } = await world();
    const time = fakeClock();
    const { github, sonar } = options.adapters;
    const listIssues = vi.fn(sonar.listIssues).mockRejectedValueOnce(new TypeError("fetch failed"));
    const open = vi.fn(github.openPullRequest).mockRejectedValueOnce(new Error("GitHub request failed with HTTP 502"));
    const flaky = withAdapters(options, {
      sonar: { ...sonar, listIssues },
      github: { ...github, openPullRequest: open },
    });
    const result = await runNight({ ...flaky, clock: time.clock, sleep: time.sleep });
    expect(time.waits.filter((ms) => ms === 60_000)).toHaveLength(2);
    expect(data(result, "run.waiting")).toHaveLength(2);
    expect(data(result, "issue.done")).toHaveLength(1);
    expect(data(result, "tirion.started")).toHaveLength(2);
    expect(readLines(join(dir, "actions.log"))).toEqual(["push", "pr", "push", "comment"]);
  });

  it("continues the same run after being asked to stop", async () => {
    const { dir, options } = await world();
    const controller = new AbortController();
    const stopping: NightOptions = {
      ...options,
      signal: controller.signal,
      sleep: async () => {
        controller.abort();
        throw new InterruptedError();
      },
    };
    const pending = { ...options.adapters.sonar, analysis: async () => ({ commit: null, date: null }) };
    const first = await runNight(withAdapters(stopping, { sonar: pending }));
    expect(first.reason).toBe("interrupted");
    expect(existsSync(join(dir, "runs", "active-night.json"))).toBe(true);
    const second = await runNight(options);
    expect(second.runId).toBe(first.runId);
    expect(second.reason).toBe("queue empty");
    expect(data(second, "tirion.started")).toHaveLength(2);
    expect(data(second, "run.resumed")).toHaveLength(1);
  });

  it("starts no more than one issue per pace", async () => {
    const { options } = await world();
    const time = fakeClock();
    const paced = withConfig(withAdapters(options, { sonar: openSonar(["A", "B"]) }), { paceMinutes: 10 });
    const result = await runNight({ ...paced, clock: time.clock, sleep: time.sleep });
    expect(time.waits).toEqual([600_000]);
    expect(data(result, "issue.done")).toHaveLength(2);
  });

  it.each<[string, Partial<Config>]>([
    ["spending limit", { limits: { hours: 1, usd: 0.01 } }],
    ["time limit", { limits: { hours: 0.1, usd: 5 }, paceMinutes: 10 }],
  ])("stops cleanly at the %s", async (reason, config) => {
    const { options } = await world();
    const time = fakeClock();
    const limited = withConfig(withAdapters(options, { sonar: openSonar(["A", "B"]) }), config);
    const result = await runNight({ ...limited, clock: time.clock, sleep: time.sleep });
    expect(result.reason).toBe(reason);
    expect(data(result, "issue.started")).toHaveLength(1);
    expect(report(result)).toContain(`Run stopped: ${reason}`);
  });

  it("stops between attempts when the money runs out", async () => {
    const { options } = await world();
    const fix: Adapters["fix"] = async () => ({
      accepted: false,
      reason: "no",
      changedFiles: [],
      costUsd: 9,
      durationMs: 1,
    });
    const result = await runNight(withAdapters(options, { fix }));
    expect(result.reason).toBe("spending limit");
    expect(data(result, "tirion.started")).toHaveLength(1);
    expect(data(result, "issue.failed")).toHaveLength(0);
  });

  it("handles a single issue in once mode", async () => {
    const { options } = await world();
    const sonar = openSonar(["A", "B"]);
    const testRunner = () => fakeTestRunner;
    const result = await runNight({ ...withAdapters(options, { sonar, testRunner }), mode: "once", issueKey: "B" });
    expect(result.reason).toBe("one issue finished");
    expect(data(result, "issue.started")).toEqual([{ issueKey: "B" }]);
  });

  it("ends honestly on an empty queue and keeps a run open after an unexpected error", async () => {
    const { dir, options } = await world();
    const empty = await runNight(withAdapters(options, { sonar: openSonar([]) }));
    expect(empty.reason).toBe("queue empty");
    const sonar = { ...openSonar([]), listIssues: () => Promise.reject(new Error("the disk is full")) };
    const failed = await runNight(withAdapters(options, { sonar }));
    expect(failed.reason).toBe("error: Error: the disk is full");
    expect(existsSync(join(dir, "runs", "active-night.json"))).toBe(true);
  });

  it("writes a heartbeat on its interval", async () => {
    const { options } = await world();
    const sonar = openSonar([]);
    const slow = { ...sonar, listIssues: () => new Promise<SonarIssue[]>((done) => setTimeout(() => done([]), 100)) };
    const result = await runNight({ ...withAdapters(options, { sonar: slow }), heartbeatMs: 10 });
    expect(data(result, "run.heartbeat").length).toBeGreaterThan(2);
  });
});

describe("selection", () => {
  const make = (key: string, rule: string, file: string, line: number | null = 1) => ({
    ...FAKE_ISSUE,
    key,
    rule,
    file,
    line,
  });
  const keys = (issues: readonly SonarIssue[]): string[] => issues.map((issue) => issue.key);

  it("takes turns between rules and files, in the same order every time", () => {
    const issues = [
      make("a", "r1", "a", null),
      make("b", "r1", "a", 2),
      make("c", "r1", "b"),
      make("d", "r2", "a", 3),
      make("e", "r2", "c"),
    ];
    const picked = keys(selectIssues(issues, ["r1", "r2"]));
    expect(picked).toEqual(["a", "e", "c", "d", "b"]);
    expect(keys(selectIssues([...issues].reverse(), ["r1", "r2"]))).toEqual(picked);
  });

  it("skips excluded path prefixes", () => {
    const issues = [make("a", "r1", "src/web/a.ts"), make("b", "r1", "src/engine/b.ts")];
    expect(keys(selectIssues(issues, ["r1"], ["src/web/"]))).toEqual(["b"]);
  });

  it("knows which failures are worth another try", () => {
    expect(isTransient(new Error("git fetch failed: Could not resolve host: github.com"))).toBe(true);
    expect(isTransient(new Error("HTTP 404"))).toBe(false);
    expect(isTransient("fetch failed")).toBe(false);
  });
});
