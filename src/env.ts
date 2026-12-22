import type { ModelProvider } from "@future-agi/omega-core";
import type { Config } from "./config.js";
import type { GitHub } from "./github.js";
import type { Ledger } from "./ledger.js";
import type { SonarClient } from "./sonar.js";
import type { Clock } from "./system.js";
import type { TestRunner } from "./testrun.js";
import type { TirionResult, TirionTask } from "./tirion.js";
import type { TypeCheck } from "./typecheck.js";

/** Everything outside this program. The plug test replaces each with a fake. */
export interface Adapters {
  readonly github: GitHub;
  readonly sonar: SonarClient;
  readonly fix: (task: TirionTask) => Promise<TirionResult>;
  readonly model: ModelProvider;
  /** Tests for a changed `file`, run in a throwaway copy of the checkout in `dir`. */
  readonly testRunner: (dir: string, file: string) => TestRunner;
  /** The compiler for a changed `file`. Without it no case is type checked. */
  readonly typeCheck?: (dir: string, file: string) => TypeCheck;
}

export interface Environment {
  readonly config: Config;
  readonly adapters: Adapters;
  readonly ledger: Ledger;
  readonly runDir: string;
  readonly seed: string;
  readonly clock: Clock;
  /** Rejects with InterruptedError when the process is asked to stop. */
  readonly sleep: (ms: number) => Promise<void>;
  readonly signal?: AbortSignal;
  /** Why no more may be spent, or null. */
  readonly limitReached: () => string | null;
  /** What is left of the time limit. */
  readonly timeLeftMs?: () => number;
  /** Test seam: called around each step's work and save. */
  readonly hook?: (issueKey: string, step: string, phase: "start" | "unsaved" | "saved") => void;
}

export class InterruptedError extends Error {
  override readonly name = "InterruptedError";
  constructor() {
    super("interrupted");
  }
}

export class LimitError extends Error {
  override readonly name = "LimitError";
}

export function throwIfStopping(env: { readonly signal?: AbortSignal }): void {
  if (env.signal?.aborted === true) throw new InterruptedError();
}
