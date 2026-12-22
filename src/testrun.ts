import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { isRecord, parseJson } from "./json.js";
import { runProcess, scrubbedEnv, type ProcessRunner } from "./system.js";

export interface TestResult {
  readonly passed: boolean;
  /** Test files that failed, relative to the repository root. */
  readonly failingFiles: readonly string[];
  /** What failed, for the fixer. Absent when the tests passed. */
  readonly output?: string;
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
  /** The installed packages to link into the copy. Defaults to repoDir/node_modules. */
  readonly modulesDir?: string;
}

const MAX_OUTPUT = 4000;

const SKIPPED = new Set(["node_modules", ".git", ".worktrees", "runs", "coverage", "dist", ".env"]);

function failingFiles(report: string, root: string): string[] {
  const parsed = parseJson(report);
  if (!isRecord(parsed) || !Array.isArray(parsed["testResults"])) return [];
  return parsed["testResults"].flatMap((suite: unknown) => {
    if (!isRecord(suite) || suite["status"] !== "failed" || typeof suite["name"] !== "string") return [];
    return [relative(root, suite["name"]).split(sep).join("/")];
  });
}

function failureText(report: string, stderr: string): string {
  const parsed = parseJson(report);
  const suites: unknown[] = isRecord(parsed) && Array.isArray(parsed["testResults"]) ? parsed["testResults"] : [];
  const messages = suites.flatMap((suite) => {
    if (!isRecord(suite) || suite["status"] !== "failed") return [];
    const tests: unknown[] = Array.isArray(suite["assertionResults"]) ? suite["assertionResults"] : [];
    const failed = tests.flatMap((test) =>
      isRecord(test) && test["status"] === "failed" ? [`${String(test["fullName"])}: ${String(test["failureMessages"])}`] : [],
    );
    return [`${String(suite["name"])} ${String(suite["message"] ?? "")}`.trim(), ...failed];
  });
  return (messages.length === 0 ? stderr : messages.join("\n")).slice(0, MAX_OUTPUT);
}

async function copyRepository(repoDir: string, target: string, modulesDir: string): Promise<void> {
  await cp(repoDir, target, { recursive: true, filter: (from) => from === repoDir || !SKIPPED.has(basename(from)) });
  if (existsSync(modulesDir)) await symlink(modulesDir, join(target, "node_modules"), "dir");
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
    env: scrubbedEnv(),
    timeoutMs: options.timeoutMs ?? 300_000,
  });
  const report = await readFile(reportFile, "utf8").catch(() => "");
  const result = { passed: exit.code === 0, failingFiles: failingFiles(report, dir) };
  return result.passed ? result : { ...result, output: failureText(report, exit.stderr) };
}

/** Each run uses a fresh throwaway copy, so a changed case is never written to a branch. */
export function createCopyTestRunner(options: CopyRunnerOptions): TestRunner {
  return async (source, exclude) => {
    const repoDir = resolve(options.repoDir);
    const scratch = await mkdtemp(join(options.tmpRoot ?? tmpdir(), "decoy-tests-"));
    try {
      const dir = join(scratch, "repo");
      await copyRepository(repoDir, dir, resolve(options.modulesDir ?? join(repoDir, "node_modules")));
      await writeFile(join(dir, options.file), source);
      return await runVitest(options, dir, exclude);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };
}
