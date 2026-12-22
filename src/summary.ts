import { join } from "node:path";
import { handoff, modelCost } from "./agent-log.js";
import { oneLine } from "./agents/ask.js";
import { askReporter, type RunFacts } from "./agents/reporter.js";
import type { Environment } from "./env.js";
import type { JsonRecord } from "./json.js";
import type { Ledger, LedgerEntry } from "./ledger.js";
import { renderReport } from "./report.js";
import {
  collectCases,
  entriesOf,
  field,
  mismatchedCases,
  outcomes,
  revealedReviews,
  type CaseRecord,
  type OpenItem,
} from "./report-cases.js";
import { writeAtomic } from "./store.js";
import { isUnlocked, MAX_MISS_BOUND, missingToUnlock, missRateUpperBound, tally, type Tally } from "./trust.js";

function dataOf(entries: readonly LedgerEntry[], step: string): JsonRecord[] {
  return entriesOf(entries, step).map(({ data }) => data);
}

const NAMED = 3;

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function listed(items: readonly string[]): string {
  const more = items.length - NAMED;
  return `${items.slice(0, NAMED).join("; ")}${more > 0 ? `; and ${more} more in the report` : ""}`;
}

function readyFacts(ready: readonly CaseRecord[]): string[] {
  if (ready.length === 0) return ["No pull request is ready to merge."];
  const names = ready.map((record) => {
    const number = String(field(record, "case.pr", "number"));
    return `pull request #${number} in ${String(field(record, "case.revealed", "file"))}`;
  });
  return [`Ready to merge: ${counted(ready.length, "pull request")}: ${listed(names)}.`];
}

function needsFacts(human: readonly OpenItem[], failed: number): string[] {
  const waiting = human.map((item) => `${item.issueKey} (${oneLine(item.why, 80)})`);
  const facts = waiting.length === 0 ? [] : [`Needs you: ${counted(waiting.length, "issue")}: ${listed(waiting)}.`];
  if (failed > 0) facts.push(`${counted(failed, "issue")} stopped with an error and got no fix.`);
  return facts.length === 0 ? ["Nothing needs you."] : facts;
}

function decoyFacts({ decoysCaught, decoysMissed }: Tally): string[] {
  const total = decoysCaught + decoysMissed;
  if (total === 0) return ["No deliberately broken fix (decoy) was judged, so nothing shows the reviewer can be trusted."];
  const bound = (missRateUpperBound(decoysMissed, total) * 100).toFixed(1);
  return [
    `Deliberately broken fixes (decoys) judged: ${total}. The reviewer refused ${decoysCaught} of them.`,
    `With 95 percent confidence, it lets through at most ${bound} percent of broken fixes.`,
  ];
}

function reviewerFacts(counts: Tally): string[] {
  const controls = counts.controlsApproved + counts.controlsRefused;
  if (controls === 0) return decoyFacts(counts);
  const approved = `Of ${controls} harmless edits (controls), it approved ${counts.controlsApproved}; a refusal there is a false alarm.`;
  return [...decoyFacts(counts), approved];
}

function lockFacts(counts: Tally): string[] {
  const limit = `${MAX_MISS_BOUND * 100} percent`;
  if (isUnlocked(counts)) {
    return [`The lock is open: the reviewer is shown to let through at most ${limit} of broken fixes.`];
  }
  return [
    `The lock is closed, so read every change before you merge it. It opens when the reviewer is shown to let through at most ${limit} of broken fixes.`,
    `Still needed: ${missingToUnlock(counts).join(" ")}`,
  ];
}

export function runFacts(entries: readonly LedgerEntry[], stopReason: string): RunFacts {
  const cases = collectCases(entries);
  const counts = { ...tally(revealedReviews(cases)), hashMismatches: mismatchedCases(entries) };
  const { ready, human } = outcomes(cases, entries);
  const failed = new Set(dataOf(entries, "issue.failed").map((data) => data["issueKey"])).size;
  const named = [
    ...human.flatMap(({ issueKey, rule, file }) => [issueKey, rule, file]),
    ...dataOf(entries, "case.revealed").flatMap((data) => [data["issueKey"], data["rule"], data["file"]]),
  ];
  return {
    stopReason,
    ready: readyFacts(ready),
    needsYou: needsFacts(human, failed),
    reviewer: reviewerFacts(counts),
    lock: lockFacts(counts),
    names: [...new Set(named.filter((name): name is string => typeof name === "string"))],
  };
}

/** The Reporter gets the facts and nothing else. Its cost and words are logged for the report. */
export async function summarise(env: Environment, runId: string, stopReason: string): Promise<void> {
  const { ledger, config, adapters } = env;
  const facts = runFacts(ledger.entries(), stopReason);
  handoff(ledger, "workflow", "Reporter", { runId }, "facts of the run");
  const reply = await askReporter(facts, adapters.model);
  ledger.append("report.summarised", null, { ...reply, ...modelCost(config, reply) });
  const outcome = reply.answered ? "summary written" : "summary not usable, template sentence used";
  handoff(ledger, "Reporter", "human", { runId }, outcome);
}

export function writeReport(ledger: Ledger, runDir: string): string {
  const entries = ledger.entries();
  const last = dataOf(entries, "report.summarised").at(-1)?.["summary"];
  const path = join(runDir, "morning-report.md");
  writeAtomic(path, renderReport(entries, typeof last === "string" ? last : undefined));
  return path;
}
