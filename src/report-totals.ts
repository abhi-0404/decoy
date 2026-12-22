import type { LedgerEntry } from "./ledger.js";
import { entriesOf, total, type CaseRecord } from "./report-cases.js";
import { spentUsd } from "./run-info.js";

export function money(value: number | null): string {
  return value === null ? "unknown" : `$${value.toFixed(4)}`;
}

function timesOf(entries: readonly LedgerEntry[]): number[] {
  return entries.map((entry) => Date.parse(entry.time)).filter((time) => !Number.isNaN(time));
}

/** The first and last time of the run, or null for a ledger with no time. */
export function span(entries: readonly LedgerEntry[]): { first: number; last: number } | null {
  const times = timesOf(entries);
  if (times.length === 0) return null;
  return { first: Math.min(...times), last: Math.max(...times) };
}

function hours(ms: number): string {
  return `${(ms / 3_600_000).toFixed(1)} hours`;
}

/** The time between entries, leaving out the time before each restart, when nothing was running. */
function activeMs(entries: readonly LedgerEntry[]): number {
  return entries.reduce((sum, entry, index) => {
    const before = entries[index - 1];
    if (before === undefined || entry.step === "run.resumed") return sum;
    return sum + (Date.parse(entry.time) - Date.parse(before.time) || 0);
  }, 0);
}

function longestGap(entries: readonly LedgerEntry[]): string {
  const beats = timesOf(entries.filter((entry) => entry.step === "run.heartbeat"));
  const gaps = beats.slice(1).map((time, index) => time - (beats[index] ?? time));
  return gaps.length === 0 ? "unknown" : `${(Math.max(...gaps) / 60_000).toFixed(1)} minutes`;
}

function clockRows(entries: readonly LedgerEntry[]): string[] {
  const times = span(entries);
  return [
    `- Wall-clock time: ${times === null ? "unknown" : hours(times.last - times.first)}`,
    `- Active time: ${times === null ? "unknown" : hours(activeMs(entries))}`,
    `- Longest gap between heartbeats: ${longestGap(entries)}`,
    `- Restarts: ${entries.filter((entry) => entry.step === "run.resumed").length}`,
  ];
}

/** Everything spent, including runs that failed and issues that ended with no accepted fix. */
function costRows(entries: readonly LedgerEntry[]): string[] {
  const assumed = entriesOf(entries, "run.start")[0]?.data["unknownRunUsd"];
  const unknownRunUsd = typeof assumed === "number" ? assumed : 1;
  const priced = entriesOf(entries, "tirion.run").filter(({ data }) => typeof data["costUsd"] === "number");
  const unpriced = entriesOf(entries, "tirion.started").length - priced.length;
  const note = `  - Includes ${money(unknownRunUsd)} assumed for each Tirion run that reported no cost: ${unpriced}`;
  return [`- Total cost: ${money(spentUsd(entries, unknownRunUsd))}`, ...(unpriced > 0 ? [note] : [])];
}

function workTime(cases: readonly CaseRecord[]): string {
  const durations = cases.map((record) => total(record, "durationMs"));
  const known = durations.filter((value) => value !== null);
  if (known.length < durations.length) return "unknown";
  return hours(known.reduce((sum, value) => sum + value, 0));
}

export function totalsSection(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): string[] {
  return [
    ...costRows(entries),
    `- Total time in fixes and reviews: ${workTime(cases)}`,
    ...clockRows(entries),
    "",
    "Cost is Tirion's own estimate. Model tokens are priced only when the config gives prices.",
  ];
}
