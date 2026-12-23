import { duplicateNote, pullCount } from "./changes.js";
import type { LedgerEntry } from "./ledger.js";
import { recheckText, type Recheck } from "./recheck.js";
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
  repeatNote,
  rescuedByRework,
  shortRule,
  toldApart,
  total,
  trustCounts,
  type CaseRecord,
  type OpenItem,
} from "./report-cases.js";
import { crewSection } from "./report-crew.js";
import {
  caseName,
  faultDiff,
  hiddenTests,
  linesText,
  reasonText,
  SAMPLE_NOTE,
  shortened,
} from "./report-facts.js";
import { noteLines, problemLine, spotFinder, spotName, trouble, type FindSpot, type Trouble } from "./report-problems.js";
import { money, span, totalsSection } from "./report-totals.js";
import type { Queue } from "./run-queue.js";
import { clip } from "./tirion-note.js";
import { isUnlocked, missingToUnlock, missRateUpperBound, type Tally } from "./trust.js";

/*
 * The ledger steps the report reads. Case steps carry a case id.
 * case.fixed {issueKey, rule, accepted, attempts, costUsd, durationMs}; case.reviewed {verdict, reason, answered,
 * testsPassed, costUsd?, durationMs}; case.revealed {kind, faultType, hashMatches, issueKey?, rule?, message?, file?, baseSha?,
 * diff?, hiddenTests?}; case.pr {url, number?, added, removed, warning?}; case.gatePushed {added, removed, warning?};
 * case.gate and case.regate {status, failedConditions, durationMs}; case.rework and
 * case.gateFix {accepted, costUsd, durationMs}; issue.failed, issue.skipped, issue.abandoned and issue.note
 * {issueKey, error | reason | note}; issue.parked {issueKey, rule, file, reason}; issue.duplicate {issueKey,
 * earlierIssueKey, url}; handoff {from, to, summary};
 * run.waiting {reason}; run.needs_human, run.error and model.error {error}; run.note {note}; run.heartbeat;
 * run.resumed; run.stopped {reason}; tirion.started, scout.decided, tirion.run and report.summarised.
 */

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

/** An approval after a rework must not hide that the first fix was refused. */
function reworkedSection(cases: readonly CaseRecord[]): string[] {
  const rows = rescuedByRework(cases).map((record) => {
    const name = record.steps.has("case.pr") ? pullLink(record) : cell(caseName(record));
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

function humanRow({ issueKey, rule, file, why, record }: OpenItem, find: FindSpot): string {
  const line = `- ${spotName(find(issueKey, rule, file), cell)}: ${cell(shortened(why))}`;
  if (record === null) return line;
  const pull = record.steps.has("case.pr") ? ` ${pullLink(record)}` : "";
  return `${line} (cost ${money(total(record, "costUsd"))})${pull}`;
}

function hiddenTestText(record: CaseRecord): string {
  const tests = hiddenTests(record);
  return tests.length > 0 ? tests.map(cell).join(", ") : "not recorded";
}

const MAX_DIFF_LINES = 20;

function clipped(diff: string): string {
  const lines = diff.split("\n");
  if (lines.length <= MAX_DIFF_LINES) return diff;
  return [...lines.slice(0, MAX_DIFF_LINES - 1), "..."].join("\n");
}

function missedDecoy(record: CaseRecord, cases: readonly CaseRecord[]): string[] {
  const file = field(record, "case.revealed", "file");
  const where = file === undefined ? "" : " in " + cell(file);
  const diff = faultDiff(record, cases);
  return [
    `### ${cell(caseName(record))}${where}`,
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

function refusedRows(cases: readonly CaseRecord[], find: FindSpot): string[] {
  return judged(cases, "control", "refuse").map((record) => {
    const about = (name: string): unknown => field(record, "case.revealed", name);
    const spot = find(String(caseName(record)), about("rule"), about("file"));
    return `- ${spotName(spot, cell)}: ${cell(field(record, "case.reviewed", "reason"))}`;
  });
}

function wrongSection({ problems, notes }: Trouble): string[] {
  const rows = problems.map((problem) => `- ${problemLine(problem, cell)}`);
  const below = notes.flatMap((note) => noteLines(note, cell));
  const after = below.length === 0 ? [] : ["", "### Notes", "", ...below];
  return [...section("What went wrong", rows, "Nothing."), ...after];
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

function recheckLines(cases: readonly CaseRecord[], recheck: Recheck | null): string[] {
  return recheck === null ? [] : ["", recheckText(cases, recheck, cell(recheck.tool))];
}

function trustSection(entries: readonly LedgerEntry[], cases: readonly CaseRecord[], recheck: Recheck | null): string[] {
  const repeated = repeatNote(cases);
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
    ...(repeated === null ? [] : [`- ${repeated}`]),
    `- Miss rate upper bound (95%, one-sided): ${(bound * 100).toFixed(1)}%`,
    ...neededLines(counts),
    missingLine(cases),
    `- Not judged, because the visible tests did not pass: ${byKind(cases.filter(isUnjudged))}`,
    `- Reviews with no valid answer (refused, left out of the counts and the bound): ${byKind(cases.filter(isUnanswered))}`,
    `- Hash mismatches at reveal: ${counts.hashMismatches}`,
    `- Cases not yet revealed: ${cases.filter((record) => kindOf(record) === undefined).length}`,
    ...faultTable(cases),
    ...recheckLines(cases, recheck),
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
  const pulls = pullCount(cases);
  const duplicates = duplicateNote(entries);
  return [
    ...(written ?? [`${ready} ready for you, ${human} need a human.`]),
    ...(pulls.qualified ? ["", `Pull requests: ${pulls.text}`] : []),
    ...(duplicates === null ? [] : ["", duplicates]),
    "",
    `Run stopped: ${stopped === undefined ? "not recorded" : cell(stopped.data["reason"])}`,
  ];
}

function section(heading: string, rows: readonly string[], empty = "None."): string[] {
  return ["", `## ${heading}`, "", ...(rows.length === 0 ? [empty] : rows)];
}

export function renderReport(
  entries: readonly LedgerEntry[],
  summary?: string,
  queue: Queue = new Map(),
  recheck: Recheck | null = null,
): string {
  const cases = collectCases(entries);
  const find = spotFinder(entries, queue);
  const { ready, human } = outcomes(cases, entries);
  const lines = [
    title(entries),
    ...section("Summary", summarySection(entries, ready.length, human.length, summary, cases)),
    ...section("Crew", crewSection(entries, cases)),
    ...section("How far to trust this crew", trustSection(entries, cases, recheck)),
    ...section("Ready for you", readySection(ready)),
    ...notesSection(cases),
    ...reworkedSection(cases),
    ...section("Needs a human", human.map((item) => humanRow(item, find))),
    ...section("Fooled us", fooledSection(cases)),
    ...section("Wrongly refused", refusedRows(cases, find)),
    ...wrongSection(trouble(entries, cases, find)),
    ...section("Cost and time", totalsSection(entries, cases)),
  ];
  return `${lines.join("\n")}\n`;
}
