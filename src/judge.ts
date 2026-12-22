import { modelCost } from "./agent-log.js";
import { buildReviewInput, reviewCase, type ReviewResult } from "./review.js";
import { checkout, type StepContext } from "./step-context.js";

export type Judgement = ReviewResult & { readonly costUsd?: number; readonly durationMs: number };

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
  const result = await reviewCase(input, { runVisibleTests, model: env.adapters.model });
  return { ...result, ...modelCost(env.config, result), durationMs: env.clock().getTime() - started };
}
