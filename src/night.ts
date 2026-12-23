import { rmSync } from "node:fs";
import { join } from "node:path";
import { modelCost } from "./agent-log.js";
import { probeModel } from "./agents/ask.js";
import type { Config } from "./config.js";
import { InterruptedError, LimitError, type Adapters, type Environment } from "./env.js";
import { NeedsHumanError } from "./errors.js";
import { sweepLeftovers } from "./leftovers.js";
import { acquireLock } from "./lock.js";
import { HANDLED, issueKeys, loadQueue, refillQueue, savedQueue } from "./night-queue.js";
import { activeFile, openRun, type Run } from "./run-setup.js";
import type { SonarIssue } from "./sonar.js";
import { summarise, writeNightReport } from "./summary.js";
import type { Clock } from "./system.js";
import { HEARTBEAT_MS, patiently } from "./waiting.js";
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
  const { env } = run;
  if (issueKeys(run, "issue.started").has(issue.key)) return true;
  const existing = await patiently(env, () => env.adapters.github.findPullRequest(branchName(issue.key)));
  if (existing !== null) {
    env.ledger.append("issue.skipped", null, { issueKey: issue.key, reason: "a pull request exists" });
    return false;
  }
  await pace(run);
  if (env.limitReached() !== null) return false;
  env.ledger.append("issue.started", null, { issueKey: issue.key });
  return true;
}

/** Whether a failure ends the run and is not held against the issue. */
function stopsRun(run: Run, error: unknown): boolean {
  const stops = [InterruptedError, LimitError, NeedsHumanError];
  return run.options.signal?.aborted === true || stops.some((kind) => error instanceof kind);
}

/** After a failure or a limit, what was reviewed is still revealed. */
async function revealLeft(run: Run, issue: SonarIssue): Promise<void> {
  const { env } = run;
  await revealAbandoned(env, issue).catch((error_: unknown) => {
    env.ledger.append("issue.note", null, { issueKey: issue.key, note: `reveal failed: ${String(error_)}` });
  });
}

/** Logs and skips a failing issue. An outage is waited out, so it fails no issue. */
async function processIssue(run: Run, issue: SonarIssue): Promise<void> {
  const { env } = run;
  const data = { issueKey: issue.key };
  try {
    if (!(await startIssue(run, issue))) return;
    await patiently(env, () => runIssue(env, issue));
    env.ledger.append("issue.done", null, data);
  } catch (error) {
    if (stopsRun(run, error)) throw error;
    env.ledger.append("issue.failed", null, { ...data, error: String(error) });
    await revealLeft(run, issue);
  }
}

function onceDone(run: Run): boolean {
  return run.options.mode === "once" && issueKeys(run, "issue.done", "issue.failed").size > 0;
}

/** Works through the queue. Returns why the run is over, or null when the queue is used up. */
async function drain(run: Run, queue: readonly SonarIssue[]): Promise<string | null> {
  const { options, env } = run;
  const wanted = queue.filter((issue) => options.issueKey === undefined || issue.key === options.issueKey);
  for (const issue of wanted) {
    if (onceDone(run)) break;
    if (issueKeys(run, ...HANDLED).has(issue.key)) continue;
    const limit = env.limitReached();
    if (limit !== null) return limit;
    if (options.signal?.aborted === true) throw new InterruptedError();
    await processIssue(run, issue);
    options.log?.(`issue ${issue.key} handled`);
  }
  return onceDone(run) ? "one issue finished" : null;
}

/** A refused model key stops the run before anything is spent. */
async function checkModel({ env, options }: Run): Promise<void> {
  const usage = await probeModel(env.adapters.model);
  env.ledger.append("model.checked", null, {
    model: options.skepticModel,
    ...usage,
    ...modelCost(env.config, usage),
  });
}

async function work(run: Run): Promise<string> {
  await checkModel(run);
  let queue = await loadQueue(run);
  for (;;) {
    const reason = await drain(run, queue);
    if (reason !== null) return reason;
    const refilled = await refillQueue(run, queue);
    if (refilled === null) return run.env.limitReached() ?? "queue empty";
    queue = refilled;
  }
}

/** A run that ends part way through an issue reveals its cases and says it was abandoned. */
async function abandonUnfinished(run: Run, reason: string): Promise<void> {
  const started = issueKeys(run, "issue.started");
  const handled = issueKeys(run, ...HANDLED);
  const open = (savedQueue(run) ?? []).filter((issue) => started.has(issue.key) && !handled.has(issue.key));
  for (const issue of open) {
    run.env.ledger.append("issue.abandoned", null, { issueKey: issue.key, reason });
    await revealLeft(run, issue);
  }
}

function startHeartbeat(run: Run): () => void {
  const beat = (): void => run.env.ledger.append("run.heartbeat", null, {});
  beat();
  const timer = setInterval(beat, run.options.heartbeatMs ?? HEARTBEAT_MS);
  return () => clearInterval(timer);
}

interface Ending {
  readonly reason: string;
  readonly ended: boolean;
}

/** An interrupted run, or one that needs a human, stays active so the same command continues it. */
function stopped(run: Run, error: unknown): Ending {
  if (error instanceof InterruptedError || run.options.signal?.aborted === true) {
    return { reason: "interrupted", ended: false };
  }
  if (error instanceof NeedsHumanError) {
    run.env.ledger.append("run.needs_human", null, { error: error.message });
    return { reason: `needs a human: ${error.message}`, ended: false };
  }
  run.env.ledger.append("run.error", null, { error: String(error) });
  return { reason: `error: ${String(error)}`, ended: false };
}

async function finish(run: Run): Promise<Ending> {
  try {
    const reason = await work(run).catch((error: unknown) => {
      if (error instanceof LimitError) return error.message;
      throw error;
    });
    await abandonUnfinished(run, reason);
    return { reason, ended: true };
  } catch (error) {
    return stopped(run, error);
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
    const reportPath = writeNightReport(run.env.ledger, run.env.runDir);
    if (ended) rmSync(activeFile(options.root, options.mode), { force: true });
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
