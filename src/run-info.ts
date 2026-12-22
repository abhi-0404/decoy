import type { Config } from "./config.js";
import { FAULT_TYPES } from "./edits.js";
import { isRecord, type JsonValue } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { MAX_MISS_BOUND } from "./trust.js";

export interface RunInfoSource {
  readonly config: Config;
  readonly versions: Readonly<Record<string, string>>;
  readonly skepticModel: string;
}

/** Written before the first case, so the rules cannot be chosen after the results. */
export function runInfo(source: RunInfoSource, seed: string): JsonValue {
  const { config, versions, skepticModel } = source;
  return {
    seed,
    faultTypes: [...FAULT_TYPES],
    selectionRule: `open maintainability issues in ${config.allowedRules.join(", ")}, by rule order, file, line and key`,
    lockThreshold: `95% one-sided exact upper bound on the miss rate of ${MAX_MISS_BOUND * 100}% or less`,
    models: { fixer: config.tirion.model, skeptic: skepticModel },
    versions: { ...versions },
  };
}

/** A Tirion run with no reported cost, including one killed half way, is charged `unknownRunUsd`. */
export function spentUsd(entries: readonly LedgerEntry[], unknownRunUsd: number): number {
  let spent = 0;
  let started = 0;
  let priced = 0;
  for (const { step, data } of entries) {
    if (step === "tirion.started") started += 1;
    const cost = isRecord(data) ? data["costUsd"] : undefined;
    if (typeof cost !== "number") continue;
    if (step === "tirion.run") priced += 1;
    if (step === "tirion.run" || step === "case.reviewed") spent += cost;
  }
  return spent + (started - priced) * unknownRunUsd;
}
