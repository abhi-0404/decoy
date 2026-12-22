import type { PullRequest } from "./github.js";
import type { CaseKind, Control, Decoy, FaultType } from "./inspector.js";
import type { Verdict } from "./review.js";
import type { GateResult } from "./sonar.js";

export interface CaseState {
  readonly id: string;
  readonly kind: CaseKind;
  readonly source: string;
  readonly faultType: FaultType | null;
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
}

export interface Pushed {
  readonly head: string;
  readonly pushedAt: string;
}

/** Each step adds its own fields. They are saved per step and merged in step order. */
export interface IssueState {
  readonly baseSha?: string;
  readonly ids?: Readonly<Record<CaseKind, Identity>>;
  readonly fix?: { readonly ok: boolean; readonly before: string; readonly after: string };
  readonly decoy?: Decoy | null;
  readonly control?: Control | null;
  /** In review order. */
  readonly cases?: readonly CaseState[];
  readonly review1?: ReviewState | null;
  readonly review2?: ReviewState | null;
  readonly review3?: ReviewState | null;
  readonly published?: (Pushed & PullRequest) | null;
  readonly gate?: GateResult | null;
  readonly gateFix?: { readonly after: string } | null;
  readonly gatePush?: Pushed | null;
  readonly regate?: GateResult | null;
}
