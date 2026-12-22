import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { isRecord, parseJson } from "./json.js";
import { runProcess, type ProcessRunner } from "./system.js";

export interface TestResult {
  readonly passed: boolean;
  /** Test files that failed, relative to the repository root. */
  readonly failingFiles: readonly string[];
}

/** Runs the tests with `source` in place of the file under change, leaving out `exclude`. */
export type TestRunner = (source: string, exclude: readonly string[]) => Promise<TestResult>;

export interface CopyRunnerOptions {
  readonly repoDir: string;
  /** The file under change, relative to repoDir. */
  readonly file: string;
  readonly run?: ProcessRunner;
  readonly tmpRoot?: string;
  readonly timeoutMs?: number;
}

const SKIPPED = new Set(["node_modules", ".git", ".worktrees", "runs", "coverage", "dist", ".env"]);

function failingFiles(report: string, root: string): string[] {
  const parsed = parseJson(report);
  if (!isRecord(parsed) || !Array.isArray(parsed["testResults"])) return [];
  return parsed["testResults"].flatMap((suite: unknown) => {
    if (!isRecord(suite) || suite["status"] !== "failed" || typeof suite["name"] !== "string") return [];
    return [relative(root, suite["name"]).split(sep).join("/")];
  });
}

async function copyRepository(repoDir: string, target: string): Promise<void> {
  await cp(repoDir, target, { recursive: true, filter: (from) => from === repoDir || !SKIPPED.has(basename(from)) });
  const modules = join(repoDir, "node_modules");
  if (existsSync(modules)) await symlink(modules, join(target, "node_modules"), "dir");
}

async function runVitest(options: CopyRunnerOptions, dir: string, exclude: readonly string[]): Promise<TestResult> {
  const reportFile = join(dir, "..", "vitest-report.json");
  const run = options.run ?? runProcess;
  const exit = await run({
    command: process.execPath,
    args: [
      join(dir, "node_modules", "vitest", "vitest.mjs"),
      "run",
      "--reporter=json",
      `--outputFile=${reportFile}`,
      "--passWithNoTests",
      ...exclude.flatMap((file) => ["--exclude", file]),
    ],
    cwd: dir,
    timeoutMs: options.timeoutMs ?? 300_000,
  });
  const report = await readFile(reportFile, "utf8").catch(() => "");
  return { passed: exit.code === 0, failingFiles: failingFiles(report, dir) };
}

/** Each run uses a fresh throwaway copy, so a changed case is never written to a branch. */
export function createCopyTestRunner(options: CopyRunnerOptions): TestRunner {
  return async (source, exclude) => {
    const repoDir = resolve(options.repoDir);
    const scratch = await mkdtemp(join(options.tmpRoot ?? tmpdir(), "decoy-tests-"));
    try {
      const dir = join(scratch, "repo");
      await copyRepository(repoDir, dir);
      await writeFile(join(dir, options.file), source);
      return await runVitest(options, dir, exclude);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };
}
