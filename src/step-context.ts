import type { Environment } from "./env.js";
import type { SonarIssue } from "./sonar.js";
import type { IssueState } from "./state.js";
import { freshWorktree } from "./worktree.js";

export interface StepContext {
  readonly env: Environment;
  readonly issue: SonarIssue;
  /** Holds this issue's checkouts. Each use takes a new path in it. */
  readonly worktrees: string;
  readonly state: IssueState;
}

/** A clean checkout of `sha` that nothing else has ever written to. */
export function checkout(context: StepContext, sha: string): Promise<string> {
  return freshWorktree(context.env.config.repoDir, context.worktrees, sha);
}
