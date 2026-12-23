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

const IST_OFFSET_MS = 5.5 * 3_600_000;

export function ist(time: number | undefined): string {
  if (time === undefined) return "unknown";
  return `${new Date(time + IST_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ")} IST`;
}

function hours(ms: number): string {
  return `${(ms / 3_600_000).toFixed(1)} hours`;
}

/** A working run logs a heartbeat every five minutes, so a longer silence means nothing was running. */
const MAX_ACTIVE_GAP_MS = 10 * 60_000;

/** The time between entries, leaving out long gaps and the time before each restart. */
function activeMs(entries: readonly LedgerEntry[]): number {
  return entries.reduce((sum, entry, index) => {
    const before = entries[index - 1];
    if (before === undefined || entry.step === "run.resumed") return sum;
    const gap = Date.parse(entry.time) - Date.parse(before.time) || 0;
    return gap > MAX_ACTIVE_GAP_MS ? sum : sum + gap;
  }, 0);
}

function longestGap(entries: readonly LedgerEntry[]): string {
  const beats = timesOf(entries.filter((entry) => entry.step === "run.heartbeat"));
  const gaps = beats.slice(1).map((time, index) => time - (beats[index] ?? time));
  return gaps.length === 0 ? "unknown" : `${(Math.max(...gaps) / 60_000).toFixed(1)} minutes`;
}

export interface ClockFacts {
  readonly wall: string;
  readonly active: string;
  readonly longestGap: string;
  readonly restarts: number;
}

export function clockFacts(entries: readonly LedgerEntry[]): ClockFacts {
  const times = span(entries);
  return {
    wall: times === null ? "unknown" : hours(times.last - times.first),
    active: times === null ? "unknown" : hours(activeMs(entries)),
    longestGap: longestGap(entries),
    restarts: entries.filter((entry) => entry.step === "run.resumed").length,
  };
}

function clockRows(entries: readonly LedgerEntry[]): string[] {
  const clock = clockFacts(entries);
  return [
    `- Wall-clock time: ${clock.wall}`,
    `- Active time: ${clock.active}`,
    `- Longest gap between heartbeats: ${clock.longestGap}`,
    `- Restarts: ${clock.restarts}`,
  ];
}

/** The amount the run assumed for a Tirion run with no reported cost. */
function assumedUsd(entries: readonly LedgerEntry[]): number {
  const assumed = entriesOf(entries, "run.start")[0]?.data["unknownRunUsd"];
  return typeof assumed === "number" ? assumed : 1;
}

/** Everything spent, including runs that failed and issues that ended with no accepted fix. */
export function totalSpent(entries: readonly LedgerEntry[]): number {
  return spentUsd(entries, assumedUsd(entries));
}

function costRows(entries: readonly LedgerEntry[]): string[] {
  const unknownRunUsd = assumedUsd(entries);
  const priced = entriesOf(entries, "tirion.run").filter(({ data }) => typeof data["costUsd"] === "number");
  const unpriced = entriesOf(entries, "tirion.started").length - priced.length;
  const note = `  - Includes ${money(unknownRunUsd)} assumed for each Tirion run that reported no cost: ${unpriced}`;
  return [`- Total cost: ${money(totalSpent(entries))}`, ...(unpriced > 0 ? [note] : [])];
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
