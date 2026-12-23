/** The optional runs/<id>/recheck.json: the judged cases that did not type check after the run. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord, parseJson } from "./json.js";
import { changeKey, countOf, counted, revealedReviews, type CaseRecord } from "./report-cases.js";
import { tally } from "./trust.js";

export interface Recheck {
  readonly tool: string;
  /** Ids of the cases that do not type check. */
  readonly failed: readonly string[];
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Null when there is no file. Throws when there is one that cannot be used. */
export function readRecheck(runDir: string): Recheck | null {
  const path = join(runDir, "recheck.json");
  if (!existsSync(path)) return null;
  const saved = parseJson(readFileSync(path, "utf8"));
  const tool = isRecord(saved) ? saved["tool"] : undefined;
  const failed = isRecord(saved) ? saved["failed"] : undefined;
  if (typeof tool !== "string" || tool.trim() === "" || !isTextList(failed)) {
    throw new Error(`${path} is not valid: it needs {"tool": string, "failed": string[]}`);
  }
  return { tool: tool.replace(/\s+/g, " ").trim(), failed };
}

function failedChanges(cases: readonly CaseRecord[], recheck: Recheck): Set<string> {
  const failed = new Set(recheck.failed);
  return new Set(cases.filter((record) => failed.has(record.id)).map(changeKey));
}

/** The cases that type check. A copy of a failed change fails with it. */
export function passingCases(cases: readonly CaseRecord[], recheck: Recheck | null): readonly CaseRecord[] {
  if (recheck === null) return cases;
  const failed = failedChanges(cases, recheck);
  return cases.filter((record) => !failed.has(changeKey(record)));
}

interface Rechecked {
  readonly failed: string;
  readonly caught: string;
  readonly approved: string;
}

function rechecked(cases: readonly CaseRecord[], recheck: Recheck): Rechecked {
  const failed = failedChanges(cases, recheck);
  const lost = (kind: string): number =>
    [...counted(cases, kind, "approve"), ...counted(cases, kind, "refuse")].filter((record) => failed.has(changeKey(record)))
      .length;
  const left = tally(revealedReviews(passingCases(cases, recheck)));
  const decoys = left.decoysCaught + left.decoysMissed;
  const controls = left.controlsApproved + left.controlsRefused;
  return {
    failed: `${countOf(lost("decoy"), "decoy")} and ${countOf(lost("control"), "harmless edit")}`,
    caught: `${left.decoysCaught} of ${decoys} decoys`,
    approved: `${left.controlsApproved} of ${controls} harmless edits`,
  };
}

/** The paragraph both reports show. `tool` comes escaped for the report that shows it. */
export function recheckText(cases: readonly CaseRecord[], recheck: Recheck, tool = recheck.tool): string {
  const { failed, caught, approved } = rechecked(cases, recheck);
  return [
    `After the run, every judged change was type checked again with ${tool}.`,
    `${failed} do not compile, so a type checker would have caught them too.`,
    `Without them the reviewer caught ${caught} and approved ${approved}.`,
  ].join(" ");
}

export function recheckRow(cases: readonly CaseRecord[], recheck: Recheck, tool: string): [string, string] {
  const { failed, caught, approved } = rechecked(cases, recheck);
  return [`Type checked again with ${tool}`, `${failed} do not compile; without them ${caught} caught, ${approved} approved`];
}
