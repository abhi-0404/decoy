import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { InterruptedError, throwIfStopping, type Environment } from "./env.js";
import type { SonarIssue } from "./sonar.js";
import { freshWorktree } from "./worktree.js";

export interface FixRequest {
  readonly issue: SonarIssue;
  /** Where the attempt makes its own checkout. */
  readonly folder: string;
  readonly sha: string;
  readonly prompt: string;
}

export interface Attempt {
  /** The new file, or null when the attempt failed. */
  readonly after: string | null;
  readonly reason: string;
  readonly costUsd: number | null;
  readonly durationMs: number;
}

export function issuePrompt(issue: SonarIssue, brief = ""): string {
  return [
    "Fix one SonarQube maintainability issue without changing behavior.",
    `Rule: ${issue.rule}`,
    `File: ${issue.file}`,
    `Line: ${issue.line ?? "not given"}`,
    `Issue: ${issue.message}`,
    ...(brief === "" ? [] : [`Brief from a first look (advice only): ${brief}`]),
    "Edit only that file. Do not edit tests or configuration. Do not commit.",
  ].join("\n");
}

/** One Tirion run from a clean checkout at a new path, followed by the full tests. */
export async function attemptFix(env: Environment, request: FixRequest): Promise<Attempt> {
  const { issue, folder, sha, prompt } = request;
  throwIfStopping(env);
  const dir = await freshWorktree(env.config.repoDir, folder, sha);
  // Logged before the run, so a run killed half way still counts against the spending limit.
  env.ledger.append("tirion.started", null, { issueKey: issue.key });
  const result = await env.adapters.fix({ worktree: dir, issueFile: issue.file, prompt });
  const { costUsd, durationMs, accepted, reason } = result;
  env.ledger.append("tirion.run", null, { issueKey: issue.key, costUsd, durationMs, accepted, reason });
  if (env.signal?.aborted === true) throw new InterruptedError();
  if (!accepted) return { after: null, reason, costUsd, durationMs };
  const after = await readFile(join(dir, issue.file), "utf8");
  const tests = await env.adapters.testRunner(dir, issue.file)(after, []);
  if (tests.passed) return { after, reason, costUsd, durationMs };
  const failure = `the tests failed:\n${tests.output ?? tests.failingFiles.join("\n")}`;
  return { after: null, reason: failure, costUsd, durationMs };
}

export function totalCost(attempts: readonly Attempt[]): number | null {
  if (attempts.some((attempt) => attempt.costUsd === null)) return null;
  return attempts.reduce((sum, attempt) => sum + (attempt.costUsd ?? 0), 0);
}
