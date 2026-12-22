import { cp, lstat, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRecord, parseJson, textOf } from "./json.js";
import { makeScratch } from "./scratch.js";
import { runProcess, scrubbedEnv, type ProcessRunner } from "./system.js";

export interface TestResult {
  readonly passed: boolean;
  /** Test files that failed, relative to the repository root. */
  readonly failingFiles: readonly string[];
  /** What failed, for the fixer. Absent when the tests passed. */
  readonly output?: string;
  /** How many tests passed, when a passing run reports it. */
  readonly passedCount?: number;
}

/** Runs the tests with `source` in place of the file under change, leaving out `exclude`. */
export type TestRunner = (source: string, exclude: readonly string[], timeoutMs?: number) => Promise<TestResult>;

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

const SKIPPED = new Set(["node_modules", ".git", ".worktrees", "runs", "coverage", "dist"]);

/** Caches that Vite and Vitest write under node_modules. The copy gets its own. */
const CACHES = new Set([".vite", ".vite-temp", ".vitest", ".cache"]);

/** Environment files hold secrets, whatever their suffix. */
function isCopied(path: string): boolean {
  const name = basename(path);
  return !SKIPPED.has(name) && !name.startsWith(".env");
}

function failingFiles(report: string, root: string): string[] {
  const parsed = parseJson(report);
  if (!isRecord(parsed) || !Array.isArray(parsed["testResults"])) return [];
  return parsed["testResults"].flatMap((suite: unknown) => {
    if (!isRecord(suite) || suite["status"] !== "failed" || typeof suite["name"] !== "string") return [];
    return [relative(root, suite["name"]).split(sep).join("/")];
  });
}

function passedCount(report: string): { passedCount?: number } {
  const parsed = parseJson(report);
  const count = isRecord(parsed) ? parsed["numPassedTests"] : undefined;
  return typeof count === "number" ? { passedCount: count } : {};
}

function testText(test: Record<string, unknown>): string {
  const messages: unknown[] = Array.isArray(test["failureMessages"]) ? test["failureMessages"] : [];
  return `${textOf(test["fullName"])}: ${messages.map((message) => textOf(message)).join(",")}`;
}

function failureText(report: string, stderr: string): string {
  const parsed = parseJson(report);
  const suites: unknown[] = isRecord(parsed) && Array.isArray(parsed["testResults"]) ? parsed["testResults"] : [];
  const messages = suites.flatMap((suite) => {
    if (!isRecord(suite) || suite["status"] !== "failed") return [];
    const tests: unknown[] = Array.isArray(suite["assertionResults"]) ? suite["assertionResults"] : [];
    const failed = tests.flatMap((test) => (isRecord(test) && test["status"] === "failed" ? [testText(test)] : []));
    return [`${textOf(suite["name"])} ${textOf(suite["message"], "")}`.trim(), ...failed];
  });
  return (messages.length === 0 ? stderr : messages.join("\n")).slice(0, MAX_OUTPUT);
}

async function copyRepository(repoDir: string, target: string, modulesDir: string): Promise<void> {
  await cp(repoDir, target, { recursive: true, filter: (from) => from === repoDir || isCopied(from) });
  if (existsSync(modulesDir)) await linkPackages(modulesDir, join(target, "node_modules"));
}

/** A real folder of links, so that caches are written in the copy and not in the shared packages. */
async function linkPackages(modulesDir: string, target: string): Promise<void> {
  await mkdir(target);
  const names = await readdir(modulesDir);
  const packages = names.filter((name) => !CACHES.has(name));
  await Promise.all(packages.map((name) => symlink(join(modulesDir, name), join(target, name))));
}

function isInside(root: string, path: string): boolean {
  const route = relative(root, path);
  return route !== ".." && !route.startsWith(`..${sep}`) && !isAbsolute(route);
}

function outsideCopy(file: string): Error {
  return new Error(`refusing to write ${file}: it is outside the copy`);
}

/** Checked on the name before copying. A path into node_modules would reach the shared packages. */
function requireLocalName(dir: string, file: string): string {
  const path = resolve(dir, file);
  if (path === dir || !isInside(dir, path) || relative(dir, path).split(sep).includes("node_modules")) {
    throw outsideCopy(file);
  }
  return path;
}

/** A link in the repository must not lead the write out of the copy. */
async function requireLocalTarget(dir: string, path: string, file: string): Promise<void> {
  const parent = await realpath(dirname(path));
  const link = await lstat(path).then(
    (found) => found.isSymbolicLink(),
    () => false,
  );
  if (link || !isInside(await realpath(dir), parent)) throw outsideCopy(file);
}

async function runVitest(
  options: CopyRunnerOptions,
  dir: string,
  exclude: readonly string[],
  timeoutMs: number,
): Promise<TestResult> {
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
    timeoutMs,
  });
  const report = await readFile(reportFile, "utf8").catch(() => "");
  const result = { passed: exit.code === 0, failingFiles: failingFiles(report, dir) };
  if (result.passed) return { ...result, ...passedCount(report) };
  return { ...result, output: failureText(report, exit.stderr) };
}

/** Calls `use` on a fresh throwaway copy that holds `source`, so a changed case is never written to a branch. */
export async function withCopy<T>(
  options: CopyRunnerOptions,
  source: string,
  use: (dir: string) => Promise<T>,
): Promise<T> {
  const repoDir = resolve(options.repoDir);
  const scratch = await makeScratch("tests", options.tmpRoot);
  try {
    const dir = join(scratch, "repo");
    const target = requireLocalName(dir, options.file);
    await copyRepository(repoDir, dir, resolve(options.modulesDir ?? join(repoDir, "node_modules")));
    await requireLocalTarget(dir, target, options.file);
    await writeFile(target, source);
    return await use(dir);
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Each run uses a new copy. */
export function createCopyTestRunner(options: CopyRunnerOptions): TestRunner {
  return (source, exclude, timeoutMs) => {
    const longest = options.timeoutMs ?? 300_000;
    const limit = Math.min(longest, timeoutMs ?? longest);
    return withCopy(options, source, (dir) => runVitest(options, dir, exclude, limit));
  };
}
