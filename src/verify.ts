import { createHash } from "node:crypto";
import { commitment, type CommittedCase } from "./inspector.js";
import { isRecord, type JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";

/**
 * PLACEHOLDER: another session writes the real src/verify.ts. Replace this file with it.
 * It only rebuilds each case hash and the seed hash.
 */
export function verifyLedger(entries: readonly LedgerEntry[]): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const of = (step: string): { caseId: string | null; data: JsonRecord }[] =>
    entries.flatMap(({ step: name, caseId, data }) => (name === step && isRecord(data) ? [{ caseId, data }] : []));
  const committed = new Map(of("case.committed").map(({ caseId, data }) => [caseId, data["hash"]]));
  for (const { caseId, data } of of("case.revealed")) {
    const revealed = { id: caseId, ...data } as unknown as CommittedCase;
    if (commitment(revealed, String(data["nonce"])) !== committed.get(caseId)) {
      problems.push(`case ${caseId}: the revealed case does not match its committed hash`);
    }
  }
  const promised = of("run.start")[0]?.data["seedSha256"];
  for (const { data } of of("run.stopped")) {
    const digest = createHash("sha256").update(String(data["seed"])).digest("hex");
    if (digest !== promised) problems.push("the seed does not match the hash in run.start");
  }
  return { ok: problems.length === 0, problems };
}
