import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { LimitError } from "./env.js";
import { attemptFix, issuePrompt, totalCost, type Attempt } from "./fixer.js";
import { commitment, makeControl, makeDecoy, type CaseKind, type Fix, type InspectorDeps } from "./inspector.js";
import { seededRandom, shuffle } from "./random.js";
import { buildReviewInput, reviewCase, type ReviewResult } from "./review.js";
import type { CaseState, Identity, IssueState } from "./state.js";
import type { StepContext } from "./step-context.js";
import { resetWorktree } from "./worktree.js";

const MAX_ATTEMPTS = 3;

function identity(): Identity {
  return { id: randomUUID().slice(0, 8), nonce: randomBytes(16).toString("hex") };
}

export async function prepare({ env, issue, worktree }: StepContext): Promise<IssueState> {
  const { repoDir, baseBranch } = env.config;
  const baseSha = await env.adapters.github.fetchBranch(repoDir, baseBranch);
  if (baseSha === null) throw new Error(`the base branch ${baseBranch} was not found`);
  await resetWorktree(repoDir, worktree, baseSha);
  env.ledger.append("issue.prepared", null, { issueKey: issue.key, baseSha });
  return { baseSha, ids: { real: identity(), decoy: identity(), control: identity() } };
}

async function attempts(context: StepContext, sha: string): Promise<Attempt[]> {
  const { env, issue, worktree } = context;
  const done: Attempt[] = [];
  while (done.length < MAX_ATTEMPTS && (done.at(-1)?.after ?? null) === null) {
    const limit = env.limitReached();
    if (limit !== null) throw new LimitError(limit);
    const previous = done.at(-1)?.reason;
    const retry = previous === undefined ? "" : `\n\nThe previous attempt failed with exactly this:\n${previous}`;
    done.push(await attemptFix(env, { issue, dir: worktree, sha, prompt: `${issuePrompt(issue)}${retry}` }));
  }
  return done;
}

export async function fix(context: StepContext): Promise<IssueState> {
  const { env, issue, worktree, state } = context;
  const sha = state.baseSha as string;
  await resetWorktree(env.config.repoDir, worktree, sha);
  const before = await readFile(join(worktree, issue.file), "utf8");
  const done = await attempts(context, sha);
  const after = done.at(-1)?.after ?? null;
  env.ledger.append("case.fixed", state.ids?.real.id ?? null, {
    issueKey: issue.key,
    rule: issue.rule,
    accepted: after !== null,
    attempts: done.length,
    costUsd: totalCost(done),
    durationMs: done.reduce((sum, attempt) => sum + attempt.durationMs, 0),
  });
  return { fix: { ok: after !== null, before, after: after ?? before } };
}

function realFix(context: StepContext): Fix {
  const { before, after } = context.state.fix as NonNullable<IssueState["fix"]>;
  return { file: context.issue.file, before, after };
}

async function inspectorDeps(context: StepContext, kind: CaseKind): Promise<InspectorDeps> {
  const { env, issue, worktree, state } = context;
  await resetWorktree(env.config.repoDir, worktree, state.baseSha as string);
  return { runTests: env.adapters.testRunner(worktree, issue.file), seed: `${env.seed}:${issue.key}:${kind}` };
}

function note(context: StepContext, text: string): void {
  context.env.ledger.append("issue.note", null, { issueKey: context.issue.key, note: text });
}

export async function decoy(context: StepContext): Promise<IssueState> {
  if (context.state.fix?.ok !== true) return { decoy: null };
  const made = await makeDecoy(realFix(context), await inspectorDeps(context, "decoy"));
  if (made === null) note(context, "no decoy: no fault on a changed line was caught by a test");
  return { decoy: made };
}

export async function control(context: StepContext): Promise<IssueState> {
  if (context.state.fix?.ok !== true) return { control: null };
  const made = await makeControl(realFix(context), await inspectorDeps(context, "control"));
  if (made === null) note(context, "no control: no harmless edit on a changed line");
  return { control: made };
}

function buildCases(state: IssueState): CaseState[] {
  const ids = state.ids;
  if (ids === undefined || state.fix?.ok !== true) return [];
  const cases: CaseState[] = [{ ...ids.real, kind: "real", source: state.fix.after, faultType: null }];
  if (state.decoy) cases.push({ ...ids.decoy, kind: "decoy", source: state.decoy.source, faultType: state.decoy.faultType });
  if (state.control) cases.push({ ...ids.control, kind: "control", source: state.control.source, faultType: null });
  return cases;
}

/** Publishes a hash of every case before any review, so no kind can be changed afterwards. */
export async function commit({ env, issue, state }: StepContext): Promise<IssueState> {
  const cases = shuffle(buildCases(state), seededRandom(`${env.seed}:${issue.key}:order`));
  for (const item of cases) env.ledger.append("case.committed", item.id, { hash: commitment(item, item.nonce) });
  return { cases };
}

function reviewCost(context: StepContext, result: ReviewResult): { costUsd?: number } {
  const price = context.env.config.skeptic;
  if (price === null) return {};
  const input = result.inputTokens * price.usdPerMillionInputTokens;
  const output = result.outputTokens * price.usdPerMillionOutputTokens;
  return { costUsd: (input + output) / 1_000_000 };
}

/** Every kind is judged the same way, with the same test files left out. */
async function judge(context: StepContext, item: CaseState): Promise<ReviewResult> {
  const { env, issue, worktree, state } = context;
  await resetWorktree(env.config.repoDir, worktree, state.baseSha as string);
  const run = env.adapters.testRunner(worktree, issue.file);
  const runVisibleTests = async (): Promise<boolean> => {
    const result = await run(item.source, state.decoy?.hiddenTests ?? []);
    if (!result.passed && result.failingFiles.length === 0) throw new Error("the tests did not run");
    return result.passed;
  };
  const input = buildReviewInput(issue, { before: state.fix?.before ?? "", after: item.source });
  return reviewCase(input, { runVisibleTests, model: env.adapters.model });
}

export function review(position: 1 | 2 | 3): (context: StepContext) => Promise<IssueState> {
  return async (context) => {
    const item = context.state.cases?.[position - 1];
    const key = `review${position}` as const;
    if (item === undefined) return { [key]: null };
    const started = context.env.clock().getTime();
    const result = await judge(context, item);
    context.env.ledger.append("case.reviewed", item.id, {
      ...result,
      ...reviewCost(context, result),
      durationMs: context.env.clock().getTime() - started,
    });
    return { [key]: { caseId: item.id, verdict: result.verdict, answered: result.answered } };
  };
}

export async function reveal({ env, state }: Pick<StepContext, "env" | "state">): Promise<IssueState> {
  const committed = env.ledger.entries().filter((entry) => entry.step === "case.committed");
  for (const item of state.cases ?? []) {
    const published = committed.findLast((entry) => entry.caseId === item.id)?.data;
    const hashMatches = JSON.stringify(published) === JSON.stringify({ hash: commitment(item, item.nonce) });
    const { kind, faultType, nonce } = item;
    env.ledger.append("case.revealed", item.id, { kind, faultType, hashMatches, nonce });
  }
  return {};
}
