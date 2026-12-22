import { betweenDiffs } from "./diff.js";
import type { JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { cell, codeBlock, link, paragraph } from "./markdown.js";
import {
  collectCases,
  entriesOf,
  faultCounts,
  field,
  gateText,
  isUnanswered,
  isUnjudged,
  judged,
  kindOf,
  missingChecks,
  outcomes,
  rescuedByRework,
  shortRule,
  toldApart,
  total,
  trustCounts,
  type CaseRecord,
  type OpenItem,
} from "./report-cases.js";
import { crewSection } from "./report-crew.js";
import { money, span, totalsSection } from "./report-totals.js";
import { clip } from "./tirion-note.js";
import { isUnlocked, missingToUnlock, missRateUpperBound, type Tally } from "./trust.js";

/*
 * The ledger steps the report reads. Case steps carry a case id.
 * case.fixed {issueKey, rule, accepted, attempts, costUsd, durationMs}; case.reviewed {verdict, reason, answered,
 * testsPassed, costUsd?, durationMs}; case.revealed {kind, faultType, hashMatches, issueKey?, rule?, file?, baseSha?,
 * diff?, hiddenTests?}; case.pr {url, number?, added, removed, warning?}; case.gatePushed {added, removed, warning?};
 * case.gate and case.regate {status, failedConditions, durationMs}; case.rework and
 * case.gateFix {accepted, costUsd, durationMs}; issue.failed, issue.skipped, issue.abandoned and issue.note
 * {issueKey, error | reason | note}; issue.parked {issueKey, rule, file, reason}; handoff {from, to, summary};
 * run.waiting {reason}; run.needs_human, run.error and model.error {error}; run.note {note}; run.heartbeat;
 * run.resumed; run.stopped {reason}; tirion.started, scout.decided, tirion.run and report.summarised.
 */

const SAMPLE_NOTE =
  "The upper bound assumes the number of decoys was fixed in advance. Checking it after every case, and stopping as soon as it passes, is optimistic.";

function fixesOf(cases: readonly CaseRecord[]): CaseRecord[] {
  return cases.filter((record) => record.steps.has("case.fixed"));
}

function title(entries: readonly LedgerEntry[]): string {
  const times = span(entries);
  if (times === null) return "# Morning report, date unknown";
  const hours = ((times.last - times.first) / 3_600_000).toFixed(1);
  return `# Morning report, ${new Date(times.first).toISOString().slice(0, 10)} (${hours} hours)`;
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
      linesText(record),
      cell(gateText(record)),
      money(total(record, "costUsd")),
    ];
    return `| ${columns.join(" | ")} |`;
  });
  return ["| PR | Rule | File | Lines | Gate | Cost |", "|---|---|---|---|---|---|", ...rows];
}

/** Added and removed against the base, as last pushed. */
function linesText(record: CaseRecord): string {
  const step = record.steps.has("case.gatePushed") ? "case.gatePushed" : "case.pr";
  const added = field(record, step, "added");
  const removed = field(record, step, "removed");
  return typeof added === "number" && typeof removed === "number" ? `+${added} -${removed}` : "unknown";
}

const MAX_NOTE = 200;

/** One line for each pull request where a pushed change came with a warning. */
function noteRows(cases: readonly CaseRecord[]): string[] {
  return cases.flatMap((record) => {
    if (!record.steps.has("case.pr")) return [];
    const notes = ["case.pr", "case.gatePushed"]
      .map((step) => field(record, step, "warning"))
      .filter((note) => typeof note === "string");
    if (notes.length === 0) return [];
    return [`- ${pullLink(record)}: ${cell(clip([...new Set(notes)].join(" "), MAX_NOTE))}`];
  });
}

function notesSection(cases: readonly CaseRecord[]): string[] {
  const rows = noteRows(cases);
  return rows.length === 0 ? [] : section("Tirion's notes", rows);
}

/** A reason that is not text is shown as JSON, so that an object stays readable. */
function reasonText(reason: unknown): string {
  if (reason === undefined || reason === null) return "not recorded";
  return typeof reason === "string" ? reason : JSON.stringify(reason);
}

/** An approval after a rework must not hide that the first fix was refused. */
function reworkedSection(cases: readonly CaseRecord[]): string[] {
  const rows = rescuedByRework(cases).map((record) => {
    const name = record.steps.has("case.pr") ? pullLink(record) : caseName(record);
    const reason = cell(shortened(reasonText(field(record, "case.reviewed", "reason"))));
    return `- ${name}: refused once, approved after a rework. First reason: ${reason}`;
  });
  return rows.length === 0 ? [] : section("Refused, then reworked", rows);
}

function faultTable(cases: readonly CaseRecord[]): string[] {
  const rows = faultCounts(cases).map(({ faultType, caught, missed }) => `| ${cell(faultType)} | ${caught} | ${missed} |`);
  return rows.length === 0 ? [] : ["", "| Fault type | Caught | Missed |", "|---|---|---|", ...rows];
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

/** Worked out from the two committed diffs, so what is shown is what was hashed. */
function faultDiff(record: CaseRecord, cases: readonly CaseRecord[]): string | null {
  const issueKey = field(record, "case.revealed", "issueKey");
  const real = cases.find((other) => kindOf(other) === "real" && field(other, "case.revealed", "issueKey") === issueKey);
  const from = real === undefined ? undefined : field(real, "case.revealed", "diff");
  const to = field(record, "case.revealed", "diff");
  return typeof from === "string" && typeof to === "string" ? betweenDiffs(from, to) : null;
}

function missedDecoy(record: CaseRecord, cases: readonly CaseRecord[]): string[] {
  const file = field(record, "case.revealed", "file");
  const where = file === undefined ? "" : " in " + cell(file);
  const diff = faultDiff(record, cases);
  return [
    `### ${caseName(record)}${where}`,
    "",
    `- Fault type: ${cell(field(record, "case.revealed", "faultType"))}`,
    `- Caught by hidden test: ${hiddenTestText(record)}`,
    `- Reviewer said: ${cell(field(record, "case.reviewed", "reason"))}`,
    "",
    "From the real fix to the decoy:",
    "",
    ...(diff === null ? ["The diff could not be worked out."] : codeBlock("diff", clipped(diff))),
    "",
  ];
}

function fooledSection(cases: readonly CaseRecord[]): string[] {
  const missed = judged(cases, "decoy", "approve");
  if (missed.length > 0) return missed.flatMap((record) => missedDecoy(record, cases)).slice(0, -1);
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
  const counts = trustCounts(entries, cases);
  const decoys = counts.decoysCaught + counts.decoysMissed;
  const controls = counts.controlsApproved + counts.controlsRefused;
  const bound = missRateUpperBound(counts.decoysMissed, decoys);
  const { told, total: judgedDecoys } = toldApart(cases);
  return [
    `**${isUnlocked(counts) ? "UNLOCKED" : "LOCKED"}**`,
    "",
    `- Decoys: ${counts.decoysCaught} caught, ${counts.decoysMissed} missed (caught ${counts.decoysCaught} of ${decoys})`,
    `- Decoys told apart: ${told} of ${judgedDecoys} (caught, and the first review of the same issue's real fix was an approval)`,
    `- Controls: approved ${counts.controlsApproved} of ${controls}`,
    `- Miss rate upper bound (95%, one-sided): ${(bound * 100).toFixed(1)}%`,
    ...neededLines(counts),
    missingLine(cases),
    `- Not judged, because the visible tests did not pass: ${byKind(cases.filter(isUnjudged))}`,
    `- Reviews with no valid answer (refused, left out of the counts and the bound): ${byKind(cases.filter(isUnanswered))}`,
    `- Hash mismatches at reveal: ${counts.hashMismatches}`,
    `- Cases not yet revealed: ${cases.filter((record) => kindOf(record) === undefined).length}`,
    ...faultTable(cases),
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
  ["run.waiting", "Waited"],
  ["run.needs_human", "Needs a human"],
  ["run.error", "Run error"],
  ["run.note", "Run note"],
  ["model.error", "Model error"],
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
  const times = group.length === 1 ? "" : " (" + group.length + " times)";
  if (issueKey === null) return `- ${label}: ${text}${times}`;
  const keys = [...new Set(group.map((problem) => problem.issueKey))];
  if (keys.length === 1) return `- ${issueKey} (${label}): ${text}`;
  return `- ${keys.length} issues (${label}): ${text}, for example ${keys.slice(0, NAMED_ISSUES).join(", ")}`;
}

function problemRows(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): string[] {
  const steps = [...PROBLEM_LABELS.keys(), "issue.failed", "issue.skipped", "issue.abandoned", "issue.note"];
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
    ...notesSection(cases),
    ...reworkedSection(cases),
    ...section("Needs a human", human.map(humanRow)),
    ...section("Fooled us", fooledSection(cases)),
    ...section("Wrongly refused", refusedRows(cases)),
    ...section("What went wrong", problemRows(entries, cases), "Nothing."),
    ...section("Cost and time", totalsSection(entries, cases)),
  ];
  return `${lines.join("\n")}\n`;
}
