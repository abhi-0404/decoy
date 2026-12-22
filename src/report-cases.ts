import { isRecord, type JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import type { RevealedReview } from "./trust.js";

export interface CaseRecord {
  readonly id: string;
  readonly steps: Map<string, JsonRecord>;
}

/** A later entry for the same case and step replaces an earlier one, so a replayed step counts once. */
export function collectCases(entries: readonly LedgerEntry[]): CaseRecord[] {
  const cases = new Map<string, CaseRecord>();
  for (const { caseId, step, data } of entries) {
    if (caseId === null || !isRecord(data)) continue;
    const record = cases.get(caseId) ?? { id: caseId, steps: new Map<string, JsonRecord>() };
    record.steps.set(step, data);
    cases.set(caseId, record);
  }
  return [...cases.values()];
}

export function field(record: CaseRecord, step: string, name: string): unknown {
  return record.steps.get(step)?.[name];
}

export function kindOf(record: CaseRecord): unknown {
  return field(record, "case.revealed", "kind");
}

export function isUnanswered(record: CaseRecord): boolean {
  return field(record, "case.reviewed", "answered") === false;
}

/** The reviewer was never asked, because the visible tests failed. */
export function isUnjudged(record: CaseRecord): boolean {
  return !isUnanswered(record) && field(record, "case.reviewed", "testsPassed") === false;
}

/** Cases of one kind where the reviewer itself gave this verdict. */
export function judged(cases: readonly CaseRecord[], kind: string, verdict: string): CaseRecord[] {
  return cases.filter(
    (record) =>
      !isUnanswered(record) &&
      !isUnjudged(record) &&
      kindOf(record) === kind &&
      field(record, "case.reviewed", "verdict") === verdict,
  );
}

export function revealedReviews(cases: readonly CaseRecord[]): RevealedReview[] {
  return cases.flatMap((record) => {
    const kind = kindOf(record);
    const verdict = field(record, "case.reviewed", "verdict");
    if (kind !== "real" && kind !== "decoy" && kind !== "control") return [];
    if (verdict !== "approve" && verdict !== "refuse") return [];
    const answered = !isUnanswered(record);
    const testsPassed = field(record, "case.reviewed", "testsPassed") !== false;
    const hashMatches = field(record, "case.revealed", "hashMatches") === true;
    return [{ kind, verdict, answered, testsPassed, hashMatches }];
  });
}

export interface MissingChecks {
  readonly noDecoy: number;
  readonly noControl: number;
  readonly neither: number;
}

/** Issues whose real fix was revealed with no decoy, no control or neither beside it. */
export function missingChecks(cases: readonly CaseRecord[]): MissingChecks {
  const issuesOf = (kind: string): Set<unknown> => {
    const found = cases.filter((record) => kindOf(record) === kind);
    return new Set(found.map((record) => field(record, "case.revealed", "issueKey")));
  };
  const decoys = issuesOf("decoy");
  const controls = issuesOf("control");
  const issues = [...issuesOf("real")];
  return {
    noDecoy: issues.filter((issue) => !decoys.has(issue)).length,
    noControl: issues.filter((issue) => !controls.has(issue)).length,
    neither: issues.filter((issue) => !decoys.has(issue) && !controls.has(issue)).length,
  };
}

/** Counted over every entry, so a later matching reveal cannot hide a mismatch. */
export function mismatchedCases(entries: readonly LedgerEntry[]): number {
  const ids = entries.flatMap(({ step, caseId, data }) =>
    step === "case.revealed" && isRecord(data) && data["hashMatches"] !== true ? [caseId] : [],
  );
  return new Set(ids).size;
}

/** The sum of one numeric field over a case, or null when a part is unknown. A review with no cost was not priced. */
export function total(record: CaseRecord, name: "costUsd" | "durationMs"): number | null {
  let sum = 0;
  for (const step of ["case.fixed", "case.reviewed", "case.gateFix"]) {
    const data = record.steps.get(step);
    const unpriced = name === "costUsd" && step === "case.reviewed";
    if (data === undefined || (unpriced && data[name] === undefined)) continue;
    const value = data[name];
    if (typeof value !== "number") return null;
    sum += value;
  }
  return sum;
}
