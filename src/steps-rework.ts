import { handoff, park } from "./agent-log.js";
import { attemptFix, issuePrompt } from "./fixer.js";
import { judge, type Judgement } from "./judge.js";
import { realReview, type IssueState } from "./state.js";
import type { StepContext } from "./step-context.js";

function toHuman(context: StepContext, from: string, reason: string): void {
  const { env, issue } = context;
  handoff(env.ledger, from, "human", { issueKey: issue.key }, reason);
  park(env.ledger, issue, reason);
}

function reworkPrompt(context: StepContext, refusal: string): string {
  const { issue, state } = context;
  return [
    issuePrompt(issue, state.scout?.brief),
    "",
    "A reviewer refused an earlier fix for this reason:",
    refusal,
    "The file is as it was before that fix. Fix the issue again so that the reason no longer applies.",
  ].join("\n");
}

/** One try, only when the Skeptic really refused the real fix. It runs after the reveal. */
export async function rework(context: StepContext): Promise<IssueState> {
  const { env, issue, worktrees, state } = context;
  const review = realReview(state);
  if (review === null || review.verdict === "approve") return { rework: null };
  const limit = env.limitReached();
  if (!review.answered || limit !== null) {
    const why = review.answered ? `refused, and no rework at the ${limit}: ` : "the fix was not reviewed: ";
    toHuman(context, "Skeptic", `${why}${review.reason}`);
    return { rework: null };
  }
  handoff(env.ledger, "Skeptic", "Tirion", { caseId: review.caseId }, `rework asked: ${review.reason}`);
  const sha = state.baseSha as string;
  const request = { issue, folder: worktrees, sha, prompt: reworkPrompt(context, review.reason) };
  const { after, reason, costUsd, durationMs } = await attemptFix(env, request);
  env.ledger.append("case.rework", review.caseId, {
    issueKey: issue.key,
    accepted: after !== null,
    reason,
    costUsd,
    durationMs,
  });
  if (after === null) toHuman(context, "Tirion", `the rework failed: ${reason}`);
  return { rework: after === null ? null : { after } };
}

/** A further review of a change that is not a blind case. It is never counted as a decoy or control. */
async function secondLook(context: StepContext, step: string, source: string): Promise<Judgement> {
  const { env, issue, state } = context;
  const caseId = state.ids?.real.id as string;
  handoff(env.ledger, "Tirion", "Skeptic", { caseId }, "changed fix ready for review");
  const result = await judge(context, source, []);
  env.ledger.append(step, caseId, { issueKey: issue.key, ...result });
  return result;
}

export async function reworkReview(context: StepContext): Promise<IssueState> {
  const { rework: reworked } = context.state;
  if (!reworked) return { reworkReview: null };
  const result = await secondLook(context, "case.reworkReviewed", reworked.after);
  const approved = result.verdict === "approve";
  if (!approved) toHuman(context, "Skeptic", `the rework was refused: ${result.reason}`);
  return { reworkReview: { approved } };
}

/** A change made after a failed gate is not pushed unless the Skeptic approves it. */
export async function gateReview(context: StepContext): Promise<IssueState> {
  const { gateFix } = context.state;
  if (!gateFix) return { gateReview: null };
  const result = await secondLook(context, "case.gateReviewed", gateFix.after);
  const approved = result.verdict === "approve";
  if (!approved) toHuman(context, "Skeptic", `the change after the failed gate was refused: ${result.reason}`);
  return { gateReview: { approved } };
}
