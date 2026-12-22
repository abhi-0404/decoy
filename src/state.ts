import type { ScoutAnswer } from "./agents/scout.js";
import type { RunFacts } from "./fixer.js";
import type { PullRequest } from "./github.js";
import type { CaseKind, Control, Decoy, FaultType } from "./inspector.js";
import type { Verdict } from "./review.js";
import type { GateResult } from "./sonar.js";

export interface CaseState {
  readonly id: string;
  readonly kind: CaseKind;
  readonly source: string;
  readonly faultType: FaultType | null;
  readonly hiddenTests: readonly string[];
  readonly nonce: string;
}

export interface Identity {
  readonly id: string;
  readonly nonce: string;
}

export interface ReviewState {
  readonly caseId: string;
  readonly verdict: Verdict;
  readonly answered: boolean;
  readonly reason: string;
}

export interface Pushed {
  readonly head: string;
  readonly pushedAt: string;
}

/** A gate result and how long after the push it came. */
export type TimedGate = GateResult & { readonly durationMs?: number };

/** Each step adds its own fields. They are saved per step and merged in step order. */
export interface IssueState {
  readonly baseSha?: string;
  readonly ids?: Readonly<Record<CaseKind, Identity>>;
  readonly scout?: ScoutAnswer;
  readonly fix?: RunFacts & { readonly ok: boolean; readonly before: string; readonly after: string };
  readonly decoy?: Decoy | null;
  readonly control?: Control | null;
  /** In review order. */
  readonly cases?: readonly CaseState[];
  readonly review1?: ReviewState | null;
  readonly review2?: ReviewState | null;
  readonly review3?: ReviewState | null;
  readonly rework?: (RunFacts & { readonly after: string }) | null;
  readonly reworkReview?: { readonly approved: boolean; readonly reason?: string } | null;
  readonly published?: (Pushed & PullRequest) | null;
  readonly gate?: TimedGate | null;
  readonly gateFix?: (RunFacts & { readonly after: string }) | null;
  readonly gateReview?: { readonly approved: boolean } | null;
  readonly gatePush?: Pushed | null;
  readonly regate?: TimedGate | null;
}

/** The review of the real fix, or null when there was none. */
export function realReview(state: IssueState): ReviewState | null {
  const id = state.ids?.real.id;
  const reviews = [state.review1, state.review2, state.review3];
  return reviews.find((review) => review?.caseId === id) ?? null;
}

/** The source a review allows to be published: the first fix, else its one rework. */
export function approvedSource(state: IssueState): string | null {
  if (realReview(state)?.verdict === "approve") return state.fix?.after ?? null;
  return state.reworkReview?.approved === true ? (state.rework?.after ?? null) : null;
}
