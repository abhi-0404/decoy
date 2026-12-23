import { join } from "node:path";
import { handoff, modelCost } from "./agent-log.js";
import { oneLine } from "./agents/ask.js";
import { askReporter, inOrder, type Sentence } from "./agents/reporter.js";
import type { Environment } from "./env.js";
import { textOf, type JsonRecord } from "./json.js";
import type { Ledger, LedgerEntry } from "./ledger.js";
import { renderReport } from "./report.js";
import {
  collectCases,
  entriesOf,
  field,
  judged,
  outcomes,
  trustCounts,
  type CaseRecord,
  type OpenItem,
} from "./report-cases.js";
import { readRecheck, type Recheck } from "./recheck.js";
import { readQueue } from "./run-queue.js";
import { writeAtomic } from "./store.js";
import { isUnlocked, MAX_MISS_BOUND, missingToUnlock, missRateUpperBound, type Tally } from "./trust.js";

function dataOf(entries: readonly LedgerEntry[], step: string): JsonRecord[] {
  return entriesOf(entries, step).map(({ data }) => data);
}

const NAMED = 3;

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function listed(items: readonly string[]): string {
  const more = items.length - NAMED;
  const rest = more > 0 ? `; and ${more} more in the report` : "";
  return `${items.slice(0, NAMED).join("; ")}${rest}`;
}

function readySentence(ready: readonly CaseRecord[]): string {
  if (ready.length === 0) return "No pull request is ready to merge.";
  const names = ready.map((record) => {
    const number = textOf(field(record, "case.pr", "number"));
    return `pull request #${number} in ${textOf(field(record, "case.revealed", "file"))}`;
  });
  return `Ready to merge: ${counted(ready.length, "pull request")}: ${listed(names)}.`;
}

function needsSentences(human: readonly OpenItem[], failed: number): Sentence[] {
  const waiting = human.map((item) => `${item.issueKey} (${oneLine(item.why, 80)})`);
  const needs =
    waiting.length === 0 ? [] : [{ id: "needs", text: `Needs you: ${counted(waiting.length, "issue")}: ${listed(waiting)}.` }];
  if (failed > 0) needs.push({ id: "failed", text: `${counted(failed, "issue")} stopped with an error and got no fix.` });
  return needs.length === 0 ? [{ id: "needs", text: "Nothing needs you." }] : needs;
}

function decoyText({ decoysCaught, decoysMissed }: Tally): string {
  const total = decoysCaught + decoysMissed;
  if (total === 0) return "No deliberately broken fix (decoy) was judged, so nothing shows the reviewer can be trusted.";
  if (decoysMissed === 0) return `The reviewer refused every deliberately broken fix (decoy) it judged: ${total} of ${total}.`;
  return `Deliberately broken fixes (decoys) judged: ${total}. The reviewer refused ${decoysCaught} and approved ${decoysMissed}.`;
}

function missedSentences(cases: readonly CaseRecord[]): Sentence[] {
  return judged(cases, "decoy", "approve").map((record, index) => {
    const about = (name: string): string => oneLine(textOf(field(record, "case.revealed", name)), 200);
    const text = `The reviewer approved a broken fix for ${about("issueKey")} in ${about("file")} (fault: ${about("faultType")}).`;
    return { id: `missed-${index + 1}`, text };
  });
}

function boundSentences({ decoysCaught, decoysMissed }: Tally): Sentence[] {
  const total = decoysCaught + decoysMissed;
  if (total === 0) return [];
  const bound = (missRateUpperBound(decoysMissed, total) * 100).toFixed(1);
  return [{ id: "bound", text: `With 95 percent confidence, it lets through at most ${bound} percent of broken fixes.` }];
}

function controlSentences({ controlsApproved, controlsRefused }: Tally): Sentence[] {
  const controls = controlsApproved + controlsRefused;
  if (controls === 0) return [];
  const text = `Harmless edits (controls) judged: ${controls}, approved: ${controlsApproved}. A refusal there is a false alarm.`;
  return [{ id: "controls", text }];
}

function lockText(counts: Tally): string {
  const limit = `${MAX_MISS_BOUND * 100} percent`;
  if (isUnlocked(counts)) return `The lock is open: the reviewer is shown to let through at most ${limit} of broken fixes.`;
  const needed = missingToUnlock(counts).join(" ");
  return `The lock is closed, so read every change before you merge it. It opens when the reviewer is shown to let through at most ${limit} of broken fixes. Still needed: ${needed}`;
}

/** Every sentence of the summary, in the default order. All of them come from the ledger. */
export function runSentences(entries: readonly LedgerEntry[], stopReason: string): Sentence[] {
  const cases = collectCases(entries);
  const counts = trustCounts(entries, cases);
  const { ready, human } = outcomes(cases, entries);
  const failed = new Set(dataOf(entries, "issue.failed").map((data) => data["issueKey"])).size;
  return [
    { id: "stop", text: `Run stopped: ${stopReason}.` },
    { id: "ready", text: readySentence(ready) },
    ...needsSentences(human, failed),
    { id: "decoys", text: decoyText(counts) },
    ...missedSentences(cases),
    ...boundSentences(counts),
    ...controlSentences(counts),
    { id: "lock", text: lockText(counts) },
  ];
}

/** The Reporter only orders the sentences. Its cost and order are logged for the report. */
export async function summarise(env: Environment, runId: string, stopReason: string): Promise<void> {
  const { ledger, config, adapters } = env;
  const sentences = runSentences(ledger.entries(), stopReason);
  handoff(ledger, "workflow", "Reporter", { runId }, "sentences of the summary");
  const reply = await askReporter(sentences, adapters.model);
  ledger.append("report.summarised", null, { ...reply, ...modelCost(config, reply) });
  const outcome = reply.answered ? "sentences ordered" : "order not usable, default order used";
  handoff(ledger, "Reporter", "human", { runId }, outcome);
}

/** The text is written again from the ledger, in the order the Reporter chose. */
function summaryText(entries: readonly LedgerEntry[]): string | undefined {
  const order = dataOf(entries, "report.summarised").at(-1)?.["order"];
  if (!Array.isArray(order)) return undefined;
  const reason = textOf(dataOf(entries, "run.stopped").at(-1)?.["reason"]);
  return inOrder(runSentences(entries, reason), order)
    .map(({ text }) => text)
    .join(" ");
}

export function writeReport(
  ledger: Ledger,
  runDir: string,
  recheck: Recheck | null = readRecheck(runDir, ledger.entries()),
): string {
  const entries = ledger.entries();
  const path = join(runDir, "morning-report.md");
  writeAtomic(path, renderReport(entries, summaryText(entries), readQueue(ledger, runDir), recheck));
  return path;
}

function recheckOrNote(ledger: Ledger, runDir: string): Recheck | null {
  try {
    return readRecheck(runDir, ledger.entries());
  } catch (error) {
    ledger.append("run.note", null, { note: `the report leaves out recheck.json: ${String(error)}` });
    return null;
  }
}

/** The night must be able to close, so a recheck.json it cannot use is noted and left out. */
export function writeNightReport(ledger: Ledger, runDir: string): string {
  return writeReport(ledger, runDir, recheckOrNote(ledger, runDir));
}
