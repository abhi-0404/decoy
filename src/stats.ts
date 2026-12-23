/** One table of a run's numbers for the README, from the ledger alone and with the report's own functions. */
import { duplicateNote, pullCount } from "./changes.js";
import type { LedgerEntry } from "./ledger.js";
import { cell } from "./markdown.js";
import { recheckRow, type Recheck } from "./recheck.js";
import { HANDLED } from "./night-queue.js";
import {
  collectCases,
  entriesOf,
  field,
  isUnanswered,
  lastGate,
  outcomes,
  refusedAtFirst,
  repeatNote,
  rescuedByRework,
  toldApart,
  trustCounts,
  type CaseRecord,
} from "./report-cases.js";
import { acceptedFixes } from "./report-crew.js";
import { clockFacts, ist, money, span, totalSpent } from "./report-totals.js";
import { isUnlocked, missRateUpperBound } from "./trust.js";

type Row = readonly [measure: string, value: string | number];

function timeRows(entries: readonly LedgerEntry[]): Row[] {
  const times = span(entries);
  const clock = clockFacts(entries);
  return [
    ["Start", ist(times?.first)],
    ["End", ist(times?.last)],
    ["Wall-clock time", clock.wall],
    ["Active time", clock.active],
    ["Longest gap between heartbeats", clock.longestGap],
    ["Restarts", clock.restarts],
  ];
}

function gates(cases: readonly CaseRecord[]): string {
  const first = (status: string): number => cases.filter((record) => field(record, "case.gate", "status") === status).length;
  return `${first("OK")} passed, ${first("ERROR")} failed`;
}

function workRows(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): Row[] {
  const handled = new Set(entriesOf(entries, ...HANDLED).map(({ data }) => data["issueKey"]));
  return [
    ["Issues handled", handled.size],
    ["Tirion runs", entriesOf(entries, "tirion.run").length],
    ["Accepted fixes", acceptedFixes(entries)],
    ["PRs opened", pullCount(cases).text],
    ["First quality gate", gates(cases)],
    ["Sent to a human", outcomes(cases, entries).human.length],
  ];
}

function trustRows(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): Row[] {
  const counts = trustCounts(entries, cases);
  const decoys = counts.decoysCaught + counts.decoysMissed;
  const { told, total } = toldApart(cases);
  const controls = counts.controlsApproved + counts.controlsRefused;
  return [
    ["Decoys", `${counts.decoysCaught} caught, ${counts.decoysMissed} missed`],
    ["Told apart", `${told} of ${total}`],
    ["Controls approved", `${counts.controlsApproved} of ${controls}`],
    ["Fixes refused at first, rescued by a rework", `${refusedAtFirst(cases).length} refused, ${rescuedByRework(cases).length} rescued`],
    ["Unanswered reviews", cases.filter(isUnanswered).length],
    ["Miss rate upper bound (95%, one-sided)", `${(missRateUpperBound(counts.decoysMissed, decoys) * 100).toFixed(1)}%`],
    ["Lock", isUnlocked(counts) ? "UNLOCKED" : "LOCKED"],
  ];
}

function costRows(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): Row[] {
  const spent = totalSpent(entries);
  const passed = cases.filter((record) => record.steps.has("case.pr") && lastGate(record) === "OK").length;
  return [
    ["Total cost", money(spent)],
    ["Cost per PR with a passed gate", passed === 0 ? "no PR passed its gate" : money(spent / passed)],
  ];
}

/** Rows that are there only when they have something to say. */
function noteRows(entries: readonly LedgerEntry[], cases: readonly CaseRecord[], recheck: Recheck | null): Row[] {
  const duplicates = duplicateNote(entries);
  const repeated = repeatNote(cases);
  return [
    ...(duplicates === null ? [] : [["Duplicate fixes", duplicates] as const]),
    ...(repeated === null ? [] : [["Repeats", repeated] as const]),
    ...(recheck === null ? [] : [recheckRow(cases, recheck, cell(recheck.tool))]),
  ];
}

export function renderStats(entries: readonly LedgerEntry[], recheck: Recheck | null = null): string {
  const cases = collectCases(entries);
  const rows = [
    ...timeRows(entries),
    ...workRows(entries, cases),
    ...trustRows(entries, cases),
    ...noteRows(entries, cases, recheck),
    ...costRows(entries, cases),
  ];
  return ["| Measure | Value |", "|---|---|", ...rows.map(([measure, value]) => `| ${measure} | ${value} |`)].join("\n");
}
