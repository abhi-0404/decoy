import { existsSync, readFileSync } from "node:fs";
import { anchorCount, anchorProblems, chainProblems, headOf, rawLines, toEntry } from "./chain.js";
import { isRecord } from "./json.js";
import { createLedger, type LedgerEntry } from "./ledger.js";
import { activeFile } from "./run-setup.js";
import { readJson } from "./store.js";
import { verifyLedger, type Verification } from "./verify.js";

interface RunState {
  readonly head: string;
  readonly finished: boolean;
  /** Whether the ledger has a "run.stopped". */
  readonly stopped: boolean;
  /** Undefined when no anchors file was given. */
  readonly anchored: number | undefined;
}

/** Without a "run.stopped", a run that no mode names may still have been cut short. */
function runState({ finished, stopped }: RunState): string {
  if (!stopped) return "unfinished or cut short";
  return finished ? "finished" : "unfinished";
}

function describe(runId: string, { counts, problems }: Verification, state: RunState): string {
  const { head, anchored } = state;
  const anchorsChecked = anchored === undefined ? "not checked" : `checked ${anchored}`;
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
    `Run state: ${runState(state)}`,
    `Anchors: ${anchorsChecked}`,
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

function stopProblems(finished: boolean, stopped: boolean): string[] {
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
  const stopped = entries.some((entry) => entry.step === "run.stopped");
  const checked = verifyLedger(entries, finished);
  const problems = [
    ...chainProblems(lines),
    ...checked.problems,
    ...stopProblems(finished, stopped),
    ...(anchors === undefined ? [] : anchorProblems(lines, anchors)),
  ];
  const anchored = anchors === undefined ? undefined : anchorCount(anchors);
  const state = { head: headOf(lines), finished, stopped, anchored };
  return { text: describe(runId, { ...checked, problems }, state), ok: problems.length === 0 };
}
