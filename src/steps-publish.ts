import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { handoff, park } from "./agent-log.js";
import { changeHash, isDuplicate, markDuplicate } from "./changes.js";
import { exactDiff, lineCounts } from "./diff.js";
import { attemptFix, factsOf, issuePrompt, type RunFacts } from "./fixer.js";
import { waitForGate } from "./gate.js";
import type { PullRequest } from "./github.js";
import { textOf } from "./json.js";
import type { Ledger } from "./ledger.js";
import { pullBody } from "./pr-body.js";
import { collectCases, entriesOf, trustCounts } from "./report-cases.js";
import type { GateResult } from "./sonar.js";
import { approvedSource, realReview, type IssueState, type Pushed, type TimedGate } from "./state.js";
import { checkout, type StepContext } from "./step-context.js";
import { branchName, commitFix, git, treeOf } from "./worktree.js";

interface Push {
  readonly key: string;
  readonly parent: string;
  readonly source: string;
  readonly message: string;
}

/** The time of the first attempt to push, which any analysis of the commit must be later than. */
function intentTime(context: StepContext, key: string): string {
  const wanted = JSON.stringify({ key });
  const intent = context.env.ledger
    .entries()
    .find((entry) => entry.step === "once.intent" && JSON.stringify(entry.data) === wanted);
  return intent?.time ?? context.env.clock().toISOString();
}

/** Builds the commit again from its parent, then pushes it unless the branch already holds the same tree. */
async function commitAndPush(context: StepContext, push: Push): Promise<Pushed> {
  const { env, issue } = context;
  const { github } = env.adapters;
  const branch = branchName(issue.key);
  const dir = await checkout(context, push.parent);
  await writeFile(join(dir, issue.file), push.source);
  const local = await commitFix(dir, {
    kind: "real",
    file: issue.file,
    message: push.message,
    author: env.config.commitAuthor,
  });
  const tree = await treeOf(dir, local);
  const head = await env.ledger.once(
    push.key,
    async () => {
      const remote = await github.fetchBranch(dir, branch);
      return remote !== null && (await treeOf(dir, remote)) === tree ? remote : undefined;
    },
    async () => {
      await github.pushBranch(dir, branch);
      return (await git(dir, ["rev-parse", "HEAD"])).trim();
    },
  );
  return { head, pushedAt: intentTime(context, push.key) };
}

function realCaseId(state: IssueState): string | null {
  return state.ids?.real.id ?? null;
}

/** The run behind the approved source, and why it was approved. */
function publishedRun(state: IssueState): { run: RunFacts; reason: string; refusal?: string } {
  const review = realReview(state);
  if (review?.verdict === "approve") return { run: state.fix ?? {}, reason: review.reason };
  const reason = state.reworkReview?.reason ?? "";
  return { run: state.rework ?? {}, reason, refusal: review?.reason ?? "" };
}

function bodyOf({ env, issue, state }: StepContext): string {
  const entries = env.ledger.entries();
  const trust = trustCounts(entries, collectCases(entries));
  const keep = state.scout?.keep ?? "";
  return env.ledger.redacted(pullBody({ issue, keep, ...publishedRun(state), trust }));
}

/** What the report says about a pushed file: its size against the base, and any warning. */
function pushedFacts(
  { issue, state }: StepContext,
  source: string,
  run: RunFacts,
): { added: number; removed: number; change: string; warning?: string } {
  const before = state.fix?.before ?? "";
  const change = changeHash(issue.file, state.baseSha as string, exactDiff(before, source));
  const counts = { ...lineCounts(before, source), change };
  return run.warning === undefined ? counts : { ...counts, warning: run.warning };
}

function openOnce(context: StepContext): Promise<{ number: number; url: string }> {
  const { env, issue } = context;
  const { github } = env.adapters;
  const branch = branchName(issue.key);
  const plain = ({ number, url }: PullRequest): { number: number; url: string } => ({ number, url });
  return env.ledger.once(
    `pr:${branch}`,
    async () => {
      const found = await github.findPullRequest(branch);
      return found === null ? undefined : plain(found);
    },
    async () =>
      plain(
        await github.openPullRequest({
          kind: "real",
          branch,
          base: env.config.baseBranch,
          title: `Fix ${issue.rule} in ${issue.file}`,
          body: bodyOf(context),
        }),
      ),
  );
}

/** Whether a push or a pull request of this issue has been started, finished or not. */
function publishStarted({ env, issue }: StepContext): boolean {
  const branch = branchName(issue.key);
  const keys = new Set([`push:${branch}`, `pr:${branch}`]);
  const logged = entriesOf(env.ledger.entries(), "once.intent", "once.result");
  return logged.some(({ data }) => keys.has(textOf(data["key"])));
}

/** True when an earlier pull request has this change. A publish that has started is finished all the same. */
function repeatsPull(context: StepContext, source: string): boolean {
  const { env, issue, state } = context;
  if (publishStarted(context)) return false;
  if (isDuplicate(env.ledger.entries(), issue.key)) return true;
  const { change } = pushedFacts(context, source, publishedRun(state).run);
  return markDuplicate(env.ledger, issue.key, change);
}

export async function publish(context: StepContext): Promise<IssueState> {
  const { env, issue, state } = context;
  const source = approvedSource(state);
  if (source === null || repeatsPull(context, source)) return { published: null };
  const pushed = await commitAndPush(context, {
    key: `push:${branchName(issue.key)}`,
    parent: state.baseSha as string,
    source,
    message: `Fix ${issue.rule} in ${issue.file}`,
  });
  const pr = await openOnce(context);
  const facts = pushedFacts(context, source, publishedRun(state).run);
  env.ledger.append("case.pr", realCaseId(state), { url: pr.url, number: pr.number, ...facts });
  handoff(env.ledger, "Skeptic", "human", { issueKey: issue.key }, `approved, pull request ${pr.url} to merge`);
  return { published: { ...pushed, ...pr } };
}

async function checkGate(context: StepContext, step: string, pr: number, pushed: Pushed): Promise<TimedGate> {
  const answer = await waitForGate(context.env, pr, pushed);
  const durationMs = Math.max(0, context.env.clock().getTime() - Date.parse(pushed.pushedAt));
  const result = { ...answer, durationMs };
  context.env.ledger.append(step, realCaseId(context.state), {
    status: result.status,
    durationMs,
    failedConditions: result.failedConditions.map((condition) => ({ ...condition })),
  });
  return result;
}

export async function gate(context: StepContext): Promise<IssueState> {
  const { published } = context.state;
  if (!published) return { gate: null };
  const result = await checkGate(context, "case.gate", published.number, published);
  // ERROR gets one more try. NONE means the gate gave no answer, which only a human can settle.
  if (result.status === "NONE") park(context.env.ledger, context.issue, "the quality gate gave no result");
  return { gate: result };
}

function gatePrompt(context: StepContext, result: GateResult): string {
  const conditions = result.failedConditions.map(
    (item) => `- ${item.metric}: actual ${item.actual}, fails when ${item.comparator} ${item.threshold}`,
  );
  return [
    issuePrompt(context.issue, context.state.scout),
    "",
    "The fix is already committed, but the SonarQube quality gate failed with these conditions:",
    ...(conditions.length === 0 ? ["- the server listed no conditions"] : conditions),
    "Change the file so that the gate passes.",
  ].join("\n");
}

/** One try only. A limit or a second failure leaves the pull request for a human. */
export async function gateFix(context: StepContext): Promise<IssueState> {
  const { env, issue, worktrees, state } = context;
  const { published, gate: result } = state;
  if (!published || result?.status !== "ERROR") return { gateFix: null };
  const limit = env.limitReached();
  if (limit !== null) {
    park(env.ledger, issue, `the quality gate failed and there was no second try at the ${limit}`);
    return { gateFix: null };
  }
  const request = { issue, folder: worktrees, sha: published.head, prompt: gatePrompt(context, result) };
  const attempt = await attemptFix(env, request);
  const { after, reason, costUsd, durationMs } = attempt;
  env.ledger.append("case.gateFix", realCaseId(state), { accepted: after !== null, reason, costUsd, durationMs });
  if (after === null) park(env.ledger, issue, `the quality gate failed and the second try too: ${reason}`);
  return { gateFix: after === null ? null : { ...factsOf(attempt), after } };
}

export async function gatePush(context: StepContext): Promise<IssueState> {
  const { issue, state } = context;
  if (!state.published || !state.gateFix || state.gateReview?.approved !== true) return { gatePush: null };
  const pushed = await commitAndPush(context, {
    key: `push:${branchName(issue.key)}:gate-fix`,
    parent: state.published.head,
    source: state.gateFix.after,
    message: `Address the quality gate for ${issue.rule}`,
  });
  const facts = pushedFacts(context, state.gateFix.after, state.gateFix);
  context.env.ledger.append("case.gatePushed", realCaseId(state), facts);
  return { gatePush: pushed };
}

export async function regate(context: StepContext): Promise<IssueState> {
  const { published, gatePush: pushed } = context.state;
  if (!published || !pushed) return { regate: null };
  const result = await checkGate(context, "case.regate", published.number, pushed);
  if (result.status !== "OK") park(context.env.ledger, context.issue, `the quality gate ended ${result.status}`);
  return { regate: result };
}

function took(ms: number | undefined): string {
  if (ms === undefined) return "";
  return ms < 60_000 ? ` (took ${Math.round(ms / 1000)} s)` : ` (took ${(ms / 60_000).toFixed(1)} min)`;
}

function gateComment(state: IssueState): string {
  const first = `Quality gate: ${state.gate?.status ?? "NONE"}${took(state.gate?.durationMs)}`;
  if (state.regate) return `${first}, then ${state.regate.status}${took(state.regate.durationMs)} after one more change.`;
  if (state.gateReview?.approved === false) return `${first}. A further change was refused in review and not pushed.`;
  return `${first}.`;
}

/** The head of the chain, logged and then sent where the owner of this machine cannot rewrite it unseen. */
function anchor(ledger: Ledger, pr: number): string {
  const { entry, head } = ledger.head();
  ledger.append("ledger.anchor", null, { pr, entry, head });
  return `Ledger entry ${entry}. Ledger head: ${head}`;
}

export async function comment(context: StepContext): Promise<IssueState> {
  const { env, issue, state } = context;
  const { published } = state;
  if (!published) return {};
  const marker = `<!-- ${branchName(issue.key)} -->`;
  const body = `${marker}\n${gateComment(state)} A human reviews and merges.`;
  await env.ledger.once(
    `comment:${branchName(issue.key)}`,
    async () => (await env.adapters.github.findComment(published.number, marker)) ?? undefined,
    () => env.adapters.github.comment(published.number, `${body}\n\n${anchor(env.ledger, published.number)}`),
  );
  return {};
}
