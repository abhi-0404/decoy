import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { skepticRole } from "../src/agents/skeptic.js";
import { parseConfig } from "../src/config.js";
import { exactDiff } from "../src/diff.js";
import { halfOf, runExam, type ExamOptions } from "../src/exam.js";
import { createLedger } from "../src/ledger.js";
import { reviewCase } from "../src/review.js";

type Request = Parameters<ModelProvider["generate"]>[0];

const approve = '{"verdict":"approve","reason":"fine"}';
const refuse = '{"verdict":"refuse","reason":"broken"}';

function fakeModel(answers: readonly string[], seen: Request[] = []): ModelProvider {
  return {
    id: "fake",
    supports: ["text"],
    async generate(request) {
      seen.push(request);
      const content = answers[Math.min(seen.length, answers.length) - 1] ?? "";
      return { content, usage: { inputTokens: 11, outputTokens: 4, totalTokens: 15 } };
    },
  };
}

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "decoy-exam-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function reveal(id: string, kind: string, after: string): void {
  const diff = exactDiff("old", after);
  const data = { kind, rule: "r", file: "a.ts", baseSha: "sha", diff, issueKey: "K" };
  createLedger({ root, runId: "run" }).append("case.revealed", id, data);
}

function writeRun(): void {
  reveal("one", "real", "real");
  reveal("two", "control", "control");
  reveal("three", "decoy", "decoy");
  reveal("copy", "real", "real");
  reveal("untyped", "decoy", "untyped");
  const runDir = join(root, "runs", "run");
  writeFileSync(join(runDir, "queue.json"), JSON.stringify([{ key: "K", message: "Simplify" }]));
  writeFileSync(join(runDir, "recheck.json"), JSON.stringify({ tool: "tsc", failed: ["untyped"] }));
}

function options(model: ModelProvider, waits: number[] = []): ExamOptions {
  let now = 0;
  return {
    root,
    runId: "run",
    repoDir: root,
    prompt: "v2",
    half: "all",
    model,
    clock: () => new Date(now),
    sleep: async (ms) => {
      waits.push(ms);
      now += ms;
    },
    readBase: async () => "old",
  };
}

describe("exam", () => {
  it("asks once per change, scores each kind and leaves the ledger alone", async () => {
    writeRun();
    const ledger = join(root, "runs", "run", "ledger.jsonl");
    const before = readFileSync(ledger, "utf8");
    const seen: Request[] = [];
    const waits: number[] = [];
    const report = await runExam(options(fakeModel([approve, refuse, "no", "no"], seen), waits));
    expect(report.cases.map(({ id, verdict, omegaPassed }) => [id, verdict, omegaPassed])).toEqual([
      ["one", "approve", true],
      ["two", "refuse", false],
      ["three", "invalid", false],
    ]);
    expect(report.counts.decoy).toEqual({ total: 1, correct: 0, wrong: 0, invalid: 1 });
    expect(waits).toEqual([4300, 4300, 4300]);
    expect(JSON.stringify(seen[0])).toContain("concrete input");
    expect(JSON.stringify(seen[0])).toContain("Issue: Simplify");
    expect(existsSync(join(root, "runs", "run", "exam-v2-all.json"))).toBe(true);
    expect(readFileSync(ledger, "utf8")).toBe(before);
  });

  it("splits by file and rule into two halves", async () => {
    writeRun();
    const own = halfOf("a.ts", "r");
    const other = own === "test" ? "tune" : "test";
    const model = fakeModel([approve]);
    expect((await runExam({ ...options(model), half: own })).cases).toHaveLength(3);
    expect((await runExam({ ...options(model), half: other })).cases).toHaveLength(0);
  });

  it("stops on a refused key instead of counting answers", async () => {
    writeRun();
    const model: ModelProvider = {
      ...fakeModel([]),
      generate: async () => {
        throw Object.assign(new Error("denied"), { status: 401 });
      },
    };
    await expect(runExam(options(model))).rejects.toThrow("refused the key");
  });

  it("never streams, so every call is spaced", async () => {
    writeRun();
    let streamed = 0;
    const seen: Request[] = [];
    const waits: number[] = [];
    const model: ModelProvider = {
      ...fakeModel([approve, approve, refuse], seen),
      stream: () => {
        streamed += 1;
        throw new Error("stream must not be called");
      },
    };
    await runExam(options(model, waits));
    expect(streamed).toBe(0);
    expect(seen).toHaveLength(3);
    expect(waits).toEqual([4300, 4300]);
  });

  it("stops on a case that errors and writes no result file", async () => {
    writeRun();
    const model: ModelProvider = {
      ...fakeModel([]),
      generate: async () => {
        throw new Error("model broke");
      },
    };
    await expect(runExam(options(model))).rejects.toThrow("model broke");
    expect(existsSync(join(root, "runs", "run", "exam-v2-all.json"))).toBe(false);
  });
});

describe("Skeptic prompts and retry", () => {
  const input = { rule: "r", message: "m", diff: "d" };
  const runVisibleTests = async (): Promise<boolean> => true;

  it("asks again for an invalid answer and adds the tokens", async () => {
    const seen: Request[] = [];
    const result = await reviewCase(input, { runVisibleTests, model: fakeModel(["no", approve], seen) });
    expect(result).toMatchObject({ verdict: "approve", answered: true, inputTokens: 22, outputTokens: 8 });
    expect(seen).toHaveLength(2);
    expect(seen[1]?.messages).toHaveLength(seen[0]?.messages.length ?? 0);
  });

  it("counts as unanswered after two invalid answers", async () => {
    const seen: Request[] = [];
    const result = await reviewCase(input, { runVisibleTests, model: fakeModel(["no"], seen) });
    expect(result.answered).toBe(false);
    expect(seen).toHaveLength(2);
  });

  it("uses v1 unless v2 is chosen", async () => {
    const seen: Request[] = [];
    await reviewCase(input, { runVisibleTests, model: fakeModel([approve], seen) });
    await reviewCase(input, { runVisibleTests, model: fakeModel([approve], seen), prompt: "v2" });
    expect(JSON.stringify(seen[0])).toContain("could alter behavior");
    expect(JSON.stringify(seen[1])).toContain("concrete input");
    expect(skepticRole("v2").instructions.split("\n")).toHaveLength(7);
  });

  it("reads skepticPrompt from the config", () => {
    const base = JSON.parse(readFileSync(new URL("../decoy.config.example.json", import.meta.url), "utf8"));
    expect(parseConfig(base, root).skepticPrompt).toBeUndefined();
    expect(parseConfig({ ...base, skepticPrompt: "v2" }, root).skepticPrompt).toBe("v2");
    expect(() => parseConfig({ ...base, skepticPrompt: "v3" }, root)).toThrow("skepticPrompt");
  });
});
