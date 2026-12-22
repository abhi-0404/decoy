import { handoff } from "./agent-log.js";
import { formatDiff } from "./diff.js";
import { commitment, makeControl, makeDecoy, type CaseKind, type Fix, type InspectorDeps } from "./inspector.js";
import { isRecord } from "./json.js";
import { judge } from "./judge.js";
import { seededRandom, shuffle } from "./random.js";
import type { CaseState, Identity, IssueState } from "./state.js";
import { checkout, type StepContext } from "./step-context.js";

function realFix(context: StepContext): Fix {
  const { before, after } = context.state.fix as NonNullable<IssueState["fix"]>;
  return { file: context.issue.file, before, after };
}

async function inspectorDeps(context: StepContext, kind: CaseKind): Promise<InspectorDeps> {
  const { env, issue, state } = context;
  const dir = await checkout(context, state.baseSha as string);
  return { runTests: env.adapters.testRunner(dir, issue.file), seed: `${env.seed}:${issue.key}:${kind}` };
}

function note(context: StepContext, text: string): void {
  context.env.ledger.append("issue.note", null, { issueKey: context.issue.key, note: text });
}

export async function decoy(context: StepContext): Promise<IssueState> {
  if (context.state.fix?.ok !== true) return { decoy: null };
  const made = await makeDecoy(realFix(context), await inspectorDeps(context, "decoy"));
  if (made === null) note(context, "no decoy: no fault on a changed line was caught by a test");
  return { decoy: made };
}

export async function control(context: StepContext): Promise<IssueState> {
  if (context.state.fix?.ok !== true) return { control: null };
  const made = await makeControl(realFix(context), await inspectorDeps(context, "control"));
  if (made === null) note(context, "no control: no harmless edit on a changed line");
  return { control: made };
}

/**
 * The hidden tests are part of the nonce, so the committed hash covers them as well: the revealed nonce is the
 * JSON of [random salt, hidden tests], and the hash is still commitment(case, nonce).
 */
function toCase(
  identity: Identity,
  kind: CaseKind,
  source: string,
  faultType: CaseState["faultType"],
  hiddenTests: readonly string[] = [],
): CaseState {
  const nonce = JSON.stringify([identity.nonce, hiddenTests]);
  return { id: identity.id, kind, source, faultType, hiddenTests, nonce };
}

function buildCases(state: IssueState): CaseState[] {
  const { ids, fix, decoy: broken, control: harmless } = state;
  if (ids === undefined || fix?.ok !== true) return [];
  const cases = [toCase(ids.real, "real", fix.after, null)];
  if (broken) cases.push(toCase(ids.decoy, "decoy", broken.source, broken.faultType, broken.hiddenTests));
  if (harmless) cases.push(toCase(ids.control, "control", harmless.source, null));
  return cases;
}

/** Publishes a hash of every case before any review, so no kind can be changed afterwards. */
export async function commit({ env, issue, state }: StepContext): Promise<IssueState> {
  const cases = shuffle(buildCases(state), seededRandom(`${env.seed}:${issue.key}:order`));
  for (const item of cases) env.ledger.append("case.committed", item.id, { hash: commitment(item, item.nonce) });
  return { cases };
}

export function review(position: 1 | 2 | 3): (context: StepContext) => Promise<IssueState> {
  return async (context) => {
    const { env, state } = context;
    const item = state.cases?.[position - 1];
    const key = `review${position}` as const;
    if (item === undefined) return { [key]: null };
    const subject = { caseId: item.id };
    handoff(env.ledger, "Inspector", "Skeptic", subject, "case ready for review");
    // Every kind is judged with the same test files left out.
    const result = await judge(context, item.source, state.decoy?.hiddenTests ?? []);
    env.ledger.append("case.reviewed", item.id, { ...result });
    handoff(env.ledger, "Skeptic", "Inspector", subject, `verdict: ${result.verdict}`);
    const { verdict, answered, reason } = result;
    return { [key]: { caseId: item.id, verdict, answered, reason } };
  };
}

/** Runs once every blind case of the issue is reviewed. Enough is logged to rebuild each hash offline. */
export async function reveal({ env, issue, state }: Pick<StepContext, "env" | "issue" | "state">): Promise<IssueState> {
  const committed = env.ledger.entries().filter((entry) => entry.step === "case.committed");
  for (const item of state.cases ?? []) {
    const published = committed.findLast((entry) => entry.caseId === item.id)?.data;
    const hashMatches = JSON.stringify(published) === JSON.stringify({ hash: commitment(item, item.nonce) });
    const { kind, faultType, nonce, source } = item;
    env.ledger.append("case.revealed", item.id, {
      kind,
      faultType,
      hashMatches,
      nonce,
      issueKey: issue.key,
      rule: issue.rule,
      file: issue.file,
      source,
      diff: formatDiff(state.fix?.before ?? "", source),
      hiddenTests: [...item.hiddenTests],
    });
    if (kind === "real") linkFix(env, issue.key, item.id);
  }
  return {};
}

/** The fix was logged by issue key alone. Now that the real case is known, its entry is repeated under the id. */
function linkFix({ ledger }: StepContext["env"], issueKey: string, caseId: string): void {
  const fixed = ledger
    .entries()
    .findLast((entry) => entry.step === "case.fixed" && isRecord(entry.data) && entry.data["issueKey"] === issueKey);
  if (fixed !== undefined) ledger.append("case.fixed", caseId, fixed.data);
}
