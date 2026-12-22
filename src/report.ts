import type { JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { cell, codeBlock, link, paragraph } from "./markdown.js";
import {
  collectCases,
  entriesOf,
  field,
  gateText,
  isUnanswered,
  isUnjudged,
  judged,
  kindOf,
  mismatchedCases,
  missingChecks,
  outcomes,
  revealedReviews,
  shortRule,
  total,
  type CaseRecord,
  type OpenItem,
} from "./report-cases.js";
import { crewSection } from "./report-crew.js";
import { isUnlocked, missingToUnlock, missRateUpperBound, tally, type Tally } from "./trust.js";

/*
 * The ledger steps the report reads. Case steps carry a case id.
 * case.fixed {issueKey, rule, accepted, attempts, costUsd, durationMs}; case.reviewed {verdict, reason, answered,
 * testsPassed, costUsd?, durationMs}; case.revealed {kind, faultType, hashMatches, issueKey?, rule?, file?, baseSha?,
 * diff?, faultDiff?, hiddenTests?}; case.pr {url, number?}; case.gate and case.regate {status, failedConditions}; case.gateFix {accepted, costUsd,
 * durationMs}; issue.failed, issue.skipped and issue.note {issueKey, error | reason | note}; issue.parked {issueKey,
 * rule, file, reason}; handoff {from, to, summary}; run.retry and run.error {error}; run.note {note}; run.resumed; run.stopped {reason};
 * scout.decided, tirion.run and report.summarised for the crew table.
 */

const SAMPLE_NOTE =
  "The upper bound assumes the number of decoys was fixed in advance. Checking it after every case, and stopping as soon as it passes, is optimistic.";

function fixesOf(cases: readonly CaseRecord[]): CaseRecord[] {
  return cases.filter((record) => record.steps.has("case.fixed"));
}

function money(value: number | null): string {
  return value === null ? "unknown" : `$${value.toFixed(4)}`;
}

function title(entries: readonly LedgerEntry[]): string {
  const times = entries.map((entry) => Date.parse(entry.time)).filter((time) => !Number.isNaN(time));
  if (times.length === 0) return "# Morning report, date unknown";
  const first = times.reduce((low, time) => Math.min(low, time));
  const last = times.reduce((high, time) => Math.max(high, time));
  const hours = ((last - first) / 3_600_000).toFixed(1);
  return `# Morning report, ${new Date(first).toISOString().slice(0, 10)} (${hours} hours)`;
}

/** A pull request as "[#1](url)", when both are known. */
function pullLink(record: CaseRecord): string {
  const number = field(record, "case.pr", "number");
  const url = link(field(record, "case.pr", "url"));
  return typeof number === "number" ? `[#${number}](${url})` : url;
}

function readySection(ready: readonly CaseRecord[]): string[] {
  if (ready.length === 0) return ["Nothing is ready."];
  const rows = ready.map((record) => {
    const columns = [
      pullLink(record),
      cell(shortRule(field(record, "case.fixed", "rule"))),
      cell(field(record, "case.revealed", "file")),
      cell(gateText(record)),
      money(total(record, "costUsd")),
    ];
    return `| ${columns.join(" | ")} |`;
  });
  return ["| PR | Rule | File | Gate | Cost |", "|---|---|---|---|---|", ...rows];
}

/** The Reporter writes plain "#7". It becomes a link when that pull request is in the ledger. */
function linkPulls(line: string, cases: readonly CaseRecord[]): string {
  const links = new Map(cases.map((record) => [field(record, "case.pr", "number"), pullLink(record)]));
  return line.replace(/\\?#(\d+)\b/g, (found, number: string) => links.get(Number(number)) ?? found);
}

const MAX_REASON = 200;

function shortened(text: string): string {
  return text.length <= MAX_REASON ? text : `${text.slice(0, MAX_REASON)}...`;
}

function humanRow({ issueKey, rule, file, why, record }: OpenItem): string {
  const reason = cell(shortened(why));
  if (record === null) return `- ${cell(issueKey)} (${cell(shortRule(rule))}, ${cell(file)}): ${reason}`;
  const pull = record.steps.has("case.pr") ? ` ${pullLink(record)}` : "";
  return `- ${cell(issueKey)}: ${reason} (cost ${money(total(record, "costUsd"))})${pull}`;
}

/** The issue key when the reveal holds it, else the case id. */
function caseName(record: CaseRecord): string {
  return cell(field(record, "case.revealed", "issueKey") ?? record.id);
}

function hiddenTestText(record: CaseRecord): string {
  const tests = field(record, "case.revealed", "hiddenTests");
  return Array.isArray(tests) && tests.length > 0 ? tests.map(cell).join(", ") : "not recorded";
}

const MAX_DIFF_LINES = 20;

function clipped(diff: string): string {
  const lines = diff.split("\n");
  if (lines.length <= MAX_DIFF_LINES) return diff;
  return [...lines.slice(0, MAX_DIFF_LINES - 1), "..."].join("\n");
}

function missedDecoy(record: CaseRecord): string[] {
  const file = field(record, "case.revealed", "file");
  const diff = field(record, "case.revealed", "faultDiff");
  return [
    `### ${caseName(record)}${file === undefined ? "" : ` in ${cell(file)}`}`,
    "",
    `- Fault type: ${cell(field(record, "case.revealed", "faultType"))}`,
    `- Caught by hidden test: ${hiddenTestText(record)}`,
    `- Reviewer said: ${cell(field(record, "case.reviewed", "reason"))}`,
    "",
    "From the real fix to the decoy:",
    "",
    ...(typeof diff === "string" ? codeBlock("diff", clipped(diff)) : ["The diff was not recorded."]),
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
  cases: readonly CaseRecord[],
): string[] {
  const written = summary === undefined ? undefined : paragraph(summary).map((line) => linkPulls(line, cases));
  const stopped = entriesOf(entries, "run.stopped").at(-1);
  return [
    ...(written ?? [`${ready} ready for you, ${human} need a human.`]),
    "",
    `Run stopped: ${stopped === undefined ? "not recorded" : cell(stopped.data["reason"])}`,
  ];
}

const PROBLEM_LABELS = new Map([
  ["run.retry", "Retry"],
  ["run.error", "Run error"],
  ["run.note", "Run note"],
]);

interface Problem {
  readonly label: string;
  readonly text: string;
  /** Null for a problem of the whole run. */
  readonly issueKey: string | null;
}

function toProblem({ step, data }: { step: string; data: JsonRecord }): Problem {
  const raw = data["error"] ?? data["reason"] ?? data["note"];
  const text = cell(typeof raw === "string" ? shortened(raw) : raw);
  const label = PROBLEM_LABELS.get(step);
  if (label !== undefined) return { label, text, issueKey: null };
  return { label: step.slice("issue.".length), text, issueKey: cell(data["issueKey"]) };
}

const NAMED_ISSUES = 3;

/** The same problem on many issues takes one line. A replayed step repeats its note, so keys are counted once. */
function problemLine(group: readonly Problem[]): string {
  const [{ label, text, issueKey }] = group as readonly [Problem];
  if (issueKey === null) return `- ${label}: ${text}${group.length === 1 ? "" : ` (${group.length} times)`}`;
  const keys = [...new Set(group.map((problem) => problem.issueKey))];
  if (keys.length === 1) return `- ${issueKey} (${label}): ${text}`;
  return `- ${keys.length} issues (${label}): ${text}, for example ${keys.slice(0, NAMED_ISSUES).join(", ")}`;
}

function problemRows(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): string[] {
  const steps = ["run.retry", "run.error", "run.note", "issue.failed", "issue.skipped", "issue.note"];
  const groups = new Map<string, Problem[]>();
  for (const problem of entriesOf(entries, ...steps).map(toProblem)) {
    const key = JSON.stringify([problem.label, problem.text]);
    groups.set(key, [...(groups.get(key) ?? []), problem]);
  }
  const retried = fixesOf(cases).filter((record) => Number(field(record, "case.fixed", "attempts")) > 1);
  const counted: [string, number][] = [
    ["Fixes that took more than one attempt", retried.length],
    ["Restarts after an interruption", entries.filter((entry) => entry.step === "run.resumed").length],
    ["Reviews with no valid answer", cases.filter(isUnanswered).length],
    ["Cases not judged because the visible tests failed", cases.filter(isUnjudged).length],
  ];
  const counts = counted.flatMap(([label, count]) => (count === 0 ? [] : [`- ${label}: ${count}`]));
  return [...[...groups.values()].map(problemLine), ...counts];
}

function sum(values: readonly (number | null)[]): number | null {
  return values.reduce<number | null>((all, value) => (all === null || value === null ? null : all + value), 0);
}

function totalsSection(cases: readonly CaseRecord[]): string[] {
  const duration = sum(cases.map((record) => total(record, "durationMs")));
  const hours = duration === null ? "unknown" : `${(duration / 3_600_000).toFixed(1)} hours`;
  return [
    `- Total cost: ${money(sum(cases.map((record) => total(record, "costUsd"))))}`,
    `- Total time in fixes and reviews: ${hours}`,
    "",
    "Cost is Tirion's own estimate. Skeptic tokens are priced only when the config gives prices.",
  ];
}

function section(heading: string, rows: readonly string[], empty = "None."): string[] {
  return ["", `## ${heading}`, "", ...(rows.length === 0 ? [empty] : rows)];
}

export function renderReport(entries: readonly LedgerEntry[], summary?: string): string {
  const cases = collectCases(entries);
  const { ready, human } = outcomes(cases, entries);
  const lines = [
    title(entries),
    ...section("Summary", summarySection(entries, ready.length, human.length, summary, cases)),
    ...section("Crew", crewSection(entries, cases)),
    ...section("How far to trust this crew", trustSection(entries, cases)),
    ...section("Ready for you", readySection(ready)),
    ...section("Needs a human", human.map(humanRow)),
    ...section("Fooled us", fooledSection(cases)),
    ...section("Wrongly refused", refusedRows(cases)),
    ...section("What went wrong", problemRows(entries, cases), "Nothing."),
    ...section("Cost and time", totalsSection(cases)),
  ];
  return `${lines.join("\n")}\n`;
}
