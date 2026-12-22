import {
  createOmega,
  defineWorkflow,
  FileOmegaDurableTaskJournalStore,
  tool,
  toolStep,
  type AgentWorkflowCheckpoint,
} from "@future-agi/omega-core";
import { basename, join } from "node:path";
import { throwIfStopping, type Environment } from "./env.js";
import { isRecord } from "./json.js";
import type { SonarIssue } from "./sonar.js";
import type { IssueState } from "./state.js";
import type { StepContext } from "./step-context.js";
import { commit, control, decoy, reveal, review } from "./steps-cases.js";
import { fix, prepare, scout } from "./steps-fix.js";
import { comment, gate, gateFix, gatePush, publish, regate } from "./steps-publish.js";
import { gateReview, rework, reworkReview } from "./steps-rework.js";
import { readJson, writeJson } from "./store.js";
import { removeWorktrees } from "./worktree.js";

type Step = (context: StepContext) => Promise<IssueState>;

const STEPS: readonly (readonly [string, Step])[] = [
  ["prepare", prepare],
  ["scout", scout],
  ["fix", fix],
  ["decoy", decoy],
  ["control", control],
  ["commit", commit],
  ["review-1", review(1)],
  ["review-2", review(2)],
  ["review-3", review(3)],
  // Revealed as soon as the blind reviews are over: what follows concerns the real fix only.
  ["reveal", reveal],
  ["rework", rework],
  ["rework-review", reworkReview],
  ["publish", publish],
  ["gate", gate],
  ["gate-fix", gateFix],
  ["gate-review", gateReview],
  ["gate-push", gatePush],
  ["regate", regate],
  ["comment", comment],
];

export const STEP_NAMES: readonly string[] = STEPS.map(([name]) => name);

export function issueDir(runDir: string, issueKey: string): string {
  return join(runDir, "issues", issueKey.replace(/[^\w-]+/g, "-"));
}

function stepFile(dir: string, name: string): string {
  return join(dir, "steps", `${name}.json`);
}

function loadState(dir: string): IssueState {
  const saved = STEP_NAMES.map((name) => readJson(stepFile(dir, name)));
  return Object.assign({}, ...saved.filter(isRecord)) as IssueState;
}

/** A step whose result is saved is finished and never runs again, whatever the checkpoint says. */
async function executeStep(env: Environment, issue: SonarIssue, name: string, step: Step): Promise<void> {
  const dir = issueDir(env.runDir, issue.key);
  if (readJson(stepFile(dir, name)) !== undefined) return;
  throwIfStopping(env);
  env.hook?.(issue.key, name, "start");
  const result = await step({ env, issue, worktrees: join(dir, "worktrees"), state: loadState(dir) });
  env.hook?.(issue.key, name, "unsaved");
  writeJson(stepFile(dir, name), result);
  env.hook?.(issue.key, name, "saved");
}

/** Omega hides a tool's error from the run result, so it is kept in `failures`. */
function buildWorkflow(env: Environment, issue: SonarIssue, failures: unknown[]) {
  const steps = STEPS.map(([name, step]) =>
    toolStep(
      name,
      tool({
        name,
        description: `Night fix step ${name}`,
        inputSchema: { type: "object" },
        annotations: { idempotent: true, approval: { mode: "never" } },
        execute: async () => {
          try {
            await executeStep(env, issue, name, step);
          } catch (error) {
            failures.push(error);
            throw error;
          }
          return { step: name };
        },
      }),
    ),
  );
  return defineWorkflow({ name: "night-fix-issue", steps });
}

/**
 * Omega's own record of tool steps, so a resume replays a finished one. Every step is idempotent, so Omega runs an
 * unfinished one again, and the step files still decide what is done.
 */
function toolJournal(env: Environment, issueKey: string, dir: string) {
  const store = new FileOmegaDurableTaskJournalStore(join(dir, "tool-journal.json"));
  return { store, runId: `${basename(env.runDir)}:${issueKey}` };
}

/** Runs one issue from its checkpoint, or from the start. */
export async function runIssue(env: Environment, issue: SonarIssue): Promise<void> {
  const dir = issueDir(env.runDir, issue.key);
  const checkpointFile = join(dir, "checkpoint.json");
  const failures: unknown[] = [];
  const workflow = buildWorkflow(env, issue, failures);
  const app = createOmega({ journal: toolJournal(env, issue.key, dir) });
  const input = { issueKey: issue.key };
  const checkpoint = readJson(checkpointFile) as AgentWorkflowCheckpoint | undefined;
  const options = {
    onEvent: (event: { readonly kind: string; readonly checkpoint?: AgentWorkflowCheckpoint }): void => {
      if (event.kind === "workflow.checkpointed") writeJson(checkpointFile, event.checkpoint);
    },
  };
  const result =
    checkpoint === undefined
      ? await app.runWorkflow(workflow, input, options)
      : await app.resumeWorkflow(workflow, input, { ...options, checkpoint });
  if (result.status !== "succeeded") throw failures[0] ?? new Error(`the workflow ended ${result.status}`);
  await removeWorktrees(env.config.repoDir, join(dir, "worktrees"));
}

/** After a failure, cases that were already reviewed are still revealed and counted. */
export async function revealAbandoned(env: Environment, issue: SonarIssue): Promise<void> {
  const dir = issueDir(env.runDir, issue.key);
  try {
    if (readJson(stepFile(dir, "reveal")) === undefined) await reveal({ env, issue, state: loadState(dir) });
  } finally {
    await removeWorktrees(env.config.repoDir, join(dir, "worktrees"));
  }
}
