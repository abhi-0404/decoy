import type { ModelProvider } from "@future-agi/omega-core";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Adapters } from "../src/env.js";
import { fakeModel, fakeNight, readLines, setUpFakeWorld, type FakeBehaviour } from "../src/fakes.js";
import { commitment, type CommittedCase } from "../src/inspector.js";
import { isRecord, parseJson, type JsonRecord } from "../src/json.js";
import type { LedgerEntry } from "../src/ledger.js";
import { acquireLock } from "../src/lock.js";
import { runNight, type NightOptions, type NightResult } from "../src/night.js";
import { verifyRun } from "../src/verify-run.js";
import { tempDir } from "./helpers.js";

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
    const result = await runNight({ ...options, adapters: { ...options.adapters, fix } });
    expect(prompts[1]).toContain("refused an earlier fix for this reason:\nfake reviewer");
    expect(data(result, "case.reworkReviewed")[0]).toMatchObject({ verdict: "approve" });
    expect(data(result, "case.gateReviewed")[0]).toMatchObject({ verdict: "approve" });
    expect(data(result, "case.reviewed")).toHaveLength(3);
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
    const { options } = await world();
    const result = await runNight(options);
    const revealed = ledgerOf(result).filter((entry) => entry.step === "case.revealed");
    const committed = ledgerOf(result).filter((entry) => entry.step === "case.committed");
    for (const entry of revealed) {
      const item = entry.data as JsonRecord;
      const rebuilt = commitment({ id: entry.caseId, ...item } as unknown as CommittedCase, String(item["nonce"]));
      expect(committed.find((other) => other.caseId === entry.caseId)?.data).toEqual({ hash: rebuilt });
      expect(parseJson(String(item["nonce"]))).toEqual([expect.any(String), item["hiddenTests"]]);
      expect(item).toMatchObject({ issueKey: "FAKE-1", file: "src/limit.ts", diff: expect.stringContaining("@@") });
    }
    const decoy = revealed.map((entry) => entry.data as JsonRecord).find((item) => item["kind"] === "decoy");
    expect(decoy?.["hiddenTests"]).not.toEqual([]);
  });

  it("verifies a finished run and finds a changed one", async () => {
    const { dir, options } = await world();
    const result = await runNight(options);
    expect(verifyRun(dir, result.runId).ok).toBe(true);
    const path = join(dirname(result.reportPath), "ledger.jsonl");
    const digest = createHash("sha256").update("plug-test").digest("hex");
    writeFileSync(path, readFileSync(path, "utf8").replace(digest, "0".repeat(64)));
    expect(verifyRun(dir, result.runId)).toMatchObject({ ok: false, text: expect.stringContaining("seed") });
    expect(verifyRun(dir, "no-such-run").ok).toBe(false);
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
