import { randomBytes, randomUUID } from "node:crypto";
import { handoff, modelCost, park } from "./agent-log.js";
import { askScout } from "./agents/scout.js";
import { requirePassingBase } from "./base-check.js";
import { changeHash, isDuplicate, samePull } from "./changes.js";
import { exactDiff } from "./diff.js";
import { LimitError } from "./env.js";
import { attemptFix, factsOf, issuePrompt, totalCost, type Attempt } from "./fixer.js";
import type { Identity, IssueState } from "./state.js";
import { checkout, type StepContext } from "./step-context.js";
import { git } from "./worktree.js";

const MAX_ATTEMPTS = 3;

function identity(): Identity {
  return { id: randomUUID().slice(0, 8), nonce: randomBytes(16).toString("hex") };
}

export async function prepare(context: StepContext): Promise<IssueState> {
  const { env, issue } = context;
  const { repoDir, baseBranch } = env.config;
  const baseSha = await env.adapters.github.fetchBranch(repoDir, baseBranch);
  if (baseSha === null) throw new Error(`the base branch ${baseBranch} was not found`);
  await requirePassingBase(env, issue, await checkout(context, baseSha), baseSha);
  env.ledger.append("issue.prepared", null, { issueKey: issue.key, baseSha });
  return { baseSha, ids: { real: identity(), decoy: identity(), control: identity() } };
}

/** A first look at the issue, which may hand it to a human before anything is spent on a fix. */
export async function scout({ env, issue, state }: StepContext): Promise<IssueState> {
  const source = await git(env.config.repoDir, ["show", `${state.baseSha}:${issue.file}`]);
  const started = env.clock().getTime();
  const { rule, message, file, line } = issue;
  const reply = await askScout({ rule, message, file, line, source }, env.adapters.model);
  const { decision, brief, keep, risk, answered } = reply;
  env.ledger.append("scout.decided", null, {
    issueKey: issue.key,
    ...reply,
    ...modelCost(env.config, reply),
    durationMs: env.clock().getTime() - started,
  });
  const subject = { issueKey: issue.key };
  if (decision === "human") {
    handoff(env.ledger, "Scout", "human", subject, `parked: ${brief}`);
    park(env.ledger, issue, brief);
  } else {
    const summary = answered ? `fix, risk: ${risk}` : "unanswered, so fix with no brief";
    handoff(env.ledger, "Scout", "Tirion", subject, summary);
  }
  return { scout: { decision, brief, keep, risk, answered } };
}

async function attempts(context: StepContext, sha: string): Promise<Attempt[]> {
  const { env, issue, worktrees, state } = context;
  const prompt = issuePrompt(issue, state.scout);
  const done: Attempt[] = [];
  while (done.length < MAX_ATTEMPTS && (done.at(-1)?.after ?? null) === null) {
    const limit = env.limitReached();
    if (limit !== null) throw new LimitError(limit);
    const previous = done.at(-1)?.reason;
    const retry = previous === undefined ? "" : `\n\nThe previous attempt failed with exactly this:\n${previous}`;
    done.push(await attemptFix(env, { issue, folder: worktrees, sha, prompt: `${prompt}${retry}` }));
  }
  return done;
}

/** Logged by issue key only, so nothing before the reveal says which case is the real fix. */
export async function fix(context: StepContext): Promise<IssueState> {
  const { env, issue, state } = context;
  if (state.scout?.decision === "human") return { fix: { ok: false, before: "", after: "" } };
  const sha = state.baseSha as string;
  const before = await git(env.config.repoDir, ["show", `${sha}:${issue.file}`]);
  // Found before a kill: Tirion is not asked again, so it cannot answer differently.
  if (isDuplicate(env.ledger.entries(), issue.key)) return { fix: { ok: false, before, after: before } };
  const done = await attempts(context, sha);
  const last = done.at(-1);
  const after = last?.after ?? null;
  env.ledger.append("case.fixed", null, {
    issueKey: issue.key,
    rule: issue.rule,
    accepted: after !== null,
    attempts: done.length,
    costUsd: totalCost(done),
    durationMs: done.reduce((sum, attempt) => sum + attempt.durationMs, 0),
  });
  const subject = { issueKey: issue.key };
  const facts = last === undefined ? {} : factsOf(last);
  if (after === null) {
    handoff(env.ledger, "Tirion", "human", subject, "no accepted fix");
    park(env.ledger, issue, `no accepted fix: ${done.at(-1)?.reason ?? "no attempt"}`);
  } else if (markDuplicate(context, changeHash(issue.file, sha, exactDiff(before, after)))) {
    return { fix: { ...facts, ok: false, before, after: before } };
  } else handoff(env.ledger, "Tirion", "Inspector", subject, "fix passed the full tests");
  return { fix: { ...facts, ok: after !== null, before, after: after ?? before } };
}

/** True when an earlier pull request has this change. The issue then gets no case and no pull request. */
function markDuplicate({ env, issue }: StepContext, change: string): boolean {
  const earlier = samePull(env.ledger.entries(), issue.key, change);
  if (earlier === null) return false;
  env.ledger.append("issue.duplicate", null, { issueKey: issue.key, ...earlier });
  return true;
}
