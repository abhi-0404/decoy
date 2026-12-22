/** Type checks a changed file with the target's own TypeScript compiler, in a throwaway copy. */
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runProcess, scrubbedEnv, type ProcessResult } from "./system.js";
import { withCopy, type CopyRunnerOptions } from "./testrun.js";

/** The type errors of the project with `source` in place of the file, or null when it cannot be checked. */
export type TypeCheck = (source: string) => Promise<readonly string[] | null>;

const TIMEOUT_MS = 3 * 60_000;
/** tsc exits with 0 for no error and with 1 or 2 for errors. */
const CHECKED_CODES = new Set([0, 1, 2]);
const ERROR_LINE = /^(.+?)\(\d+,\d+\): error (TS\d+): (.*)$/;
/** An error of the project and not of a file, or a syntax error, can stop the type check of every file. */
const BLOCKING = /(?:^error TS\d+:)|(?:: error TS1\d{3}:)/;

/** Errors in `after` beyond those in `before`. A repeated error counts each time. */
export function addedErrors(before: readonly string[], after: readonly string[]): string[] {
  const left = [...before];
  return after.filter((error) => {
    const at = left.indexOf(error);
    if (at === -1) return true;
    left.splice(at, 1);
    return false;
  });
}

/** Line numbers and the folder of the copy are left out, so that two copies can be compared. */
function errorKey(line: string, roots: readonly string[]): string[] {
  const found = ERROR_LINE.exec(line);
  if (found === null) return [];
  const key = found.slice(1).join(" ");
  return [roots.reduce((out, root) => out.replaceAll(root, "."), key)];
}

async function errorsFrom(exit: ProcessResult, dir: string, file: string): Promise<string[] | null> {
  if (exit.signal !== undefined || !CHECKED_CODES.has(exit.code)) return null;
  const lines = exit.stdout.split(/\r?\n/);
  const roots = [await realpath(dir), dir];
  const listed = roots.some((root) => lines.includes(resolve(root, file)));
  if (!listed || lines.some((line) => BLOCKING.test(line))) return null;
  const errors = lines.flatMap((line) => errorKey(line, roots));
  return exit.code !== 0 && errors.length === 0 ? null : errors;
}

async function checkCopy(options: CopyRunnerOptions, dir: string): Promise<string[] | null> {
  const compiler = join(dir, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(compiler) || !existsSync(join(dir, "tsconfig.json"))) return null;
  const run = options.run ?? runProcess;
  const exit = await run({
    command: process.execPath,
    args: [compiler, "-p", "tsconfig.json", "--noEmit", "--pretty", "false", "--listFiles"],
    cwd: dir,
    env: scrubbedEnv(),
    timeoutMs: options.timeoutMs ?? TIMEOUT_MS,
  });
  return errorsFrom(exit, dir, options.file);
}

export function createCopyTypeCheck(options: CopyRunnerOptions): TypeCheck {
  return (source) => withCopy(options, source, (dir) => checkCopy(options, dir));
}
