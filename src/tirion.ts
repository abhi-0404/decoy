import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { isRecord, parseJson } from "./json.js";
import { runProcess, systemClock, type Clock, type ProcessRunner } from "./system.js";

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
  const result = await run({ command: "git", args, cwd });
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** Lists changes since the base commit, including commits, staged edits and new files. */
async function changedSince(run: ProcessRunner, cwd: string, base: string): Promise<string[]> {
  const tracked = await git(run, cwd, ["diff", "--name-only", "-z", "--no-renames", base]);
  const untracked = await git(run, cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
  return [...new Set(`${tracked}${untracked}`.split("\0").filter((file) => file !== ""))].sort();
}

function costFrom(result: unknown): number | null {
  if (!isRecord(result)) return null;
  for (const [name, value] of Object.entries(result)) {
    if (name === "estimated_usd_micros" && typeof value === "number") return value / 1_000_000;
    const nested = costFrom(value);
    if (nested !== null) return nested;
  }
  return null;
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
    // Tirion stops itself first. This is the backstop for a hung process.
    timeoutMs: (options.timeoutSeconds + 60) * 1000,
  });
  const report = parseJson(await readFile(resultFile, "utf8").catch(() => ""));
  const classification = isRecord(report) ? report["exit_classification"] : undefined;
  const usage = isRecord(report) && isRecord(report["usage"]) ? report["usage"] : undefined;
  const succeeded = exit.code === 0 && classification === "success";
  return {
    failure: succeeded ? null : `Tirion did not succeed (exit ${exit.code}, ${String(classification ?? "no result")})`,
    costUsd: costFrom(usage?.["session"]),
  };
}

export async function runTirion(task: TirionTask, options: TirionOptions): Promise<TirionResult> {
  const run = options.run ?? runProcess;
  const clock = options.clock ?? systemClock;
  const started = clock().getTime();
  const base = (await git(run, task.worktree, ["rev-parse", "HEAD"])).trim();
  const scratch = await mkdtemp(join(options.tmpRoot ?? tmpdir(), "decoy-tirion-"));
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
