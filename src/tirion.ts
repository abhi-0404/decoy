import { readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { isRecord, parseJson, textOf } from "./json.js";
import { byCodeUnit } from "./order.js";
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

export interface TirionResult {
  readonly accepted: boolean;
  readonly reason: string;
  readonly changedFiles: readonly string[];
  readonly costUsd: number | null;
  readonly durationMs: number;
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

interface RunReport {
  readonly failure: string | null;
  readonly costUsd: number | null;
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
  };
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
    return {
      accepted: reason === null,
      reason: reason ?? "accepted",
      changedFiles,
      costUsd: report.costUsd,
      durationMs: clock().getTime() - started,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
