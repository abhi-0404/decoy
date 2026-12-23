import type { ModelProvider } from "@future-agi/omega-core";
import { askSkeptic, refusal, type Answer, type PromptVersion, type ReviewInput } from "./agents/skeptic.js";
import { formatDiff } from "./diff.js";

export type { Answer, ReviewInput, Verdict } from "./agents/skeptic.js";

export interface ReviewResult extends Answer {
  readonly testsPassed: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ReviewDeps {
  readonly runVisibleTests: () => Promise<boolean>;
  readonly model: ModelProvider;
  readonly prompt?: PromptVersion | undefined;
}

export function buildReviewInput(
  issue: { readonly rule: string; readonly message: string },
  change: { readonly before: string; readonly after: string },
): ReviewInput {
  return { rule: issue.rule, message: issue.message, diff: formatDiff(change.before, change.after) };
}

export async function reviewCase(input: ReviewInput, deps: ReviewDeps): Promise<ReviewResult> {
  const testsPassed = await deps.runVisibleTests().catch(() => null);
  if (testsPassed !== true) {
    // Without passing tests the reviewer is never asked, so the case was not judged.
    const reason = testsPassed === null ? "the visible tests could not run" : "the visible tests did not pass";
    return { ...refusal(reason), testsPassed: false, inputTokens: 0, outputTokens: 0 };
  }
  return { ...(await askSkeptic(input, deps.model, deps.prompt)), testsPassed };
}
