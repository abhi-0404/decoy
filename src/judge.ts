import { modelCost } from "./agent-log.js";
import { isRecord, textOf } from "./json.js";
import { buildReviewInput, reviewCase, type ReviewResult, type Verdict } from "./review.js";
import { checkout, type StepContext } from "./step-context.js";

export type Judgement = ReviewResult & { readonly costUsd?: number; readonly durationMs: number };

export interface Outcome {
  readonly verdict: Verdict;
  readonly answered: boolean;
  readonly reason: string;
}

/**
 * A review already logged for this case stands, so that a step replayed after a failure never asks again and
 * never replaces the first verdict.
 */
export async function reviewOnce(
  { env }: StepContext,
  step: string,
  caseId: string,
  ask: () => Promise<Judgement>,
  extra: { readonly issueKey?: string } = {},
): Promise<Outcome> {
  const earlier = env.ledger.entries().find((entry) => entry.step === step && entry.caseId === caseId)?.data;
  if (isRecord(earlier)) {
    const verdict = earlier["verdict"] === "approve" ? "approve" : "refuse";
    return { verdict, answered: earlier["answered"] === true, reason: textOf(earlier["reason"], "") };
  }
  const result = await ask();
  env.ledger.append(step, caseId, { ...extra, ...result });
  return result;
}

/** Every review, of any kind of case, is run this way, in a new Skeptic context. */
export async function judge(context: StepContext, source: string, hidden: readonly string[]): Promise<Judgement> {
  const { env, issue, state } = context;
  const started = env.clock().getTime();
  const dir = await checkout(context, state.baseSha as string);
  const run = env.adapters.testRunner(dir, issue.file);
  const runVisibleTests = async (): Promise<boolean> => {
    const result = await run(source, hidden);
    if (!result.passed && result.failingFiles.length === 0) throw new Error("the tests did not run");
    return result.passed;
  };
  const input = buildReviewInput(issue, { before: state.fix?.before ?? "", after: source });
  const result = await reviewCase(input, { runVisibleTests, model: env.adapters.model, prompt: env.config.skepticPrompt });
  return { ...result, ...modelCost(env.config, result), durationMs: env.clock().getTime() - started };
}
