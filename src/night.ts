import { createHash, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.js";
import { InterruptedError, LimitError, type Adapters, type Environment } from "./env.js";
import { isRecord } from "./json.js";
import { createLedger, type Ledger } from "./ledger.js";
import { sweepLeftovers } from "./leftovers.js";
import { acquireLock } from "./lock.js";
import { selectIssues } from "./queue.js";
import { runInfo, spentUsd } from "./run-info.js";
import type { SonarIssue } from "./sonar.js";
import { readJson, writeJson } from "./store.js";
import { summarise, writeReport } from "./summary.js";
import type { Clock } from "./system.js";
import { revealAbandoned, runIssue } from "./workflow.js";
import { branchName } from "./worktree.js";

export interface NightOptions {
  /** Holds runs/. */
  readonly root: string;
  /** "once" stops after a single issue. Each mode continues its own unfinished run. */
  readonly mode: "night" | "once";
  readonly config: Config;
  readonly adapters: Adapters;
  readonly versions: Readonly<Record<string, string>>;
  readonly skepticModel: string;
  readonly clock: Clock;
  /** Rejects with InterruptedError once `signal` aborts. */
  readonly sleep: (ms: number) => Promise<void>;
  readonly signal?: AbortSignal;
  readonly issueKey?: string;
  readonly heartbeatMs?: number;
  readonly seed?: string;
  readonly hook?: NonNullable<Environment["hook"]>;
  readonly log?: (line: string) => void;
}

export interface NightResult {
  readonly runId: string;
  readonly reason: string;
  readonly reportPath: string;
}

const HEARTBEAT_MS = 5 * 60_000;
const BACKOFF_MS = [5_000, 30_000, 120_000];
const TRANSIENT =
  /fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network|socket|timed? ?out|aborted due to timeout|HTTP (429|5\d\d)|Could not resolve host|unable to access/i;

export function isTransient(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || TRANSIENT.test(error.message));
}

async function withRetry<T>(options: NightOptions, ledger: Ledger, work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      const delay = BACKOFF_MS[attempt];
      if (delay === undefined || !isTransient(error) || options.signal?.aborted === true) throw error;
      ledger.append("run.retry", null, { error: String(error), delayMs: delay });
      await options.sleep(delay);
    }
  }
}

interface Run {
  readonly options: NightOptions;
  readonly env: Environment;
  readonly runId: string;
  readonly startedAt: number;
}

function newRunId(clock: Clock, mode: string): string {
  return `${mode}-${clock().toISOString().replace(/\D/g, "").slice(0, 14)}-${randomBytes(2).toString("hex")}`;
}

function activeFile(options: NightOptions): string {
  return join(options.root, "runs", `active-${options.mode}.json`);
}

function activeRunId(options: NightOptions): string {
  const active = readJson(activeFile(options));
  if (isRecord(active) && typeof active["runId"] === "string") return active["runId"];
  const runId = newRunId(options.clock, options.mode);
  writeJson(activeFile(options), { runId });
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

function openRun(options: NightOptions): Run {
  const runId = activeRunId(options);
  const ledger = createLedger({ root: options.root, runId, clock: options.clock });
  const runDir = join(options.root, "runs", runId);
  const seed = loadSeed(options, runDir);
  const startedAt = startRecord(options, ledger, seed);
  const { config, adapters, clock, sleep, signal, hook } = options;
  const limitReached = (): string | null => {
    if (clock().getTime() - startedAt >= config.limits.hours * 3_600_000) return "time limit";
    return spentUsd(ledger.entries(), config.tirion.unknownRunUsd) >= config.limits.usd ? "spending limit" : null;
  };
  const env: Environment = {
    config,
    adapters,
    ledger,
    seed,
    clock,
    sleep,
    limitReached,
    runDir,
    ...(signal === undefined ? {} : { signal }),
    ...(hook === undefined ? {} : { hook }),
  };
  return { options, env, runId, startedAt };
}

function issueKeys(run: Run, ...steps: string[]): Set<string> {
  const keys = run.env.ledger
    .entries()
    .flatMap((entry) => (steps.includes(entry.step) && isRecord(entry.data) ? [String(entry.data["issueKey"])] : []));
  return new Set(keys);
}

/** The queue is saved once, so a restart works through the same list. */
async function loadQueue(run: Run): Promise<SonarIssue[]> {
  const file = join(run.env.runDir, "queue.json");
  const saved = readJson(file);
  if (Array.isArray(saved)) return saved as SonarIssue[];
  const { options, env } = run;
  const listed = await withRetry(options, env.ledger, () => env.adapters.sonar.listIssues());
  const queue = selectIssues(listed, env.config.allowedRules, env.config.excludePaths);
  writeJson(file, queue);
  return queue;
}

/** At most one new issue per paceMinutes. A resumed issue does not wait. */
async function pace(run: Run): Promise<void> {
  const { env, options, startedAt } = run;
  const last = env.ledger.entries().findLast((entry) => entry.step === "issue.started");
  if (last === undefined) return;
  const next = Date.parse(last.time) + env.config.paceMinutes * 60_000;
  const deadline = startedAt + env.config.limits.hours * 3_600_000;
  const wait = Math.min(next, deadline) - env.clock().getTime();
  if (wait > 0) await options.sleep(wait);
}

/** Returns false when the issue must not be started. */
async function startIssue(run: Run, issue: SonarIssue): Promise<boolean> {
  const { env, options } = run;
  if (issueKeys(run, "issue.started").has(issue.key)) return true;
  const existing = await withRetry(options, env.ledger, () => env.adapters.github.findPullRequest(branchName(issue.key)));
  if (existing !== null) {
    env.ledger.append("issue.skipped", null, { issueKey: issue.key, reason: "a pull request exists" });
    return false;
  }
  await pace(run);
  if (env.limitReached() !== null) return false;
  env.ledger.append("issue.started", null, { issueKey: issue.key });
  return true;
}

/** Logs and skips a failing issue. Only a limit or a stop request gets out. */
async function processIssue(run: Run, issue: SonarIssue): Promise<void> {
  const { env, options } = run;
  const data = { issueKey: issue.key };
  try {
    if (!(await startIssue(run, issue))) return;
    await withRetry(options, env.ledger, () => runIssue(env, issue));
    env.ledger.append("issue.done", null, data);
  } catch (error) {
    if (error instanceof InterruptedError || error instanceof LimitError || options.signal?.aborted === true) throw error;
    env.ledger.append("issue.failed", null, { ...data, error: String(error) });
    await revealAbandoned(env, issue).catch((again: unknown) => {
      env.ledger.append("issue.note", null, { ...data, note: `reveal failed: ${String(again)}` });
    });
  }
}

async function work(run: Run): Promise<string> {
  const { options, env } = run;
  const queue = await loadQueue(run);
  const wanted = queue.filter((issue) => options.issueKey === undefined || issue.key === options.issueKey);
  const onceDone = (): boolean => options.mode === "once" && issueKeys(run, "issue.done", "issue.failed").size > 0;
  for (const issue of wanted) {
    if (onceDone()) break;
    if (issueKeys(run, "issue.done", "issue.failed", "issue.skipped").has(issue.key)) continue;
    const limit = env.limitReached();
    if (limit !== null) return limit;
    if (options.signal?.aborted === true) throw new InterruptedError();
    await processIssue(run, issue);
    options.log?.(`issue ${issue.key} handled`);
  }
  if (onceDone()) return "one issue finished";
  return env.limitReached() ?? "queue empty";
}

function startHeartbeat(run: Run): () => void {
  const beat = (): void => run.env.ledger.append("run.heartbeat", null, {});
  beat();
  const timer = setInterval(beat, run.options.heartbeatMs ?? HEARTBEAT_MS);
  return () => clearInterval(timer);
}

/** An interrupted run stays active, so the same command continues it. */
async function finish(run: Run): Promise<{ reason: string; ended: boolean }> {
  try {
    return { reason: await work(run), ended: true };
  } catch (error) {
    if (error instanceof LimitError) return { reason: error.message, ended: true };
    if (error instanceof InterruptedError || run.options.signal?.aborted === true) {
      return { reason: "interrupted", ended: false };
    }
    run.env.ledger.append("run.error", null, { error: String(error) });
    return { reason: `error: ${String(error)}`, ended: false };
  }
}

/** A failure to clean up is noted and never stops the night. */
async function sweep(run: Run): Promise<void> {
  const { options, env } = run;
  await sweepLeftovers(options.root, env.config.repoDir).catch((error: unknown) => {
    env.ledger.append("run.note", null, { note: `cleanup failed: ${String(error)}` });
  });
}

async function runLocked(options: NightOptions): Promise<NightResult> {
  const run = openRun(options);
  await sweep(run);
  const stopHeartbeat = startHeartbeat(run);
  try {
    const { reason, ended } = await finish(run);
    if (ended) {
      run.env.ledger.append("run.stopped", null, { reason, seed: run.env.seed });
      await summarise(run.env, run.runId, reason);
    } else run.env.ledger.append("run.interrupted", null, { reason });
    const reportPath = writeReport(run.env.ledger, run.env.runDir);
    if (ended) rmSync(activeFile(options), { force: true });
    await sweep(run);
    return { runId: run.runId, reason, reportPath };
  } finally {
    stopHeartbeat();
  }
}

/** One night or once process at a time may work in the runs folder. */
export async function runNight(options: NightOptions): Promise<NightResult> {
  const release = acquireLock(join(options.root, "runs"));
  try {
    return await runLocked(options);
  } finally {
    release();
  }
}
