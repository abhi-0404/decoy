import { join } from "node:path";
import { handoff, modelCost } from "./agent-log.js";
import { askReporter, type CaseFact, type RunFacts } from "./agents/reporter.js";
import type { Environment } from "./env.js";
import { isRecord, type JsonRecord } from "./json.js";
import type { Ledger, LedgerEntry } from "./ledger.js";
import { renderReport } from "./report.js";
import { spentUsd } from "./run-info.js";
import { writeAtomic } from "./store.js";
import { MAX_MISS_BOUND, missRateUpperBound, tally, type RevealedReview } from "./trust.js";

function dataOf(entries: readonly LedgerEntry[], step: string): { caseId: string | null; data: JsonRecord }[] {
  return entries.flatMap(({ step: name, caseId, data }) => (name === step && isRecord(data) ? [{ caseId, data }] : []));
}

/** A replayed step is logged again, so things are counted by their key. */
function distinct(entries: readonly LedgerEntry[], step: string, field: string): number {
  return new Set(dataOf(entries, step).map(({ data }) => data[field])).size;
}

function caseFacts(entries: readonly LedgerEntry[]): CaseFact[] {
  const reviews = new Map(dataOf(entries, "case.reviewed").map(({ caseId, data }) => [caseId, data]));
  const facts = new Map<string, CaseFact>();
  for (const { caseId, data } of dataOf(entries, "case.revealed")) {
    const review = reviews.get(caseId);
    if (caseId === null || review === undefined) continue;
    facts.set(caseId, {
      caseId,
      kind: String(data["kind"]),
      rule: String(data["rule"]),
      file: String(data["file"]),
      verdict: String(review["verdict"]),
      answered: review["answered"] === true,
      testsPassed: review["testsPassed"] === true,
      hashMatches: data["hashMatches"] === true,
    });
  }
  return [...facts.values()];
}

export function runFacts(entries: readonly LedgerEntry[], stopReason: string, unknownRunUsd: number): RunFacts {
  const cases = caseFacts(entries);
  // The kinds and verdicts were written by this program.
  const counts = tally(cases as readonly RevealedReview[]);
  const bound = missRateUpperBound(counts.decoysMissed, counts.decoysCaught + counts.decoysMissed);
  const accepted = entries.filter((entry) => isRecord(entry.data) && entry.data["accepted"] === true);
  return {
    stopReason,
    numbers: {
      issuesHandled: distinct(entries, "issue.done", "issueKey"),
      issuesFailed: distinct(entries, "issue.failed", "issueKey"),
      fixesAccepted: distinct(accepted, "case.fixed", "issueKey"),
      pullRequests: distinct(entries, "case.pr", "number"),
      parked: distinct(entries, "issue.parked", "issueKey"),
      ...counts,
      unansweredReviews: cases.filter((item) => !item.answered).length,
      missBoundPercent: Number((bound * 100).toFixed(1)),
      confidencePercent: 95,
      unlockAtBoundPercent: MAX_MISS_BOUND * 100,
      spentUsd: Number(spentUsd(entries, unknownRunUsd).toFixed(2)),
    },
    cases,
  };
}

/** The Reporter gets the facts and nothing else. Its cost and words are logged for the report. */
export async function summarise(env: Environment, runId: string, stopReason: string): Promise<void> {
  const { ledger, config, adapters } = env;
  const facts = runFacts(ledger.entries(), stopReason, config.tirion.unknownRunUsd);
  handoff(ledger, "workflow", "Reporter", { runId }, "numbers and case list of the run");
  const reply = await askReporter(facts, adapters.model);
  ledger.append("report.summarised", null, { ...reply, ...modelCost(config, reply) });
  const outcome = reply.answered ? "summary written" : "summary not usable, template sentence used";
  handoff(ledger, "Reporter", "human", { runId }, outcome);
}

/** PLACEHOLDER until renderReport takes the summary itself: it is then put under the title here. */
function renderWithSummary(entries: readonly LedgerEntry[], summary: string | undefined): string {
  const render: (entries: readonly LedgerEntry[], summary?: string) => string = renderReport;
  const report = render(entries, summary);
  if (summary === undefined || renderReport.length > 1) return report;
  return report.replace("\n\n", () => `\n\n${summary}\n\n`);
}

export function writeReport(ledger: Ledger, runDir: string): string {
  const entries = ledger.entries();
  const last = dataOf(entries, "report.summarised").at(-1)?.data["summary"];
  const path = join(runDir, "morning-report.md");
  writeAtomic(path, renderWithSummary(entries, typeof last === "string" ? last : undefined));
  return path;
}
