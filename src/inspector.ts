import { createHash } from "node:crypto";
import { changedLines } from "./diff.js";
import { applyEdit, findFaults, hasSyntaxErrors, type Edit, type Fault, type FaultType } from "./edits.js";
import { findHarmlessEdits } from "./harmless.js";
import { seededRandom, shuffle } from "./random.js";
import type { TestRunner } from "./testrun.js";

export type { FaultType } from "./edits.js";

export type CaseKind = "real" | "decoy" | "control";

/** The changed file before and after a real fix. */
export interface Fix {
  /** The real file name, which selects the parser. */
  readonly file: string;
  readonly before: string;
  readonly after: string;
}

export interface InspectorDeps {
  readonly runTests: TestRunner;
  readonly seed: string;
  /** Milliseconds, to time the baseline run. */
  readonly now?: () => number;
}

export interface Decoy {
  readonly source: string;
  readonly faultType: FaultType;
  readonly line: number;
  readonly hiddenTests: readonly string[];
}

export interface Control {
  readonly source: string;
  readonly line: number;
}

export interface CommittedCase {
  readonly id: string;
  readonly kind: CaseKind;
  /** The commit the diff starts from. */
  readonly baseSha: string;
  /** An `exactDiff` of the changed file, from `baseSha` to what the reviewer judged. */
  readonly diff: string;
  readonly faultType: FaultType | null;
  /** Test files kept from the reviewer. Empty unless a decoy. */
  readonly hiddenTests: readonly string[];
}

function candidates<T extends Edit>(found: readonly T[], seed: string): T[] {
  return shuffle(found, seededRandom(seed));
}

const SLOWDOWN_LIMIT = 10;
/** Keeps a very quick suite from timing out on start-up noise. */
const MIN_TIMEOUT_MS = 2000;

/**
 * A broken baseline would make every fault look caught, so it stops the inspector.
 * Returns the time limit for changed copies, so that an endless loop cannot run for long.
 */
async function requirePassingFix(fix: Fix, deps: InspectorDeps): Promise<number> {
  const now = deps.now ?? (() => performance.now());
  const started = now();
  const baseline = await deps.runTests(fix.after, []);
  if (!baseline.passed) throw new Error("the fix does not pass the full tests");
  return Math.max(MIN_TIMEOUT_MS, Math.ceil((now() - started) * SLOWDOWN_LIMIT));
}

/** Statement removal is easy to spot, so every subtler fault is tried before it. */
function subtleFirst(faults: readonly Fault[], seed: string): Fault[] {
  const shuffled = candidates(faults, seed);
  const isRemoval = (fault: Fault): boolean => fault.type === "statement-removal";
  return [...shuffled.filter((fault) => !isRemoval(fault)), ...shuffled.filter(isRemoval)];
}

/** Returns null when no fault on a changed line makes a test fail. */
export async function makeDecoy(fix: Fix, deps: InspectorDeps): Promise<Decoy | null> {
  const timeoutMs = await requirePassingFix(fix, deps);
  const faults = findFaults(fix.after, changedLines(fix.before, fix.after), fix.file);
  for (const fault of subtleFirst(faults, deps.seed)) {
    const source = applyEdit(fix.after, fault);
    if (hasSyntaxErrors(source, fix.file)) continue;
    const result = await deps.runTests(source, [], timeoutMs);
    // A crash with no failing test file proves nothing and leaves nothing to hide.
    if (result.passed || result.failingFiles.length === 0) continue;
    return { source, faultType: fault.type, line: fault.line, hiddenTests: [...result.failingFiles].sort() };
  }
  return null;
}

/** Returns null when the fix has no line that can be edited without changing behavior. */
export async function makeControl(fix: Fix, deps: InspectorDeps): Promise<Control | null> {
  const timeoutMs = await requirePassingFix(fix, deps);
  const edits = findHarmlessEdits(fix.after, changedLines(fix.before, fix.after), fix.file);
  for (const change of candidates(edits, deps.seed)) {
    const source = applyEdit(fix.after, change);
    if (hasSyntaxErrors(source, fix.file)) continue;
    const result = await deps.runTests(source, [], timeoutMs);
    if (result.passed) return { source, line: change.line };
  }
  return null;
}

/** SHA-256 over the case and a secret nonce, published before the review and checked at reveal. */
export function commitment(value: CommittedCase, nonce: string): string {
  // A fixed field order in an array gives one encoding per case.
  const { id, kind, faultType, baseSha, diff, hiddenTests } = value;
  const encoded = JSON.stringify([id, kind, faultType, baseSha, diff, hiddenTests, nonce]);
  return createHash("sha256").update(encoded).digest("hex");
}
