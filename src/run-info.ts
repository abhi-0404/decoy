import type { Config } from "./config.js";
import { FAULT_TYPES } from "./edits.js";
import { isRecord, type JsonValue } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { MAX_MISS_BOUND, MIN_CONTROL_APPROVAL, MIN_CONTROLS } from "./trust.js";

export interface RunInfoSource {
  readonly config: Config;
  readonly versions: Readonly<Record<string, string>>;
  readonly skepticModel: string;
}

const LOCK_RULE = [
  `unlocked only when the 95% one-sided exact upper bound on the miss rate is ${MAX_MISS_BOUND * 100}% or less`,
  `at least ${MIN_CONTROLS} controls were judged with at least ${MIN_CONTROL_APPROVAL * 100}% of them approved`,
  "and no revealed case has a hash mismatch",
].join(", ");

/** Written before the first case, so the rules cannot be chosen after the results. */
export function runInfo(source: RunInfoSource, seedSha256: string): JsonValue {
  const { config, versions, skepticModel } = source;
  const excluded = config.excludePaths.length === 0 ? "" : `, skipping ${config.excludePaths.join(", ")}`;
  return {
    seedSha256,
    faultTypes: [...FAULT_TYPES],
    selectionRule: `open maintainability issues in ${config.allowedRules.join(", ")}${excluded}, taking turns between rules and files`,
    lockThreshold: LOCK_RULE,
    paceMinutes: config.paceMinutes,
    limits: { hours: config.limits.hours, usd: config.limits.usd },
    minHours: config.minHours,
    unknownRunUsd: config.tirion.unknownRunUsd,
    excludePaths: [...config.excludePaths],
    models: { fixer: config.tirion.model, scout: skepticModel, skeptic: skepticModel, reporter: skepticModel },
    versions: { ...versions },
  };
}

const MODEL_STEPS = new Set([
  "model.checked",
  "tirion.run",
  "scout.decided",
  "case.reviewed",
  "case.reworkReviewed",
  "case.gateReviewed",
  "report.summarised",
]);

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
    if (MODEL_STEPS.has(step)) spent += cost;
  }
  return spent + (started - priced) * unknownRunUsd;
}
