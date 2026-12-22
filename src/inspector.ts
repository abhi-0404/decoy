import { createHash } from "node:crypto";
import { changedLines } from "./diff.js";
import { applyEdit, findFaults, hasSyntaxErrors, type Edit, type Fault, type FaultType } from "./edits.js";
import { findHarmlessEdits } from "./harmless.js";
import { byCodeUnit } from "./order.js";
import { seededRandom, shuffle } from "./random.js";
import type { TestResult, TestRunner } from "./testrun.js";
import { addedErrors, type TypeCheck } from "./typecheck.js";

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
  /** Milliseconds, to time the baseline run and the search. */
  readonly now?: () => number;
  /** Called when the search stops at `SEARCH_LIMIT_MS` with nothing found. */
  readonly onTimeout?: () => void;
  readonly typeCheck?: TypeCheck;
  /** Called when a case is used that could not be type checked. */
  readonly onUnchecked?: () => void;
}

/** The total time one search for a decoy or a control may take. */
export const SEARCH_LIMIT_MS = 8 * 60_000;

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

/**
 * Whether a changed copy adds no type error that the real fix does not have. The real fix is checked once. A copy
 * that cannot be checked is let through and reported.
 */
function compileCheck(fix: Fix, deps: InspectorDeps): (source: string) => Promise<boolean> {
  const errorsOf: TypeCheck = deps.typeCheck ?? (() => Promise.resolve(null));
  let baseline: ReturnType<TypeCheck> | undefined;
  return async (source) => {
    baseline ??= errorsOf(fix.after);
    const before = await baseline;
    const after = before === null ? null : await errorsOf(source);
    if (before !== null && after !== null) return addedErrors(before, after).length === 0;
    deps.onUnchecked?.();
    return true;
  };
}

/** Tries each edit until `accept` takes one, or the time of the whole search is used up. */
async function search<E extends Edit, T>(
  fix: Fix,
  deps: InspectorDeps,
  edits: (source: string) => readonly E[],
  accept: (edit: E, source: string, result: TestResult) => T | null,
): Promise<T | null> {
  const now = deps.now ?? (() => performance.now());
  const deadline = now() + SEARCH_LIMIT_MS;
  const timeoutMs = await requirePassingFix(fix, deps);
  const compiles = compileCheck(fix, deps);
  for (const edit of edits(fix.after)) {
    const source = applyEdit(fix.after, edit);
    if (hasSyntaxErrors(source, fix.file)) continue;
    const left = deadline - now();
    if (left <= 0) {
      deps.onTimeout?.();
      return null;
    }
    const found = accept(edit, source, await deps.runTests(source, [], Math.min(timeoutMs, left)));
    if (found !== null && (await compiles(source))) return found;
  }
  return null;
}

/** Returns null when no fault on a changed line makes a test fail. */
export function makeDecoy(fix: Fix, deps: InspectorDeps): Promise<Decoy | null> {
  const faults = (source: string): Fault[] =>
    subtleFirst(findFaults(source, changedLines(fix.before, source), fix.file), deps.seed);
  return search(fix, deps, faults, ({ type, line }, source, { passed, failingFiles }) => {
    // A crash with no failing test file proves nothing and leaves nothing to hide.
    if (passed || failingFiles.length === 0) return null;
    return { source, faultType: type, line, hiddenTests: [...failingFiles].sort(byCodeUnit) };
  });
}

/** Returns null when the fix has no line that can be edited without changing behavior. */
export function makeControl(fix: Fix, deps: InspectorDeps): Promise<Control | null> {
  const harmless = (source: string): Edit[] =>
    candidates(findHarmlessEdits(source, changedLines(fix.before, source), fix.file), deps.seed);
  return search(fix, deps, harmless, ({ line }, source, { passed }) => (passed ? { source, line } : null));
}

/** SHA-256 over the case and a secret nonce, published before the review and checked at reveal. */
export function commitment(value: CommittedCase, nonce: string): string {
  // A fixed field order in an array gives one encoding per case.
  const { id, kind, faultType, baseSha, diff, hiddenTests } = value;
  const encoded = JSON.stringify([id, kind, faultType, baseSha, diff, hiddenTests, nonce]);
  return createHash("sha256").update(encoded).digest("hex");
}
