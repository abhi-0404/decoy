import { join } from "node:path";
import { isRecord, textOf } from "./json.js";
import { selectIssues } from "./queue.js";
import type { Run } from "./run-setup.js";
import type { SonarIssue } from "./sonar.js";
import { readJson, writeJson } from "./store.js";
import { patiently, pause } from "./waiting.js";

const RECHECK_MS = 10 * 60_000;
export const HANDLED = ["issue.done", "issue.failed", "issue.skipped"] as const;

/** The issue keys of the entries with one of these steps. */
export function issueKeys(run: Run, ...steps: string[]): Set<string> {
  const keys = run.env.ledger
    .entries()
    .flatMap(({ step, data }) => (steps.includes(step) && isRecord(data) ? [textOf(data["issueKey"])] : []));
  return new Set(keys);
}

function queueFile(run: Run): string {
  return join(run.env.runDir, "queue.json");
}

export function savedQueue(run: Run): SonarIssue[] | undefined {
  const saved = readJson(queueFile(run));
  return Array.isArray(saved) ? (saved as SonarIssue[]) : undefined;
}

async function listEligible(run: Run): Promise<SonarIssue[]> {
  const { env } = run;
  const listed = await patiently(env, () => env.adapters.sonar.listIssues());
  return selectIssues(listed, env.config.allowedRules, env.config.excludePaths);
}

/** The queue is saved, so a restart works through the same list. */
export async function loadQueue(run: Run): Promise<SonarIssue[]> {
  const queue = savedQueue(run) ?? (await listEligible(run));
  writeJson(queueFile(run), queue);
  const handled = issueKeys(run, ...HANDLED);
  const eligible = queue.filter((issue) => !handled.has(issue.key)).length;
  run.env.ledger.append("queue.counted", null, { eligible });
  run.options.log?.(`${eligible} eligible issues`);
  return queue;
}

/** How long the night still has to look for new issues, or 0. */
function idleTimeLeft({ env, options, startedAt }: Run): number {
  if (options.mode !== "night" || options.issueKey !== undefined || env.limitReached() !== null) return 0;
  return Math.max(0, startedAt + env.config.minHours * 3_600_000 - env.clock().getTime());
}

/** The queue with whatever opened since, after a wait. Null when the night has been long enough. */
export async function refillQueue(run: Run, queue: readonly SonarIssue[]): Promise<SonarIssue[] | null> {
  const left = idleTimeLeft(run);
  if (left === 0) return null;
  const { env, options } = run;
  const wait = Math.min(RECHECK_MS, left, env.timeLeftMs?.() ?? left);
  env.ledger.append("queue.waiting", null, { delayMs: wait });
  await pause(env, wait);
  if (env.limitReached() !== null) return null;
  const known = new Set(queue.map((issue) => issue.key));
  const found = (await listEligible(run)).filter((issue) => !known.has(issue.key));
  env.ledger.append("queue.rechecked", null, { found: found.length });
  options.log?.(`looked for new issues and found ${found.length}`);
  const next = [...queue, ...found];
  writeJson(queueFile(run), next);
  return next;
}
