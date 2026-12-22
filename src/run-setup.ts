import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { loggedModel } from "./agents/ask.js";
import type { Environment } from "./env.js";
import { isRecord } from "./json.js";
import { createLedger, type Ledger } from "./ledger.js";
import type { NightOptions } from "./night.js";
import { runInfo, spentUsd } from "./run-info.js";
import { readJson, writeJson } from "./store.js";
import type { Clock } from "./system.js";

export interface Run {
  readonly options: NightOptions;
  readonly env: Environment;
  readonly runId: string;
  readonly startedAt: number;
}

function newRunId(clock: Clock, mode: string): string {
  return `${mode}-${clock().toISOString().replace(/\D/g, "").slice(0, 14)}-${randomBytes(2).toString("hex")}`;
}

/** Names the unfinished run of one mode. */
export function activeFile(root: string, mode: NightOptions["mode"]): string {
  return join(root, "runs", `active-${mode}.json`);
}

function activeRunId(options: NightOptions): string {
  const file = activeFile(options.root, options.mode);
  const active = readJson(file);
  if (isRecord(active) && typeof active["runId"] === "string") return active["runId"];
  const runId = newRunId(options.clock, options.mode);
  writeJson(file, { runId });
  return runId;
}

/** The seed stays in an ignored file until the run stops, since it decides the order of the blind cases. */
function loadSeed(options: NightOptions, runDir: string): string {
  const file = join(runDir, "seed.json");
  const saved = readJson(file);
  if (isRecord(saved) && typeof saved["seed"] === "string") return saved["seed"];
  const seed = options.seed ?? randomBytes(16).toString("hex");
  writeJson(file, { seed });
  return seed;
}

/** Writes run.start on the first launch and returns its time. */
function startRecord(options: NightOptions, ledger: Ledger, seed: string): number {
  const find = () => ledger.entries().find((entry) => entry.step === "run.start");
  const digest = createHash("sha256").update(seed).digest("hex");
  if (find() === undefined) ledger.append("run.start", null, runInfo(options, digest));
  else ledger.append("run.resumed", null, {});
  const start = find();
  if (!isRecord(start?.data) || start.data["seedSha256"] !== digest) {
    throw new Error("the saved seed does not match run.start, so this run cannot continue");
  }
  return Date.parse(start.time);
}

export function openRun(options: NightOptions): Run {
  const runId = activeRunId(options);
  const ledger = createLedger({ root: options.root, runId, clock: options.clock });
  const runDir = join(options.root, "runs", runId);
  const seed = loadSeed(options, runDir);
  const startedAt = startRecord(options, ledger, seed);
  const { config, adapters, clock, sleep, signal, hook } = options;
  const timeLeftMs = (): number => Math.max(0, startedAt + config.limits.hours * 3_600_000 - clock().getTime());
  const limitReached = (): string | null => {
    if (timeLeftMs() === 0) return "time limit";
    return spentUsd(ledger.entries(), config.tirion.unknownRunUsd) >= config.limits.usd ? "spending limit" : null;
  };
  const env: Environment = {
    config,
    adapters: { ...adapters, model: loggedModel(adapters.model, ledger) },
    ledger,
    seed,
    clock,
    sleep,
    limitReached,
    timeLeftMs,
    runDir,
    ...(signal === undefined ? {} : { signal }),
    ...(hook === undefined ? {} : { hook }),
  };
  return { options, env, runId, startedAt };
}
