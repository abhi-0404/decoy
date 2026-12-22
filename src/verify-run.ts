import { existsSync, readFileSync } from "node:fs";
import { anchorProblems, chainProblems, headOf, rawLines, toEntry } from "./chain.js";
import { isRecord } from "./json.js";
import { createLedger, type LedgerEntry } from "./ledger.js";
import { activeFile } from "./run-setup.js";
import { readJson } from "./store.js";
import { verifyLedger, type Verification } from "./verify.js";

function describe(runId: string, { counts, problems }: Verification, head: string): string {
  const found = problems.map((problem) => `- ${problem}`);
  return [
    `Ledger of run ${runId}`,
    `Entries: ${counts.entries}`,
    `Cases committed: ${counts.committed}`,
    `Reviews of cases: ${counts.reviews}`,
    `Cases revealed: ${counts.revealed}`,
    `Revealed cases that match their hash: ${counts.verified}`,
    `Outside actions: ${counts.outsideActions}`,
    `Ledger head: ${head}`,
    ...(found.length === 0 ? ["No problems found."] : [`Problems found: ${found.length}`, ...found]),
  ].join("\n");
}

/** A run is over once no mode names it as unfinished, or once its summary was written. */
function isFinished(root: string, runId: string, entries: readonly LedgerEntry[]): boolean {
  const unfinished = (["night", "once"] as const).some((mode) => {
    const active = readJson(activeFile(root, mode));
    return isRecord(active) && active["runId"] === runId;
  });
  return !unfinished || entries.some((entry) => entry.step === "report.summarised");
}

function stopProblems(finished: boolean, entries: readonly LedgerEntry[]): string[] {
  const stopped = entries.some((entry) => entry.step === "run.stopped");
  return finished && !stopped ? ["the run is finished but has no run.stopped"] : [];
}

/** Fails closed: a missing or empty ledger is not a verified run. */
export function verifyRun(root: string, runId: string, anchors?: string): { text: string; ok: boolean } {
  const { path } = createLedger({ root, runId });
  if (!existsSync(path)) return { text: `there is no ledger for run ${runId}`, ok: false };
  const lines = rawLines(readFileSync(path, "utf8"));
  const entries = lines.map(toEntry).filter((entry) => entry !== null);
  if (entries.length === 0) return { text: `the ledger of run ${runId} has no readable entry`, ok: false };
  const finished = isFinished(root, runId, entries);
  const checked = verifyLedger(entries, finished);
  const problems = [
    ...chainProblems(lines),
    ...checked.problems,
    ...stopProblems(finished, entries),
    ...(anchors === undefined ? [] : anchorProblems(lines, anchors)),
  ];
  return { text: describe(runId, { ...checked, problems }, headOf(lines)), ok: problems.length === 0 };
}
