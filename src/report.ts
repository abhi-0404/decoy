import { isRecord, type JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { cell, codeBlock, link, paragraph } from "./markdown.js";
import {
  collectCases,
  field,
  isUnanswered,
  isUnjudged,
  judged,
  kindOf,
  mismatchedCases,
  missingChecks,
  revealedReviews,
  total,
  type CaseRecord,
} from "./report-cases.js";
import { isUnlocked, missingToUnlock, missRateUpperBound, tally, type Tally } from "./trust.js";

/*
 * The ledger steps the report reads. Case steps carry a case id.
 * case.fixed {issueKey, rule, accepted, attempts, costUsd, durationMs}; case.reviewed {verdict, reason, answered,
 * testsPassed, costUsd?, durationMs}; case.revealed {kind, faultType, hashMatches, issueKey?, rule?, file?, diff?,
 * hiddenTests?}; case.pr {url}; case.gate and case.regate {status, failedConditions}; case.gateFix {accepted, costUsd,
 * durationMs}; issue.failed, issue.skipped and issue.note {issueKey, error | reason | note}; issue.parked {issueKey,
 * rule, file, reason}; handoff {from, to, summary}; run.retry and run.error {error}; run.resumed; run.stopped {reason}.
 */

const SAMPLE_NOTE =
  "The upper bound assumes the number of decoys was fixed in advance. Checking it after every case, and stopping as soon as it passes, is optimistic.";

function money(value: number | null): string {
  return value === null ? "unknown" : `$${value.toFixed(4)}`;
}

function entriesOf(entries: readonly LedgerEntry[], ...steps: string[]): { step: string; data: JsonRecord }[] {
  return entries.flatMap(({ step, data }) => (steps.includes(step) && isRecord(data) ? [{ step, data }] : []));
}

function title(entries: readonly LedgerEntry[]): string {
  const times = entries.map((entry) => Date.parse(entry.time)).filter((time) => !Number.isNaN(time));
  if (times.length === 0) return "# Morning report, date unknown";
  const first = times.reduce((low, time) => Math.min(low, time));
  const last = times.reduce((high, time) => Math.max(high, time));
  const hours = ((last - first) / 3_600_000).toFixed(1);
  return `# Morning report, ${new Date(first).toISOString().slice(0, 10)} (${hours} hours)`;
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

function reviewText(record: CaseRecord): string {
  if (isUnanswered(record)) return "refuse (no answer)";
  if (isUnjudged(record)) return "not judged, visible tests failed";
  return cell(field(record, "case.reviewed", "verdict") ?? "not reviewed");
}

/** Why a fix is not ready for a human to merge, or null when it is. */
function humanReason(record: CaseRecord): string | null {
  if (field(record, "case.fixed", "accepted") === false) return "no accepted fix";
  if (!record.steps.has("case.pr")) return `no pull request, review: ${reviewText(record)}`;
  const last = field(record, "case.regate", "status") ?? field(record, "case.gate", "status");
  return last === "OK" ? null : `gate ${gateText(record)}${conditionText(record)}`;
}

function fixesOf(cases: readonly CaseRecord[]): CaseRecord[] {
  return cases.filter((record) => record.steps.has("case.fixed"));
}

function readyRows(cases: readonly CaseRecord[]): string[] {
  return fixesOf(cases)
    .filter((record) => humanReason(record) === null)
    .map((record) => {
      const columns = [
        link(field(record, "case.pr", "url")),
        cell(field(record, "case.fixed", "rule")),
        cell(field(record, "case.revealed", "file")),
        gateText(record),
        money(total(record, "costUsd")),
      ];
      return `| ${columns.join(" | ")} |`;
    });
}

function readySection(rows: readonly string[]): string[] {
  if (rows.length === 0) return ["Nothing is ready."];
  return ["| PR | Rule | File | Gate | Cost |", "|---|---|---|---|---|", ...rows];
}

function humanRows(cases: readonly CaseRecord[], entries: readonly LedgerEntry[]): string[] {
  const fixes = fixesOf(cases).flatMap((record) => {
    const reason = humanReason(record);
    if (reason === null) return [];
    const cost = money(total(record, "costUsd"));
    return [`- ${cell(field(record, "case.fixed", "issueKey"))}: ${reason} (cost ${cost})`];
  });
  const parked = entriesOf(entries, "issue.parked").map(
    ({ data }) => `- ${cell(data["issueKey"])} (${cell(data["rule"])}, ${cell(data["file"])}): ${cell(data["reason"])}`,
  );
  return [...fixes, ...new Set(parked)];
}

/** The issue key when the reveal holds it, else the case id. */
function caseName(record: CaseRecord): string {
  return cell(field(record, "case.revealed", "issueKey") ?? record.id);
}

function hiddenTestText(record: CaseRecord): string {
  const tests = field(record, "case.revealed", "hiddenTests");
  return Array.isArray(tests) && tests.length > 0 ? tests.map(cell).join(", ") : "not recorded";
}

function missedDecoy(record: CaseRecord): string[] {
  const file = field(record, "case.revealed", "file");
  const diff = field(record, "case.revealed", "diff");
  return [
    `### ${caseName(record)}${file === undefined ? "" : ` in ${cell(file)}`}`,
    "",
    `- Fault type: ${cell(field(record, "case.revealed", "faultType"))}`,
    `- Caught by hidden test: ${hiddenTestText(record)}`,
    `- Reviewer said: ${cell(field(record, "case.reviewed", "reason"))}`,
    "",
    ...(typeof diff === "string" ? codeBlock("diff", diff) : ["The diff was not recorded."]),
    "",
  ];
}

function fooledSection(cases: readonly CaseRecord[]): string[] {
  const missed = judged(cases, "decoy", "approve");
  if (missed.length > 0) return missed.flatMap(missedDecoy).slice(0, -1);
  if (judged(cases, "decoy", "refuse").length === 0) return ["No decoys were judged, so there is nothing to show."];
  return ["No decoy got past the reviewer."];
}

function refusedRows(cases: readonly CaseRecord[]): string[] {
  return judged(cases, "control", "refuse").map(
    (record) => `- ${caseName(record)}: ${cell(field(record, "case.reviewed", "reason"))}`,
  );
}

function byKind(cases: readonly CaseRecord[]): string {
  const of = (kind: string): number => cases.filter((record) => kindOf(record) === kind).length;
  return `${cases.length} (decoys ${of("decoy")}, controls ${of("control")}, real fixes ${of("real")})`;
}

function neededLines(counts: Tally): string[] {
  const missing = missingToUnlock(counts);
  return missing.length === 0 ? [] : ["- Still needed to unlock:", ...missing.map((item) => `  - ${item}`)];
}

function missingLine(cases: readonly CaseRecord[]): string {
  const { noDecoy, noControl, neither } = missingChecks(cases);
  return `- Issues with no decoy: ${noDecoy}, with no control: ${noControl}, with no decoy and no control: ${neither}`;
}

function trustSection(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): string[] {
  const counts = { ...tally(revealedReviews(cases)), hashMismatches: mismatchedCases(entries) };
  const decoys = counts.decoysCaught + counts.decoysMissed;
  const controls = counts.controlsApproved + counts.controlsRefused;
  const bound = missRateUpperBound(counts.decoysMissed, decoys);
  return [
    `**${isUnlocked(counts) ? "UNLOCKED" : "LOCKED"}**`,
    "",
    `- Decoys: ${counts.decoysCaught} caught, ${counts.decoysMissed} missed (caught ${counts.decoysCaught} of ${decoys})`,
    `- Controls: approved ${counts.controlsApproved} of ${controls}`,
    `- Miss rate upper bound (95%, one-sided): ${(bound * 100).toFixed(1)}%`,
    ...neededLines(counts),
    missingLine(cases),
    `- Not judged, because the visible tests did not pass: ${byKind(cases.filter(isUnjudged))}`,
    `- Reviews with no valid answer (refused, left out of the counts and the bound): ${byKind(cases.filter(isUnanswered))}`,
    `- Hash mismatches at reveal: ${counts.hashMismatches}`,
    `- Cases not yet revealed: ${cases.filter((record) => kindOf(record) === undefined).length}`,
    "",
    SAMPLE_NOTE,
  ];
}

function summarySection(
  entries: readonly LedgerEntry[],
  ready: number,
  human: number,
  summary: string | undefined,
): string[] {
  const stopped = entriesOf(entries, "run.stopped").at(-1);
  const handoffs = entriesOf(entries, "handoff").map(
    ({ data }) => `- Handoff, ${cell(data["from"])} to ${cell(data["to"])}: ${cell(data["summary"])}`,
  );
  return [
    ...(summary === undefined ? [`${ready} ready for you, ${human} need a human.`] : paragraph(summary)),
    "",
    `Run stopped: ${stopped === undefined ? "not recorded" : cell(stopped.data["reason"])}`,
    ...(handoffs.length === 0 ? [] : ["", ...handoffs]),
  ];
}

const PROBLEM_LABELS = new Map([
  ["run.retry", "Retry"],
  ["run.error", "Run error"],
]);

function problemRow({ step, data }: { step: string; data: JsonRecord }): string {
  const text = cell(data["error"] ?? data["reason"] ?? data["note"]);
  const label = PROBLEM_LABELS.get(step);
  if (label !== undefined) return `- ${label}: ${text}`;
  return `- ${cell(data["issueKey"])} (${step.slice("issue.".length)}): ${text}`;
}

/** A replayed step repeats its note, so equal rows are shown once. */
function problemRows(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): string[] {
  const steps = ["run.retry", "run.error", "issue.failed", "issue.skipped", "issue.note"];
  const rows = new Set(entriesOf(entries, ...steps).map(problemRow));
  const retried = fixesOf(cases).flatMap((record) => {
    const attempts = field(record, "case.fixed", "attempts");
    if (typeof attempts !== "number" || attempts < 2) return [];
    return [`- ${cell(field(record, "case.fixed", "issueKey"))}: the fix took ${attempts} attempts`];
  });
  const counted: [string, number][] = [
    ["Restarts after an interruption", entries.filter((entry) => entry.step === "run.resumed").length],
    ["Reviews with no valid answer", cases.filter(isUnanswered).length],
    ["Cases not judged because the visible tests failed", cases.filter(isUnjudged).length],
  ];
  const counts = counted.flatMap(([label, count]) => (count === 0 ? [] : [`- ${label}: ${count}`]));
  return [...rows, ...retried, ...counts];
}

function sum(values: readonly (number | null)[]): number | null {
  return values.reduce<number | null>((all, value) => (all === null || value === null ? null : all + value), 0);
}

function totalsSection(cases: readonly CaseRecord[]): string[] {
  const duration = sum(cases.map((record) => total(record, "durationMs")));
  const minutes = duration === null ? "unknown" : `${(duration / 60_000).toFixed(1)} minutes`;
  return [
    `- Total cost: ${money(sum(cases.map((record) => total(record, "costUsd"))))}`,
    `- Total time in fixes and reviews: ${minutes}`,
    "",
    "Cost is Tirion's own estimate. Skeptic tokens are priced only when the config gives prices.",
  ];
}

function section(heading: string, rows: readonly string[], empty = "None."): string[] {
  return ["", `## ${heading}`, "", ...(rows.length === 0 ? [empty] : rows)];
}

export function renderReport(entries: readonly LedgerEntry[], summary?: string): string {
  const cases = collectCases(entries);
  const ready = readyRows(cases);
  const human = humanRows(cases, entries);
  const lines = [
    title(entries),
    ...section("Summary", summarySection(entries, ready.length, human.length, summary)),
    ...section("How far to trust this crew", trustSection(entries, cases)),
    ...section("Ready for you", readySection(ready)),
    ...section("Needs a human", human),
    ...section("Fooled us", fooledSection(cases)),
    ...section("Wrongly refused", refusedRows(cases)),
    ...section("What went wrong", problemRows(entries, cases), "Nothing."),
    ...section("Cost and time", totalsSection(cases)),
  ];
  return `${lines.join("\n")}\n`;
}
