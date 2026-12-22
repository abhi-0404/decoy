import type { Environment } from "./env.js";
import type { SonarIssue } from "./sonar.js";
import type { IssueState } from "./state.js";

export interface StepContext {
  readonly env: Environment;
  readonly issue: SonarIssue;
  /** This issue's checkout. Each step that uses it resets it first. */
  readonly worktree: string;
  readonly state: IssueState;
}
