import { readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { isRecord, parseJson, textOf } from "./json.js";
import { byCodeUnit } from "./order.js";
import { providerFailure, type ProviderFailure } from "./provider-failure.js";
import { GIT_TIMEOUT_MS, runProcess, scrubbedEnv, systemClock, type Clock, type ProcessRunner } from "./system.js";
import { makeScratch } from "./scratch.js";
import { MODULES } from "./worktree.js";

export interface TirionTask {
  readonly worktree: string;
  readonly issueFile: string;
  readonly prompt: string;
}

export interface TirionOptions {
  readonly timeoutSeconds: number;
  readonly maxModelRequests: number;
  readonly command?: string;
  readonly extraArgs?: readonly string[];
  readonly run?: ProcessRunner;
  readonly clock?: Clock;
  readonly tmpRoot?: string;
  readonly signal?: AbortSignal;
}

/** What the result file says about the run. Each field is absent when the file does not give it. */
export interface TirionDetails {
  readonly message?: string;
  readonly sessionId?: string;
  readonly model?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

export interface TirionResult extends TirionDetails {
  readonly accepted: boolean;
  readonly reason: string;
  readonly changedFiles: readonly string[];
  readonly costUsd: number | null;
  readonly durationMs: number;
  /** Set only when a failed run changed nothing and its provider is the reason. */
  readonly provider?: ProviderFailure;
}

const PROTECTED_PATHS: readonly RegExp[] = [
  /(^|\/)(tests?|__tests__|__mocks__|__snapshots__|fixtures)\//i,
  /[._-](test|spec)\.[cm]?[jt]sx?$/i,
  /(^|\/)\./,
  /\.config\.[cm]?[jt]s$/i,
  /\.(json|ya?ml|toml|properties|lock|ini)$/i,
];
const PROTECTED_NAMES = new Set(["Makefile", "Dockerfile"]);

export function isTestOrConfig(path: string): boolean {
  return PROTECTED_NAMES.has(basename(path)) || PROTECTED_PATHS.some((pattern) => pattern.test(path));
}

/** Returns why the change is not allowed, or null when it is. */
export function rejectionReason(changedFiles: readonly string[], issueFile: string): string | null {
  if (changedFiles.length === 0) return "Tirion changed nothing";
  const protectedFile = changedFiles.find(isTestOrConfig);
  if (protectedFile !== undefined) return `touched a test or config file: ${protectedFile}`;
  const other = changedFiles.find((file) => file !== issueFile);
  return other === undefined ? null : `touched a file other than the issue file: ${other}`;
}

async function git(run: ProcessRunner, cwd: string, args: readonly string[]): Promise<string> {
  const result = await run({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS });
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** Installed packages are never part of a change. */
function isInstalled(file: string): boolean {
  return file.split("/").includes(MODULES);
}

/** Lists changes since the base commit, including commits, staged edits and new files. */
async function changedSince(run: ProcessRunner, cwd: string, base: string): Promise<string[]> {
  const tracked = await git(run, cwd, ["diff", "--name-only", "-z", "--no-renames", base]);
  const untracked = await git(run, cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
  const listed = `${tracked}${untracked}`.split("\0").filter((file) => file !== "" && !isInstalled(file));
  return [...new Set(listed)].sort(byCodeUnit);
}

function micros(value: unknown): number | null {
  return isRecord(value) && typeof value["estimated_usd_micros"] === "number" ? value["estimated_usd_micros"] : null;
}

/** A scope holds its own total. Without one, its requests are added up. Never both. */
function scopeMicros(scope: unknown): number | null {
  const total = micros(scope);
  if (total !== null) return total;
  if (!isRecord(scope) || !Array.isArray(scope["provider_requests"])) return null;
  const requests = scope["provider_requests"].map(micros);
  if (requests.length === 0 || requests.includes(null)) return null;
  return requests.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

/** The session covers every turn, so the turn is read only when there is no session. */
export function costFromUsage(usage: unknown): number | null {
  if (!isRecord(usage)) return null;
  const value = scopeMicros(usage["session"]) ?? scopeMicros(usage["turn"]);
  return value === null ? null : value / 1_000_000;
}

function textField<K extends string>(name: K, value: unknown): Partial<Record<K, string>> {
  return typeof value === "string" && value !== "" ? ({ [name]: value } as Record<K, string>) : {};
}

function countField<K extends string>(name: K, value: unknown): Partial<Record<K, number>> {
  return typeof value === "number" ? ({ [name]: value } as Record<K, number>) : {};
}

/** Token counts are read like the cost: from the session, else from the turn. */
function tokenCounts(usage: unknown): TirionDetails {
  if (!isRecord(usage)) return {};
  const scope = isRecord(usage["session"]) ? usage["session"] : usage["turn"];
  if (!isRecord(scope)) return {};
  return {
    ...countField("inputTokens", scope["input_tokens"]),
    ...countField("outputTokens", scope["output_tokens"]),
  };
}

export function detailsFrom(report: unknown): TirionDetails {
  if (!isRecord(report)) return {};
  return {
    ...textField("message", report["final_text"]),
    ...textField("sessionId", report["session_id"]),
    ...textField("model", report["effective_model"] ?? report["configured_model"]),
    ...tokenCounts(report["usage"]),
  };
}

interface RunReport {
  readonly failure: string | null;
  readonly costUsd: number | null;
  readonly details: TirionDetails;
  readonly provider: ProviderFailure | null;
}

async function invoke(task: TirionTask, options: TirionOptions, resultFile: string): Promise<RunReport> {
  const run = options.run ?? runProcess;
  const args = [
    "--prompt", "-",
    "--cd", task.worktree,
    "--timeout", String(options.timeoutSeconds),
    "--max-model-requests", String(options.maxModelRequests),
    "--format", "result-json",
    "--result-file", resultFile,
    ...(options.extraArgs ?? []),
  ];
  const exit = await run({
    command: options.command ?? "tirion",
    args,
    cwd: task.worktree,
    input: task.prompt,
    env: scrubbedEnv(),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    // Tirion stops itself first. This is the backstop for a hung process.
    timeoutMs: (options.timeoutSeconds + 60) * 1000,
  });
  const report = parseJson(await readFile(resultFile, "utf8").catch(() => ""));
  const classification = isRecord(report) ? report["exit_classification"] : undefined;
  const succeeded = exit.code === 0 && classification === "success";
  return {
    failure: succeeded ? null : `Tirion did not succeed (exit ${exit.code}, ${textOf(classification, "no result")})`,
    costUsd: costFromUsage(isRecord(report) ? report["usage"] : undefined),
    details: detailsFrom(report),
    provider: succeeded ? null : providerFailure(report, exit.code, exit.stderr),
  };
}

/** A run that used no tokens cost nothing, so no guessed amount is charged for it. */
function knownCost({ costUsd, details }: RunReport): number | null {
  const unused = details.inputTokens === 0 && details.outputTokens === 0;
  return costUsd ?? (unused ? 0 : null);
}

export interface FixerSettings {
  readonly model: string;
  readonly timeoutSeconds: number;
  readonly maxModelRequests: number;
}

/** The arguments that pin the model and let Tirion work unattended. */
export function buildArgs(model: string): string[] {
  return ["--build-provider-profile", "anthropic", "--build-base-model", model, "--access", "auto"];
}

export function tirionFixer(
  settings: FixerSettings,
  signal?: AbortSignal,
  run?: ProcessRunner,
): (task: TirionTask) => Promise<TirionResult> {
  const { model, timeoutSeconds, maxModelRequests } = settings;
  const options: TirionOptions = {
    timeoutSeconds,
    maxModelRequests,
    extraArgs: buildArgs(model),
    ...(signal === undefined ? {} : { signal }),
    ...(run === undefined ? {} : { run }),
  };
  return (task) => runTirion(task, options);
}

export async function runTirion(task: TirionTask, options: TirionOptions): Promise<TirionResult> {
  const run = options.run ?? runProcess;
  const clock = options.clock ?? systemClock;
  const started = clock().getTime();
  const base = (await git(run, task.worktree, ["rev-parse", "HEAD"])).trim();
  const scratch = await makeScratch("tirion", options.tmpRoot);
  try {
    const report = await invoke(task, options, join(scratch, "result.json"));
    const changedFiles = await changedSince(run, task.worktree, base);
    const reason = report.failure ?? rejectionReason(changedFiles, task.issueFile);
    const provider = changedFiles.length === 0 ? report.provider : null;
    return {
      ...report.details,
      ...(provider === null ? {} : { provider }),
      accepted: reason === null,
      reason: reason ?? "accepted",
      changedFiles,
      costUsd: knownCost(report),
      durationMs: clock().getTime() - started,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
