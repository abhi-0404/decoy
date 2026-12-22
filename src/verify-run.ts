import { existsSync } from "node:fs";
import { createLedger } from "./ledger.js";
import { verifyLedger, type Verification } from "./verify.js";

function describe(runId: string, { counts, problems }: Verification): string {
  const found = problems.map((problem) => `- ${problem}`);
  return [
    `Ledger of run ${runId}`,
    `Entries: ${counts.entries}`,
    `Cases committed: ${counts.committed}`,
    `Reviews of cases: ${counts.reviews}`,
    `Cases revealed: ${counts.revealed}`,
    `Revealed cases that match their hash: ${counts.verified}`,
    `Outside actions: ${counts.outsideActions}`,
    ...(found.length === 0 ? ["No problems found."] : [`Problems found: ${found.length}`, ...found]),
  ].join("\n");
}

/** Fails closed: a missing or empty ledger is not a verified run. */
export function verifyRun(root: string, runId: string): { text: string; ok: boolean } {
  const ledger = createLedger({ root, runId });
  if (!existsSync(ledger.path)) return { text: `there is no ledger for run ${runId}`, ok: false };
  const entries = ledger.entries();
  if (entries.length === 0) return { text: `the ledger of run ${runId} has no readable entry`, ok: false };
  const result = verifyLedger(entries);
  return { text: describe(runId, result), ok: result.problems.length === 0 };
}
