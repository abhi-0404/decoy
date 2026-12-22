import { isRecord, type JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { isUnlocked, missRateUpperBound, tally, type RevealedReview, type Tally } from "./trust.js";

/**
 * The ledger steps the report reads. All but run.stopped carry a case id.
 * case.fixed {issueKey, rule, costUsd, durationMs}; case.reviewed {verdict, reason, answered, costUsd, durationMs};
 * case.revealed {kind, faultType, hashMatches}; case.pr {url}; case.gate {status}; run.stopped {reason}.
 * A later entry for the same case and step replaces an earlier one, so a replayed step counts once.
 */
interface CaseRecord {
  readonly id: string;
  readonly steps: Map<string, JsonRecord>;
}

function collectCases(entries: readonly LedgerEntry[]): CaseRecord[] {
  const cases = new Map<string, CaseRecord>();
  for (const { caseId, step, data } of entries) {
    if (caseId === null || !isRecord(data)) continue;
    const record = cases.get(caseId) ?? { id: caseId, steps: new Map<string, JsonRecord>() };
    record.steps.set(step, data);
    cases.set(caseId, record);
  }
  return [...cases.values()];
}

/** Keeps ledger text on one line and unable to break a table or add markup. */
function cell(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "unknown";
  return String(value).replace(/\s+/g, " ").replace(/[\\|<>[\]`]/g, "\\$&");
}

function field(record: CaseRecord, step: string, name: string): unknown {
  return record.steps.get(step)?.[name];
}

function kindOf(record: CaseRecord): unknown {
  return field(record, "case.revealed", "kind");
}

/** The sum of one numeric field over a case, or null when any part is missing. */
function total(record: CaseRecord, name: "costUsd" | "durationMs"): number | null {
  let sum = 0;
  for (const step of ["case.fixed", "case.reviewed"]) {
    const data = record.steps.get(step);
    if (data === undefined) continue;
    const value = data[name];
    if (typeof value !== "number") return null;
    sum += value;
  }
  return sum;
}

function money(value: number | null): string {
  return value === null ? "unknown" : `$${value.toFixed(4)}`;
}

function seconds(value: number | null): string {
  return value === null ? "unknown" : `${(value / 1000).toFixed(1)} s`;
}

function revealedReviews(cases: readonly CaseRecord[]): RevealedReview[] {
  return cases.flatMap((record) => {
    const kind = kindOf(record);
    const verdict = field(record, "case.reviewed", "verdict");
    if (kind !== "real" && kind !== "decoy" && kind !== "control") return [];
    return verdict === "approve" || verdict === "refuse" ? [{ kind, verdict }] : [];
  });
}

function trustSection(counts: Tally, cases: readonly CaseRecord[]): string[] {
  const decoys = counts.decoysCaught + counts.decoysMissed;
  const unanswered = cases.filter((record) => field(record, "case.reviewed", "answered") === false).length;
  const mismatched = cases.filter((record) => field(record, "case.revealed", "hashMatches") === false).length;
  const bound = missRateUpperBound(counts.decoysMissed, decoys);
  return [
    "## Trust",
    "",
    `- Decoys: ${counts.decoysCaught} caught, ${counts.decoysMissed} missed`,
    `- Controls: ${counts.controlsApproved} approved, ${counts.controlsRefused} refused`,
    `- Miss rate upper bound (95%, one-sided): ${(bound * 100).toFixed(1)}%`,
    `- Unlocked: ${isUnlocked(counts) ? "yes" : "no"}`,
    `- Reviews with no valid answer (counted as refuse): ${unanswered}`,
    `- Hash mismatches at reveal: ${mismatched}`,
    `- Cases not yet revealed: ${cases.filter((record) => kindOf(record) === undefined).length}`,
  ];
}

function listSection(title: string, rows: readonly string[]): string[] {
  return [`## ${title}`, "", ...(rows.length === 0 ? ["None."] : rows)];
}

function judged(cases: readonly CaseRecord[], kind: string, verdict: string): CaseRecord[] {
  return cases.filter((record) => kindOf(record) === kind && field(record, "case.reviewed", "verdict") === verdict);
}

function missedRows(cases: readonly CaseRecord[]): string[] {
  return judged(cases, "decoy", "approve").map(
    (record) =>
      `- ${cell(record.id)} (${cell(field(record, "case.revealed", "faultType"))}): ${cell(field(record, "case.reviewed", "reason"))}`,
  );
}

function refusedRows(cases: readonly CaseRecord[]): string[] {
  return judged(cases, "control", "refuse").map(
    (record) => `- ${cell(record.id)}: ${cell(field(record, "case.reviewed", "reason"))}`,
  );
}

/** Real fixes are known from their fix entry, even before the reveal. */
function fixRows(cases: readonly CaseRecord[]): string[] {
  const fixes = cases.filter((record) => record.steps.has("case.fixed"));
  if (fixes.length === 0) return [];
  const rows = fixes.map((record) => {
    const columns = [
      cell(record.id),
      cell(field(record, "case.fixed", "rule")),
      cell(field(record, "case.reviewed", "verdict") ?? "not reviewed"),
      cell(field(record, "case.pr", "url") ?? "none"),
      cell(field(record, "case.gate", "status") ?? "NONE"),
      money(total(record, "costUsd")),
      seconds(total(record, "durationMs")),
    ];
    return `| ${columns.join(" | ")} |`;
  });
  return ["| Case | Rule | Review | PR | Gate | Cost | Duration |", "|---|---|---|---|---|---|---|", ...rows];
}

function costRows(cases: readonly CaseRecord[]): string[] {
  return cases.map(
    (record) => `- ${cell(record.id)}: ${money(total(record, "costUsd"))}, ${seconds(total(record, "durationMs"))}`,
  );
}

export function renderReport(entries: readonly LedgerEntry[]): string {
  const cases = collectCases(entries);
  const stopped = entries.findLast((entry) => entry.step === "run.stopped")?.data;
  const lines = [
    "# Decoy report",
    "",
    `Run stopped: ${isRecord(stopped) ? cell(stopped["reason"]) : "not recorded"}`,
    "",
    ...trustSection(tally(revealedReviews(cases)), cases),
    "",
    ...listSection("Missed decoys", missedRows(cases)),
    "",
    ...listSection("Refused controls", refusedRows(cases)),
    "",
    ...listSection("Fixes", fixRows(cases)),
    "",
    ...listSection("Cost and duration per case", costRows(cases)),
  ];
  return `${lines.join("\n")}\n`;
}
