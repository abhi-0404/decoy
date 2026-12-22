import { createHash } from "node:crypto";
import { changedLines } from "./diff.js";
import { applyEdit, findFaults, findHarmlessEdits, hasSyntaxErrors, type Edit, type FaultType } from "./edits.js";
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
  readonly source: string;
  readonly faultType: FaultType | null;
}

function candidates<T extends Edit>(found: readonly T[], seed: string): T[] {
  return shuffle(found, seededRandom(seed));
}

/** A broken baseline would make every fault look caught, so it stops the inspector. */
async function requirePassingFix(fix: Fix, runTests: TestRunner): Promise<void> {
  const baseline = await runTests(fix.after, []);
  if (!baseline.passed) throw new Error("the fix does not pass the full tests");
}

/** Returns null when no fault on a changed line makes a test fail. */
export async function makeDecoy(fix: Fix, deps: InspectorDeps): Promise<Decoy | null> {
  await requirePassingFix(fix, deps.runTests);
  const faults = findFaults(fix.after, changedLines(fix.before, fix.after), fix.file);
  for (const fault of candidates(faults, deps.seed)) {
    const source = applyEdit(fix.after, fault);
    if (hasSyntaxErrors(source, fix.file)) continue;
    const result = await deps.runTests(source, []);
    // A crash with no failing test file proves nothing and leaves nothing to hide.
    if (result.passed || result.failingFiles.length === 0) continue;
    return { source, faultType: fault.type, line: fault.line, hiddenTests: [...result.failingFiles].sort() };
  }
  return null;
}

/** Returns null when the fix has no line that can be edited without changing behavior. */
export async function makeControl(fix: Fix, deps: InspectorDeps): Promise<Control | null> {
  await requirePassingFix(fix, deps.runTests);
  const edits = findHarmlessEdits(fix.after, changedLines(fix.before, fix.after), fix.file);
  for (const change of candidates(edits, deps.seed)) {
    const source = applyEdit(fix.after, change);
    if (hasSyntaxErrors(source, fix.file)) continue;
    const result = await deps.runTests(source, []);
    if (result.passed) return { source, line: change.line };
  }
  return null;
}

/** SHA-256 over the case and a secret nonce, published before the review and checked at reveal. */
export function commitment(value: CommittedCase, nonce: string): string {
  // A fixed field order in an array gives one encoding per case.
  const encoded = JSON.stringify([value.id, value.kind, value.faultType, value.source, nonce]);
  return createHash("sha256").update(encoded).digest("hex");
}
