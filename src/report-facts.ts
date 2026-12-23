/** Facts both reports show. Text is returned as the ledger holds it, so each report escapes it for itself. */
import { betweenDiffs } from "./diff.js";
import { field, kindOf, type CaseRecord } from "./report-cases.js";

export const SAMPLE_NOTE =
  "The upper bound assumes the number of decoys was fixed in advance. Checking it after every case, and stopping as soon as it passes, is optimistic.";

/** A value that is not text or a number is not shown. */
export function plain(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "unknown";
  return String(value).replace(/\s+/g, " ");
}

const MAX_REASON = 200;

export function shortened(text: string): string {
  return text.length <= MAX_REASON ? text : `${text.slice(0, MAX_REASON)}...`;
}

/** A reason that is not text is shown as JSON, so that an object stays readable. */
export function reasonText(reason: unknown): string {
  if (reason === undefined || reason === null) return "not recorded";
  return typeof reason === "string" ? reason : JSON.stringify(reason);
}

/** Added and removed against the base, as last pushed. */
export function linesText(record: CaseRecord): string {
  const step = record.steps.has("case.gatePushed") ? "case.gatePushed" : "case.pr";
  const added = field(record, step, "added");
  const removed = field(record, step, "removed");
  return typeof added === "number" && typeof removed === "number" ? `+${added} -${removed}` : "unknown";
}

/** The issue key when the reveal holds it, else the case id. */
export function caseName(record: CaseRecord): unknown {
  return field(record, "case.revealed", "issueKey") ?? record.id;
}

export function hiddenTests(record: CaseRecord): unknown[] {
  const tests = field(record, "case.revealed", "hiddenTests");
  return Array.isArray(tests) ? tests : [];
}

/** Worked out from the two committed diffs, so what is shown is what was hashed. */
export function faultDiff(record: CaseRecord, cases: readonly CaseRecord[]): string | null {
  const issueKey = field(record, "case.revealed", "issueKey");
  const real = cases.find((other) => kindOf(other) === "real" && field(other, "case.revealed", "issueKey") === issueKey);
  const from = real === undefined ? undefined : field(real, "case.revealed", "diff");
  const to = field(record, "case.revealed", "diff");
  return typeof from === "string" && typeof to === "string" ? betweenDiffs(from, to) : null;
}
