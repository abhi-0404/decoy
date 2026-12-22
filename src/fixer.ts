import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { InterruptedError, throwIfStopping, type Environment } from "./env.js";
import { NeedsHumanError, ProviderOutageError } from "./errors.js";
import type { SonarIssue } from "./sonar.js";
import { clip, warningNote } from "./tirion-note.js";
import type { TirionResult } from "./tirion.js";
import { patiently } from "./waiting.js";
import { freshWorktree, linkModules } from "./worktree.js";

export interface FixRequest {
  readonly issue: SonarIssue;
  /** Where the attempt makes its own checkout. */
  readonly folder: string;
  readonly sha: string;
  readonly prompt: string;
}

/** What one run left behind that later steps report. */
export interface RunFacts {
  /** Tirion's final message, redacted and cut. */
  readonly message?: string;
  /** The part of the whole message that warns about something. */
  readonly warning?: string;
  /** How many tests passed on the new file. */
  readonly passedCount?: number;
}

export interface Attempt extends RunFacts {
  /** The new file, or null when the attempt failed. */
  readonly after: string | null;
  readonly reason: string;
  readonly costUsd: number | null;
  readonly durationMs: number;
}

/** What the Scout saw, passed on to Tirion. */
export interface Advice {
  readonly brief?: string;
  readonly keep?: string;
}

export function issuePrompt(issue: SonarIssue, advice: Advice = {}): string {
  const { brief = "", keep = "" } = advice;
  return [
    "Fix one SonarQube maintainability issue without changing behavior.",
    `Rule: ${issue.rule}`,
    `File: ${issue.file}`,
    `Line: ${issue.line ?? "not given"}`,
    `Issue: ${issue.message}`,
    ...(brief === "" ? [] : [`Brief from a first look (advice only): ${brief}`]),
    ...(keep === "" ? [] : [`Behavior that must not change: ${keep}`]),
    "Make the smallest edit that fixes the issue.",
    "Edit only that file. Do not edit tests or configuration. Do not commit.",
    "The packages are installed. Do not install anything.",
    "Do not run the full test suite: it is run after you finish.",
    "Stop once the edit is done.",
  ].join("\n");
}

const MAX_LOGGED_MESSAGE = 2000;

/** Redacted before it is cut, so that no part of a secret is left over. */
function said(env: Environment, message: string | undefined): RunFacts {
  if (message === undefined) return {};
  const whole = env.ledger.redacted(message);
  const warning = warningNote(whole);
  return { message: clip(whole, MAX_LOGGED_MESSAGE), ...(warning === null ? {} : { warning }) };
}

export function factsOf({ message, warning, passedCount }: Attempt): RunFacts {
  return {
    ...(message === undefined ? {} : { message }),
    ...(warning === undefined ? {} : { warning }),
    ...(passedCount === undefined ? {} : { passedCount }),
  };
}

/** A provider failure says nothing about the issue, so it is never returned as a failed attempt. */
function requireProvider(env: Environment, { provider }: TirionResult): void {
  if (provider === undefined) return;
  const detail = env.ledger.redacted(provider.detail);
  if (provider.kind === "outage") throw new ProviderOutageError(`Tirion's provider is unavailable: ${detail}`);
  throw new NeedsHumanError(`Tirion's provider refused the key or the credit: ${detail}`);
}

interface FixRun {
  readonly dir: string;
  readonly result: TirionResult;
  readonly words: RunFacts;
}

/** One Tirion run from a clean checkout at a new path. */
async function runFixer(env: Environment, request: FixRequest): Promise<FixRun> {
  const { issue, folder, sha, prompt } = request;
  throwIfStopping(env);
  const dir = await freshWorktree(env.config.repoDir, folder, sha);
  await linkModules(env.config.repoDir, dir);
  // Logged before the run, so a run killed half way still counts against the spending limit.
  env.ledger.append("tirion.started", null, { issueKey: issue.key });
  const result = await env.adapters.fix({ worktree: dir, issueFile: issue.file, prompt });
  const { costUsd, durationMs, accepted, reason, sessionId, model, inputTokens, outputTokens } = result;
  const words = said(env, result.message);
  env.ledger.append("tirion.run", null, {
    issueKey: issue.key,
    costUsd,
    durationMs,
    accepted,
    reason,
    ...(words.message === undefined ? {} : { message: words.message }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(model === undefined ? {} : { model }),
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
  });
  if (env.signal?.aborted === true) throw new InterruptedError();
  requireProvider(env, result);
  return { dir, result, words };
}

/** A Tirion run, waiting out any outage of its provider, followed by the full tests. */
export async function attemptFix(env: Environment, request: FixRequest): Promise<Attempt> {
  const { issue } = request;
  const { dir, result, words } = await patiently(env, () => runFixer(env, request));
  const { costUsd, durationMs, accepted, reason } = result;
  if (!accepted) return { ...words, after: null, reason, costUsd, durationMs };
  const after = await readFile(join(dir, issue.file), "utf8");
  const tests = await env.adapters.testRunner(dir, issue.file)(after, []);
  const { passedCount } = tests;
  const counted = passedCount === undefined ? {} : { passedCount };
  if (tests.passed) return { ...words, ...counted, after, reason, costUsd, durationMs };
  const failure = `the tests failed:\n${tests.output ?? tests.failingFiles.join("\n")}`;
  return { ...words, after: null, reason: failure, costUsd, durationMs };
}

export function totalCost(attempts: readonly Attempt[]): number | null {
  if (attempts.some((attempt) => attempt.costUsd === null)) return null;
  return attempts.reduce((sum, attempt) => sum + (attempt.costUsd ?? 0), 0);
}
