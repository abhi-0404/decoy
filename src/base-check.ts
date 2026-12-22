import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Environment } from "./env.js";
import { NeedsHumanError } from "./errors.js";
import { isRecord } from "./json.js";
import type { SonarIssue } from "./sonar.js";
import type { TestResult } from "./testrun.js";
import { git } from "./worktree.js";

function hasPassed({ ledger }: Environment, sha: string): boolean {
  return ledger
    .entries()
    .some(({ step, data }) => step === "base.tested" && isRecord(data) && data["sha"] === sha && data["passed"] === true);
}

/** The runner writes one file of its copy, so it is given one back unchanged. */
async function runUnchanged(env: Environment, issue: SonarIssue, dir: string): Promise<TestResult> {
  const listed = existsSync(join(dir, issue.file)) ? issue.file : (await git(dir, ["ls-files"])).split("\n")[0];
  const file = listed ?? issue.file;
  const source = await readFile(join(dir, file), "utf8");
  return env.adapters.testRunner(dir, file)(source, []);
}

/** The tests must pass on each base commit as it is, or no fix on it could ever be accepted. */
export async function requirePassingBase(env: Environment, issue: SonarIssue, dir: string, sha: string): Promise<void> {
  if (hasPassed(env, sha)) return;
  const result = await runUnchanged(env, issue, dir).catch((error: unknown): TestResult => {
    return { passed: false, failingFiles: [], output: String(error) };
  });
  env.ledger.append("base.tested", null, { sha, passed: result.passed, failingFiles: [...result.failingFiles] });
  if (result.passed) return;
  const detail = result.failingFiles.join(", ") || (result.output ?? "no detail").slice(0, 500);
  throw new NeedsHumanError(`the tests fail on the unmodified base commit ${sha}, so nothing can be fixed: ${detail}`);
}
