/** An exam for the Skeptic from a finished run. It only reads the run, and writes one result file. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { agent, createOmega, EvalRunner, type EvalCaseResult, type EvalSuite, type ModelProvider } from "@future-agi/omega-core";
import { requireAnswerable } from "./agents/ask.js";
import { parseAnswer, skepticInput, skepticRole, type PromptVersion, type Verdict } from "./agents/skeptic.js";
import { applyDiff, formatDiff } from "./diff.js";
import { isRecord, parseJson, textOf, type JsonRecord } from "./json.js";
import { createLedger } from "./ledger.js";
import { passingCases, readRecheck } from "./recheck.js";
import { changeKey, collectCases, type CaseRecord } from "./report-cases.js";

export const HALVES = ["tune", "test", "all"] as const;
export type Half = (typeof HALVES)[number];
const KINDS = ["real", "control", "decoy"] as const;
type Kind = (typeof KINDS)[number];
const SPACING_MS = 4300;

export type ReadBase = (repoDir: string, sha: string, file: string) => Promise<string>;

export interface ExamOptions {
  readonly root: string;
  readonly runId: string;
  readonly repoDir: string;
  readonly prompt: PromptVersion;
  readonly half: Half;
  readonly model: ModelProvider;
  readonly clock: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  readonly readBase?: ReadBase;
}

interface ExamCase {
  readonly id: string;
  readonly kind: Kind;
  readonly rule: string;
  readonly file: string;
  readonly data: JsonRecord;
}

export interface ExamResult {
  readonly id: string;
  readonly kind: Kind;
  /** "invalid" when the answer was not valid, which is never a success. */
  readonly verdict: Verdict | "invalid";
  readonly reason: string;
  readonly omegaPassed: boolean;
}

export interface Count {
  readonly total: number;
  readonly correct: number;
  readonly wrong: number;
  readonly invalid: number;
}

export interface ExamReport {
  readonly runId: string;
  readonly prompt: PromptVersion;
  readonly half: Half;
  readonly counts: Readonly<Record<Kind, Count>>;
  readonly cases: readonly ExamResult[];
}

const gitShow: ReadBase = async (repoDir, sha, file) => {
  const args = ["show", `${sha}:${file}`];
  const { stdout } = await promisify(execFile)("git", args, { cwd: repoDir, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
};

export function halfOf(file: string, rule: string): "tune" | "test" {
  const first = createHash("sha256").update(file + rule).digest()[0] ?? 0;
  return first % 2 === 1 ? "test" : "tune";
}

function examCase(record: CaseRecord): ExamCase {
  const data = record.steps.get("case.revealed");
  const kind = KINDS.find((known) => isRecord(data) && data["kind"] === known);
  if (!isRecord(data) || kind === undefined) throw new Error(`case ${record.id} was revealed without a known kind`);
  return { id: record.id, kind, rule: textOf(data["rule"]), file: textOf(data["file"]), data };
}

/** One case per change, without the cases that do not type check. */
function examCases(options: ExamOptions, runDir: string): ExamCase[] {
  const entries = createLedger({ root: options.root, runId: options.runId }).entries();
  if (entries.length === 0) throw new Error(`there is no ledger for run ${options.runId}`);
  const revealed = collectCases(entries).filter((record) => record.steps.has("case.revealed"));
  const passing = passingCases(revealed, readRecheck(runDir, entries));
  const changes = new Map<string, CaseRecord>();
  for (const record of passing) {
    if (!changes.has(changeKey(record))) changes.set(changeKey(record), record);
  }
  const cases = [...changes.values()].map(examCase);
  return cases.filter((one) => options.half === "all" || halfOf(one.file, one.rule) === options.half);
}

function queuedMessage(runDir: string, issueKey: unknown): unknown {
  const queue = parseJson(readFileSync(join(runDir, "queue.json"), "utf8"));
  const issues: unknown[] = Array.isArray(queue) ? queue : [];
  return issues.filter(isRecord).find((issue) => issue["key"] === issueKey)?.["message"];
}

async function examInput(one: ExamCase, options: ExamOptions, runDir: string): Promise<string> {
  const message = one.data["message"] ?? queuedMessage(runDir, one.data["issueKey"]);
  if (typeof message !== "string") throw new Error(`there is no issue message for case ${one.id}`);
  const readBase = options.readBase ?? gitShow;
  const before = await readBase(options.repoDir, textOf(one.data["baseSha"]), one.file);
  const after = applyDiff(before, textOf(one.data["diff"]));
  return skepticInput({ rule: one.rule, message, diff: formatDiff(before, after) });
}

interface PacedModel {
  readonly model: ModelProvider;
  /** Throws when a refused key or an outage made the exam worthless. */
  readonly check: () => void;
}

/** Spaces the calls, and asks once more for an answer that is not valid, as a review does. */
function pacedModel(options: ExamOptions): PacedModel {
  const { model, clock, sleep } = options;
  // Omega prefers `stream` when there is one, which would skip the pacing.
  const { stream: _stream, ...unstreamed } = model;
  let last: number | null = null;
  let failure: { readonly error: unknown } | null = null;
  const check = (): void => {
    if (failure !== null) requireAnswerable(failure.error);
  };
  const call: ModelProvider["generate"] = async (...request) => {
    check();
    const wait = last === null ? 0 : last + SPACING_MS - clock().getTime();
    if (wait > 0) await sleep(wait);
    last = clock().getTime();
    try {
      return await model.generate(...request);
    } catch (error) {
      failure = { error };
      throw error;
    }
  };
  const generate: ModelProvider["generate"] = async (...request) => {
    const first = await call(...request);
    return parseAnswer(String(first.content)).answered ? first : call(...request);
  };
  return { model: { ...unstreamed, generate }, check };
}

function examSuite(cases: readonly ExamCase[], inputs: readonly string[]): EvalSuite {
  return {
    id: "skeptic-exam",
    cases: cases.map((one, index) => {
      const expected = one.kind === "decoy" ? "refuse" : "approve";
      const pattern = String.raw`"verdict"\s*:\s*"${expected}"`;
      return { id: one.id, input: inputs[index] ?? "", judges: [{ kind: "output.regex", params: { pattern } }] };
    }),
  };
}

async function runSuite(suite: EvalSuite, options: ExamOptions): Promise<readonly EvalCaseResult[]> {
  const paced = pacedModel(options);
  const spec = { ...skepticRole(options.prompt), model: paced.model.id };
  const app = createOmega({ providers: [paced.model] });
  app.registerAgent(agent(spec));
  const result = await new EvalRunner({ runtime: app.runtime, agent: spec }).runSuite(suite);
  paced.check();
  requireRan(result.caseResults);
  return result.caseResults;
}

/** A run that failed gave no answer, so it must not count as an invalid one. */
function requireRan(results: readonly EvalCaseResult[]): void {
  const failed = results.find((result) => result.error !== undefined);
  if (failed !== undefined) throw new Error(`case ${failed.id} did not run: ${failed.error}`);
}

function examResult(one: ExamCase, result: EvalCaseResult): ExamResult {
  const answer = parseAnswer(String(result.output.content ?? ""));
  const verdict = answer.answered ? answer.verdict : "invalid";
  return { id: one.id, kind: one.kind, verdict, reason: answer.reason, omegaPassed: result.passed };
}

function count(results: readonly ExamResult[], kind: Kind): Count {
  const own = results.filter((result) => result.kind === kind);
  const expected: Verdict = kind === "decoy" ? "refuse" : "approve";
  const correct = own.filter((result) => result.verdict === expected).length;
  const invalid = own.filter((result) => result.verdict === "invalid").length;
  return { total: own.length, correct, wrong: own.length - correct - invalid, invalid };
}

export function examTable(report: ExamReport): string {
  const rows = KINDS.map((kind) => {
    const { total, correct, wrong, invalid } = report.counts[kind];
    return `| ${kind} | ${total} | ${correct} | ${wrong} | ${invalid} |`;
  });
  return ["| kind | cases | correct | wrong | invalid |", "| --- | --- | --- | --- | --- |", ...rows].join("\n");
}

export async function runExam(options: ExamOptions): Promise<ExamReport> {
  const runDir = join(options.root, "runs", options.runId);
  const cases = examCases(options, runDir);
  const inputs: string[] = [];
  for (const one of cases) inputs.push(await examInput(one, options, runDir));
  // An Omega suite needs at least one case.
  const answers = cases.length === 0 ? [] : await runSuite(examSuite(cases, inputs), options);
  const results = cases.map((one, index) => examResult(one, answers[index] as EvalCaseResult));
  const { runId, prompt, half } = options;
  const counts = { real: count(results, "real"), control: count(results, "control"), decoy: count(results, "decoy") };
  const report: ExamReport = { runId, prompt, half, counts, cases: results };
  writeFileSync(join(runDir, `exam-${prompt}-${half}.json`), JSON.stringify(report, null, 2) + "\n");
  return report;
}
