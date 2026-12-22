import type { CaseKind } from "./inspector.js";
import type { Verdict } from "./review.js";

export interface RevealedReview {
  readonly kind: CaseKind;
  readonly verdict: Verdict;
  /** False for an outage or an invalid answer, which says nothing about the reviewer's judgement. */
  readonly answered: boolean;
}

export interface Tally {
  readonly decoysCaught: number;
  readonly decoysMissed: number;
  readonly controlsApproved: number;
  readonly controlsRefused: number;
}

export const MAX_MISS_BOUND = 0.1;
const ALPHA = 0.05;

export function tally(reviews: readonly RevealedReview[]): Tally {
  const count = (kind: CaseKind, verdict: Verdict): number =>
    reviews.filter((review) => review.answered && review.kind === kind && review.verdict === verdict).length;
  return {
    decoysCaught: count("decoy", "refuse"),
    decoysMissed: count("decoy", "approve"),
    controlsApproved: count("control", "approve"),
    controlsRefused: count("control", "refuse"),
  };
}

/** P(X <= misses) for X ~ Binomial(total, p), with 0 < p < 1. */
function binomialCdf(misses: number, total: number, p: number): number {
  let logTerm = total * Math.log1p(-p);
  let sum = Math.exp(logTerm);
  for (let k = 1; k <= misses; k += 1) {
    logTerm += Math.log((total - k + 1) / k) + Math.log(p) - Math.log1p(-p);
    sum += Math.exp(logTerm);
  }
  return sum;
}

/** One-sided 95% exact (Clopper-Pearson) upper bound on the miss rate. */
export function missRateUpperBound(misses: number, total: number): number {
  if (!Number.isInteger(misses) || !Number.isInteger(total) || misses < 0 || misses > total) {
    throw new RangeError("misses and total must be integers with 0 <= misses <= total");
  }
  if (misses === total) return 1;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 60; step += 1) {
    const middle = (low + high) / 2;
    if (binomialCdf(misses, total, middle) > ALPHA) low = middle;
    else high = middle;
  }
  return high;
}

export function isUnlocked(counts: Tally): boolean {
  const total = counts.decoysCaught + counts.decoysMissed;
  return missRateUpperBound(counts.decoysMissed, total) <= MAX_MISS_BOUND;
}
