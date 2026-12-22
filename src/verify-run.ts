import { existsSync } from "node:fs";
import { isRecord } from "./json.js";
import { createLedger } from "./ledger.js";
import { verifyLedger } from "./verify.js";

/** Fails closed: a result that does not clearly say there is no problem counts as one. */
function passed(result: unknown): boolean {
  if (Array.isArray(result)) return result.length === 0;
  if (!isRecord(result)) return false;
  const { ok, problems } = result;
  if (Array.isArray(problems)) return problems.length === 0 && ok !== false;
  return ok === true;
}

export function verifyRun(root: string, runId: string): { text: string; ok: boolean } {
  const ledger = createLedger({ root, runId });
  if (!existsSync(ledger.path)) return { text: `there is no ledger for run ${runId}`, ok: false };
  const result: unknown = verifyLedger(ledger.entries());
  return { text: JSON.stringify(result, null, 2), ok: passed(result) };
}
