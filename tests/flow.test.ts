import type { ModelProvider } from "@future-agi/omega-core";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Adapters } from "../src/env.js";
import { fakeModel, fakeNight, fakeTestRunner, readLines, setUpFakeWorld, type FakeBehaviour } from "../src/fakes.js";
import { applyDiff } from "../src/diff.js";
import { commitment, type CommittedCase } from "../src/inspector.js";
import { isRecord, parseJson, type JsonRecord } from "../src/json.js";
import type { LedgerEntry } from "../src/ledger.js";
import { acquireLock } from "../src/lock.js";
import { runNight, type NightOptions, type NightResult } from "../src/night.js";
import type { TestResult } from "../src/testrun.js";
import { verifyRun } from "../src/verify-run.js";
import { tempDir, writeFiles } from "./helpers.js";

async function world(behaviour: FakeBehaviour = {}): Promise<{ dir: string; options: NightOptions }> {
  const dir = tempDir();
  await setUpFakeWorld(dir);
  return { dir, options: fakeNight(dir, () => undefined, behaviour) };
}

function ledgerOf(result: NightResult): LedgerEntry[] {
  return readLines(join(dirname(result.reportPath), "ledger.jsonl")).map((line) => parseJson(line) as LedgerEntry);
}

function data(result: NightResult, step: string): JsonRecord[] {
  return ledgerOf(result).flatMap((entry) => (entry.step === step && isRecord(entry.data) ? [entry.data] : []));
}

/** The fake fix, as the Inspector first runs it. */
const FIXED = [
  "export function limit(value: number, max: number): number {",
  "  if (value > max) return max;",
  "  return value;",
  "}",
  "",
].join("\n");

/** Refuses whatever `refuses` picks out of the request, and answers as the fake otherwise. */
function refusing(refuses: (request: string) => boolean): ModelProvider {
  return {
    ...fakeModel,
    generate: async (request) => {
      const text = JSON.stringify(request);
      if (!text.includes("You are the Skeptic") || !refuses(text)) return fakeModel.generate(request);
      return { content: '{"verdict":"refuse","reason":"not convinced"}' };
    },
  };
}

function withModel(options: NightOptions, model: ModelProvider): NightOptions {
  return { ...options, adapters: { ...options.adapters, model } };
}

describe("rework of a refused fix", () => {
  it("sends the reason to Tirion after the reveal and publishes the approved rework, counted nowhere", async () => {
    const { dir, options } = await world({ refuseFirstFix: true });
    const prompts: string[] = [];
    const fix: Adapters["fix"] = (task) => {
      prompts.push(task.prompt);
      return options.adapters.fix(task);
    };
    const bodies: string[] = [];
    const { github } = options.adapters;
    const openPullRequest: typeof github.openPullRequest = (request) => {
      bodies.push(request.body);
      return github.openPullRequest(request);
    };
    const adapters = { ...options.adapters, fix, github: { ...github, openPullRequest } };
    const result = await runNight({ ...options, adapters });
    expect(prompts[1]).toContain("refused an earlier fix for this reason:\nfake reviewer");
    expect(data(result, "case.reworkReviewed")[0]).toMatchObject({ verdict: "approve" });
    expect(data(result, "case.gateReviewed")[0]).toMatchObject({ verdict: "approve" });
    expect(data(result, "case.reviewed")).toHaveLength(3);
    expect(bodies[0]).toContain("refused once, approved after a rework. First reason: `fake reviewer`");
    expect(readFileSync(result.reportPath, "utf8")).toContain("refused once, approved after a rework");
    expect(data(result, "inspector.typecheck")[0]).toMatchObject({ typecheck: "not checked" });
    expect(data(result, "issue.parked")).toHaveLength(0);
    expect(readLines(join(dir, "actions.log"))).toEqual(["push", "pr", "push", "comment"]);
    const steps = ledgerOf(result).map((entry) => entry.step);
    expect(steps.lastIndexOf("case.revealed")).toBeLessThan(steps.indexOf("case.rework"));
  });

  it("parks the issue when the rework is refused too", async () => {
    const { dir, options } = await world();
    const result = await runNight(withModel(options, refusing(() => true)));
    expect(data(result, "case.rework")).toHaveLength(1);
    expect(data(result, "issue.parked")[0]).toMatchObject({ reason: "the rework was refused: not convinced" });
    expect(existsSync(join(dir, "actions.log"))).toBe(false);
  });

  it("parks the issue when the rework fails", async () => {
    const { options } = await world({ refuseFirstFix: true });
    const fix: Adapters["fix"] = async (task) =>
      task.prompt.includes("A reviewer refused")
        ? { accepted: false, reason: "no change", changedFiles: [], costUsd: 0, durationMs: 1 }
        : options.adapters.fix(task);
    const result = await runNight({ ...options, adapters: { ...options.adapters, fix } });
    expect(data(result, "issue.parked")[0]).toMatchObject({ reason: "the rework failed: no change" });
    expect(data(result, "case.pr")).toHaveLength(0);
  });
});

describe("a change after a failed gate", () => {
  it("is not pushed when the review refuses it", async () => {
    const { dir, options } = await world();
    const model = refusing((request) => request.includes("Upper limit only"));
    const result = await runNight(withModel(options, model));
    expect(data(result, "case.gateReviewed")[0]).toMatchObject({ verdict: "refuse" });
    expect(readLines(join(dir, "actions.log"))).toEqual(["push", "pr", "comment"]);
    expect(data(result, "issue.parked")[0]).toMatchObject({
      reason: "the change after the failed gate was refused: not convinced",
    });
    expect(readFileSync(join(dir, "github.json"), "utf8")).toContain("refused in review and not pushed");
  });
});

describe("what a human is told", () => {
  it("logs what Tirion said, fills the pull request body and times the gate", async () => {
    const { dir, options } = await world();
    const result = await runNight(options);
    expect(data(result, "tirion.run")[0]).toMatchObject({
      message: "Replaced the ternary with an if statement.",
      sessionId: "fake-session",
      model: "fake-model",
      inputTokens: 1200,
      outputTokens: 80,
    });
    expect(data(result, "case.pr")[0]).toMatchObject({ added: 2, removed: 1 });
    const hub = readFileSync(join(dir, "github.json"), "utf8");
    expect(hub).toMatch(/Quality gate: ERROR \(took [\d.]+ (s|min)\), then OK \(took/);
  });
});

describe("the Scout", () => {
  it("can park an issue before anything is spent on a fix", async () => {
    const { options } = await world();
    const model: ModelProvider = {
      ...fakeModel,
      generate: async (request) =>
        JSON.stringify(request).includes("You are the Scout")
          ? { content: '{"decision":"human","brief":"Needs a product choice.","risk":"High."}' }
          : fakeModel.generate(request),
    };
    const result = await runNight(withModel(options, model));
    expect(data(result, "tirion.started")).toHaveLength(0);
    expect(data(result, "case.committed")).toHaveLength(0);
    expect(data(result, "issue.parked")[0]).toMatchObject({ reason: "Needs a product choice." });
    expect(data(result, "handoff")[0]).toMatchObject({ from: "Scout", to: "human", issueKey: "FAKE-1" });
  });
});

describe("ledger honesty", () => {
  it("says nothing about which case is real before the reveal", async () => {
    const { options } = await world({ refuseFirstFix: true });
    const result = await runNight(options);
    const entries = ledgerOf(result);
    const firstReveal = entries.findIndex((entry) => entry.step === "case.revealed");
    const before = entries.slice(0, firstReveal);
    const named = before.filter((entry) => entry.caseId !== null).map((entry) => entry.step);
    expect([...new Set(named)].sort()).toEqual(["case.committed", "case.reviewed", "handoff"]);
    const linked = entries.filter((entry) => entry.step === "case.fixed");
    expect(linked.map((entry) => entry.caseId)).toEqual([null, expect.any(String)]);
    expect(JSON.stringify(before)).not.toMatch(/"(real|decoy|control)"|plug-test"/);
    const caseLines = before.filter((entry) => entry.step === "handoff" && entry.caseId !== null);
    const shapes = caseLines.map((entry) => (entry.data as JsonRecord)["summary"]);
    expect(shapes.filter((summary) => summary === "case ready for review")).toHaveLength(3);
  });

  it("reveals enough to rebuild every hash, hidden tests included", async () => {
    const { dir, options } = await world();
    const result = await runNight(options);
    const target = join(dir, "target");
    const saved = join(dirname(result.reportPath), "issues", "FAKE-1", "steps", "commit.json");
    const { cases } = parseJson(readFileSync(saved, "utf8")) as { cases: { id: string; source: string }[] };
    const revealed = ledgerOf(result).filter((entry) => entry.step === "case.revealed");
    const committed = ledgerOf(result).filter((entry) => entry.step === "case.committed");
    for (const entry of revealed) {
      const item = entry.data as JsonRecord;
      const rebuilt = commitment({ id: entry.caseId, ...item } as unknown as CommittedCase, String(item["nonce"]));
      expect(committed.find((other) => other.caseId === entry.caseId)?.data).toEqual({ hash: rebuilt });
      expect(item).toMatchObject({ issueKey: "FAKE-1", file: "src/limit.ts", diff: expect.stringContaining("@@") });
      expect(item).not.toHaveProperty("source");
      const source = cases.find((other) => other.id === entry.caseId)?.source;
      const base = execFileSync("git", ["show", `${String(item["baseSha"])}:src/limit.ts`], { cwd: target });
      expect(applyDiff(base.toString("utf8"), String(item["diff"]))).toBe(source);
    }
    const decoy = revealed.map((entry) => entry.data as JsonRecord).find((item) => item["kind"] === "decoy");
    expect(decoy?.["hiddenTests"]).not.toEqual([]);
  });

  it("verifies a finished run and finds a changed one", async () => {
    const { dir, options } = await world();
    const result = await runNight(options);
    const sound = verifyRun(dir, result.runId);
    expect(sound.ok).toBe(true);
    expect(sound.text).toContain("Cases committed: 3\nReviews of cases: 3\nCases revealed: 3");
    expect(sound.text).toContain("No problems found.");
    const path = join(dirname(result.reportPath), "ledger.jsonl");
    const digest = createHash("sha256").update("plug-test").digest("hex");
    writeFileSync(path, readFileSync(path, "utf8").replace(digest, "0".repeat(64)));
    expect(verifyRun(dir, result.runId)).toMatchObject({ ok: false, text: expect.stringContaining("seed") });
    expect(verifyRun(dir, "no-such-run").ok).toBe(false);
  });
});

describe("an issue without a decoy or a control", () => {
  /** Changes only what the Inspector sees, which is the runs with no hidden test. */
  function inspectorSees(change: (source: string, result: TestResult) => TestResult): Adapters["testRunner"] {
    return () => async (source, exclude) => {
      const result = await fakeTestRunner(source, exclude);
      const isBase = source.includes("value + 0");
      return exclude.length === 0 && !isBase ? change(source, result) : result;
    };
  }

  const passed: TestResult = { passed: true, failingFiles: [] };
  const failed: TestResult = { passed: false, failingFiles: [] };

  it.each<[string, Adapters["testRunner"], string[], string]>([
    ["no decoy", inspectorSees(() => passed), ["control", "real"], "no decoy: 1, with no control: 0"],
    [
      "no control",
      inspectorSees((source, result) => (result.passed && source !== FIXED ? failed : result)),
      ["decoy", "real"],
      "no decoy: 0, with no control: 1",
    ],
    [
      "neither",
      inspectorSees((source) => (source === FIXED ? passed : failed)),
      ["real"],
      "no decoy: 1, with no control: 1, with no decoy and no control: 1",
    ],
  ])("is still reviewed and reported with %s", async (_name, testRunner, kinds, line) => {
    const { options } = await world();
    const result = await runNight({ ...options, adapters: { ...options.adapters, testRunner } });
    expect(data(result, "case.revealed").map((item) => item["kind"]).sort()).toEqual(kinds);
    expect(data(result, "case.reviewed")).toHaveLength(kinds.length);
    expect(data(result, "issue.failed")).toHaveLength(0);
    expect(readFileSync(result.reportPath, "utf8")).toContain(line);
  });
});

describe("a long night", () => {
  it("gives Tirion the installed packages, the limits of its task and what must not change", async () => {
    const { dir, options } = await world();
    const modules = join(dir, "target", "node_modules");
    writeFiles(modules, { "pkg/index.js": "kept\n" });
    const seen: { linked: boolean; status: string; prompt: string }[] = [];
    const fix: Adapters["fix"] = async (task) => {
      const linked = lstatSync(join(task.worktree, "node_modules")).isSymbolicLink();
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: task.worktree, encoding: "utf8" });
      seen.push({ linked, status, prompt: task.prompt });
      return options.adapters.fix(task);
    };
    const result = await runNight({ ...options, adapters: { ...options.adapters, fix } });
    expect(result.reason).toBe("queue empty");
    expect(seen[0]).toMatchObject({ linked: true, status: "" });
    for (const line of ["smallest edit", "Do not install anything", "Do not run the full test suite", "Stop once"]) {
      expect(seen[0]?.prompt).toContain(line);
    }
    expect(seen[0]?.prompt).toContain("Behavior that must not change: A value equal to max is returned as it is.");
    expect(readFileSync(join(modules, "pkg/index.js"), "utf8")).toBe("kept\n");
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: join(dir, "target"), encoding: "utf8" })).not.toContain(
      "node_modules",
    );
  });

  it("removes the worktrees an earlier kill left, keeping what their links point to", async () => {
    const { dir, options } = await world();
    const modules = join(dir, "target", "node_modules");
    writeFiles(modules, { "pkg/index.js": "kept\n" });
    const left = join(dir, "runs", "night-old", "issues", "K", "worktrees");
    writeFiles(left, { "w-1/file.txt": "x" });
    symlinkSync(modules, join(left, "w-1", "node_modules"), "dir");
    await runNight(options);
    expect(existsSync(left)).toBe(false);
    expect(existsSync(join(modules, "pkg/index.js"))).toBe(true);
  });

  it("keeps Omega's tool journal for each issue", async () => {
    const { options } = await world();
    const warn = vi.spyOn(process, "emitWarning");
    const result = await runNight(options);
    const journal = join(dirname(result.reportPath), "issues", "FAKE-1", "tool-journal.json");
    expect(readFileSync(journal, "utf8")).toContain("succeeded");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT");
    warn.mockRestore();
  });
});

describe("one process per runs folder", () => {
  it("refuses to start while another holds the lock", async () => {
    const { dir, options } = await world();
    const release = acquireLock(join(dir, "runs"));
    await expect(runNight(options)).rejects.toThrow("another night or once process");
    release();
    expect((await runNight(options)).reason).toBe("queue empty");
  });
});
