import { createHash } from "node:crypto";
import { commitment, type CaseKind, type CommittedCase } from "./inspector.js";
import { FAULT_TYPES, type FaultType } from "./edits.js";
import { isRecord, type JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";

/**
 * What "case.revealed" data must hold for its hash to be rebuilt, with the entry's case id: `kind`, `faultType`
 * (null unless a decoy), `baseSha`, `diff` (from that commit to the file the reviewer judged), `hiddenTests`
 * (empty unless a decoy) and `nonce`. All are optional here, so that a ledger without them is reported and not rejected.
 */
export interface RevealedData {
  readonly kind?: CaseKind;
  readonly faultType?: FaultType | null;
  readonly baseSha?: string;
  readonly diff?: string;
  readonly hiddenTests?: readonly string[];
  readonly nonce?: string;
  readonly hashMatches?: boolean;
}

export interface VerifyCounts {
  readonly entries: number;
  readonly committed: number;
  readonly reviews: number;
  readonly revealed: number;
  /** Revealed cases whose hash was rebuilt and matched. */
  readonly verified: number;
  readonly outsideActions: number;
}

export interface Verification {
  readonly problems: readonly string[];
  readonly counts: VerifyCounts;
}

interface CaseTrail {
  readonly hashes: Set<unknown>;
  committedAt?: number;
  revealedAt?: number;
  readonly reviewedAt: number[];
  readonly reveals: JsonRecord[];
  /** Every review and reveal step, one for each time it was logged. */
  readonly rounds: string[];
  pullRequest: boolean;
}

function trails(entries: readonly LedgerEntry[]): Map<string, CaseTrail> {
  const cases = new Map<string, CaseTrail>();
  entries.forEach(({ step, caseId, data }, index) => {
    if (caseId === null || !step.startsWith("case.")) return;
    const trail = cases.get(caseId) ?? { hashes: new Set(), reviewedAt: [], reveals: [], rounds: [], pullRequest: false };
    cases.set(caseId, trail);
    record(trail, step, isRecord(data) ? data : {}, index);
  });
  return cases;
}

const ROUNDS = new Set(["case.reviewed", "case.reworkReviewed", "case.gateReviewed", "case.revealed"]);

function record(trail: CaseTrail, step: string, data: JsonRecord, index: number): void {
  if (ROUNDS.has(step)) trail.rounds.push(step);
  if (step === "case.committed") {
    trail.committedAt ??= index;
    trail.hashes.add(data["hash"]);
  } else if (step === "case.reviewed") {
    trail.reviewedAt.push(index);
  } else if (step === "case.revealed") {
    trail.revealedAt ??= index;
    trail.reveals.push(data);
  } else if (step === "case.pr") {
    trail.pullRequest = true;
  }
}

function isKind(value: unknown): value is CaseKind {
  return value === "real" || value === "decoy" || value === "control";
}

function isFaultType(value: unknown): value is FaultType | null {
  return value === null || (FAULT_TYPES as readonly unknown[]).includes(value);
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** The committed case and nonce, or the names of the fields that are missing or not usable. */
function rebuild(id: string, data: JsonRecord): { value: CommittedCase; nonce: string } | string[] {
  const { kind, faultType, baseSha, diff, hiddenTests, nonce } = data;
  if (
    isKind(kind) &&
    isFaultType(faultType) &&
    typeof baseSha === "string" &&
    typeof diff === "string" &&
    isTextList(hiddenTests) &&
    typeof nonce === "string"
  ) {
    return { value: { id, kind, faultType, baseSha, diff, hiddenTests }, nonce };
  }
  const usable = {
    kind: isKind(kind),
    faultType: isFaultType(faultType),
    baseSha: typeof baseSha === "string",
    diff: typeof diff === "string",
    hiddenTests: isTextList(hiddenTests),
    nonce: typeof nonce === "string",
  };
  return Object.entries(usable).flatMap(([name, ok]) => (ok ? [] : [name]));
}

/** What is wrong with one reveal, or null when it matches the commitment. */
function revealProblem(id: string, data: JsonRecord, trail: CaseTrail): string | null {
  if (trail.committedAt === undefined) return "revealed without a commitment";
  const rebuilt = rebuild(id, data);
  if (Array.isArray(rebuilt)) return `cannot be checked, case.revealed has no ${rebuilt.join(", ")}`;
  if (!trail.hashes.has(commitment(rebuilt.value, rebuilt.nonce))) return "the revealed case does not match its hash";
  return data["hashMatches"] === false ? "the run recorded a hash mismatch" : null;
}

function orderProblems({ committedAt, revealedAt, reviewedAt }: CaseTrail): string[] {
  const early = reviewedAt.some((index) => committedAt === undefined || index < committedAt);
  const late = reviewedAt.some((index) => revealedAt !== undefined && index > revealedAt);
  return [...(early ? ["reviewed before it was committed"] : []), ...(late ? ["reviewed after it was revealed"] : [])];
}

function caseProblems(id: string, trail: CaseTrail): string[] {
  const reveals = trail.reveals.map((data) => revealProblem(id, data, trail));
  const hidden = trail.reveals.map((data) => data["kind"]).find((kind) => kind === "decoy" || kind === "control");
  const found = [
    ...(trail.hashes.size > 1 ? ["committed with two different hashes"] : []),
    ...orderProblems(trail),
    ...new Set(reveals.filter((problem) => problem !== null)),
    ...(trail.pullRequest && typeof hidden === "string" ? [`a ${hidden} has a pull request`] : []),
  ];
  return found.map((problem) => `case ${id}: ${problem}`);
}

function duplicateRounds(id: string, { rounds }: CaseTrail): string[] {
  const repeated = new Set(rounds.filter((step, index) => rounds.indexOf(step) !== index));
  return [...repeated].map((step) => `case ${id}: more than one ${step}`);
}

/** Issues that failed or that the run ended in the middle of, whose cases may have no review. */
function cutShort(entries: readonly LedgerEntry[]): Set<unknown> {
  const steps = new Set(["issue.failed", "issue.abandoned"]);
  return new Set(entries.flatMap(({ step, data }) => (steps.has(step) && isRecord(data) ? [data["issueKey"]] : [])));
}

/** In a finished run every committed case was reviewed and revealed. */
function missingSteps(id: string, trail: CaseTrail, abandoned: ReadonlySet<unknown>): string[] {
  if (trail.committedAt === undefined) return [];
  if (trail.reveals.length === 0) return [`case ${id}: committed but never revealed`];
  const excused = trail.reveals.some((data) => abandoned.has(data["issueKey"]));
  return trail.reviewedAt.length === 0 && !excused ? [`case ${id}: committed but never reviewed`] : [];
}

function resultKeys(entries: readonly LedgerEntry[]): unknown[] {
  return entries.flatMap(({ step, data }) => (step === "once.result" && isRecord(data) ? [data["key"]] : []));
}

function duplicateResults(keys: readonly unknown[]): string[] {
  const repeated = new Set(keys.filter((key, index) => keys.indexOf(key) !== index));
  return [...repeated].map((key) => `outside action "${String(key)}" has two results`);
}

function timeProblems(entries: readonly LedgerEntry[]): string[] {
  let latest = Number.NEGATIVE_INFINITY;
  return entries.flatMap(({ step, time }, index) => {
    const at = Date.parse(time);
    const where = `entry ${index + 1} (${step})`;
    if (Number.isNaN(at)) return [`${where}: time is not readable`];
    if (at < latest) return [`${where}: time goes backwards`];
    latest = at;
    return [];
  });
}

function seedProblem(seed: unknown, committed: unknown): string | null {
  if (typeof committed !== "string") return "the seed cannot be checked, run.start has no SHA-256 of it";
  if (typeof seed !== "string") return "run.stopped has no seed";
  const digest = createHash("sha256").update(seed).digest("hex");
  return digest === committed ? null : "the seed in run.stopped does not match the SHA-256 in run.start";
}

/** A run that has not stopped has not published its seed, so there is nothing to check yet. */
function seedProblems(entries: readonly LedgerEntry[]): string[] {
  const dataOf = (name: string): JsonRecord[] =>
    entries.flatMap(({ step, data }) => (step === name ? [isRecord(data) ? data : {}] : []));
  const committed = dataOf("run.start")[0]?.["seedSha256"];
  const found = dataOf("run.stopped").map((data) => seedProblem(data["seed"], committed));
  return [...new Set(found.filter((problem) => problem !== null))];
}

/** Checks a ledger offline: the seed, commitments, the order of review, outside actions, pull requests and time. */
export function verifyLedger(
  entries: readonly LedgerEntry[],
  finished = entries.some((entry) => entry.step === "run.stopped"),
): Verification {
  const abandoned = cutShort(entries);
  const cases = [...trails(entries)];
  const keys = resultKeys(entries);
  const revealed = cases.filter(([, trail]) => trail.reveals.length > 0);
  const verified = revealed.filter(([id, trail]) => trail.reveals.every((data) => revealProblem(id, data, trail) === null));
  return {
    problems: [
      ...seedProblems(entries),
      ...cases.flatMap(([id, trail]) => caseProblems(id, trail)),
      ...cases.flatMap(([id, trail]) => duplicateRounds(id, trail)),
      ...(finished ? cases.flatMap(([id, trail]) => missingSteps(id, trail, abandoned)) : []),
      ...duplicateResults(keys),
      ...timeProblems(entries),
    ],
    counts: {
      entries: entries.length,
      committed: cases.filter(([, trail]) => trail.committedAt !== undefined).length,
      reviews: cases.reduce((all, [, trail]) => all + trail.reviewedAt.length, 0),
      revealed: revealed.length,
      verified: verified.length,
      outsideActions: keys.length,
    },
  };
}
