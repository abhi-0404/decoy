import { isRecord, type JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { isUnlocked, missRateUpperBound, tally, type RevealedReview, type Tally } from "./trust.js";

/**
 * The ledger steps the report reads. All but run.stopped carry a case id.
 * case.fixed {issueKey, rule, accepted, costUsd, durationMs}; case.reviewed {verdict, reason, answered, inputTokens,
 * outputTokens, costUsd?, durationMs}; case.revealed {kind, faultType, hashMatches}; case.pr {url};
 * case.gate and case.regate {status, failedConditions}; case.gateFix {accepted, costUsd, durationMs};
 * issue.failed, issue.skipped and issue.note {issueKey, error | reason | note}; run.stopped {reason}.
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

/** The sum of one numeric field over a case, or null when a part is unknown. A review with no cost was not priced. */
function total(record: CaseRecord, name: "costUsd" | "durationMs"): number | null {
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
    const answered = field(record, "case.reviewed", "answered") !== false;
    return verdict === "approve" || verdict === "refuse" ? [{ kind, verdict, answered }] : [];
  });
}

function isUnanswered(record: CaseRecord): boolean {
  return field(record, "case.reviewed", "answered") === false;
}

function unansweredLine(cases: readonly CaseRecord[]): string {
  const unanswered = cases.filter(isUnanswered);
  const of = (kind: string): number => unanswered.filter((record) => kindOf(record) === kind).length;
  const split = `decoys ${of("decoy")}, controls ${of("control")}, real fixes ${of("real")}`;
  return `- Reviews with no valid answer (refused, left out of the counts and the bound): ${unanswered.length} (${split})`;
}

function trustSection(counts: Tally, cases: readonly CaseRecord[]): string[] {
  const decoys = counts.decoysCaught + counts.decoysMissed;
  const mismatched = cases.filter((record) => field(record, "case.revealed", "hashMatches") === false).length;
  const bound = missRateUpperBound(counts.decoysMissed, decoys);
  return [
    "## Trust",
    "",
    `- Decoys: ${counts.decoysCaught} caught, ${counts.decoysMissed} missed`,
    `- Controls: ${counts.controlsApproved} approved, ${counts.controlsRefused} refused`,
    `- Miss rate upper bound (95%, one-sided): ${(bound * 100).toFixed(1)}%`,
    `- Unlocked: ${isUnlocked(counts) ? "yes" : "no"}`,
    unansweredLine(cases),
    `- Hash mismatches at reveal: ${mismatched}`,
    `- Cases not yet revealed: ${cases.filter((record) => kindOf(record) === undefined).length}`,
  ];
}

function listSection(title: string, rows: readonly string[]): string[] {
  return [`## ${title}`, "", ...(rows.length === 0 ? ["None."] : rows)];
}

function judged(cases: readonly CaseRecord[], kind: string, verdict: string): CaseRecord[] {
  return cases.filter(
    (record) => !isUnanswered(record) && kindOf(record) === kind && field(record, "case.reviewed", "verdict") === verdict,
  );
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

function reviewText(record: CaseRecord): unknown {
  if (isUnanswered(record)) return "refuse (no answer)";
  return field(record, "case.reviewed", "verdict") ?? "not reviewed";
}

function gateText(record: CaseRecord): string {
  const first = cell(field(record, "case.gate", "status") ?? "NONE");
  return record.steps.has("case.regate") ? `${first} then ${cell(field(record, "case.regate", "status"))}` : first;
}

function conditionText(record: CaseRecord): string {
  const step = record.steps.has("case.regate") ? "case.regate" : "case.gate";
  const conditions = field(record, step, "failedConditions");
  if (!Array.isArray(conditions)) return "";
  return conditions
    .filter(isRecord)
    .map((item) => `, ${cell(item["metric"])} ${cell(item["actual"])} (${cell(item["comparator"])} ${cell(item["threshold"])})`)
    .join("");
}

function humanReason(record: CaseRecord): string | null {
  if (field(record, "case.fixed", "accepted") === false) return "no accepted fix";
  if (!record.steps.has("case.pr")) return `no pull request, review: ${cell(reviewText(record))}`;
  const last = field(record, "case.regate", "status") ?? field(record, "case.gate", "status");
  return last === "OK" ? null : `gate ${gateText(record)}${conditionText(record)}`;
}

function humanRows(cases: readonly CaseRecord[]): string[] {
  return cases
    .filter((record) => record.steps.has("case.fixed"))
    .flatMap((record) => {
      const reason = humanReason(record);
      return reason === null ? [] : [`- ${cell(field(record, "case.fixed", "issueKey"))}: ${reason}`];
    });
}

function issueRows(entries: readonly LedgerEntry[]): string[] {
  const rows = entries.flatMap(({ step, data }) => {
    if (!["issue.failed", "issue.skipped", "issue.note"].includes(step) || !isRecord(data)) return [];
    const text = data["error"] ?? data["reason"] ?? data["note"];
    return [`- ${cell(data["issueKey"])} (${step.slice("issue.".length)}): ${cell(text)}`];
  });
  return [...new Set(rows)];
}

/** Real fixes are known from their fix entry, even before the reveal. */
function fixRows(cases: readonly CaseRecord[]): string[] {
  const fixes = cases.filter((record) => record.steps.has("case.fixed"));
  if (fixes.length === 0) return [];
  const rows = fixes.map((record) => {
    const columns = [
      cell(record.id),
      cell(field(record, "case.fixed", "rule")),
      cell(reviewText(record)),
      cell(field(record, "case.pr", "url") ?? "none"),
      gateText(record),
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
    ...listSection("Needs a human", humanRows(cases)),
    "",
    ...listSection("Issue problems", issueRows(entries)),
    "",
    ...listSection("Cost and duration per case", costRows(cases)),
    "",
    "Cost is Tirion's own estimate. Skeptic tokens are priced only when the config gives prices.",
  ];
  return `${lines.join("\n")}\n`;
}
