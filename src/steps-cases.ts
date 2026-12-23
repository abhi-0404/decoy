import { handoff } from "./agent-log.js";
import { applyDiff, exactDiff } from "./diff.js";
import {
  commitment,
  makeControl,
  makeDecoy,
  type CaseKind,
  type CommittedCase,
  type Fix,
  type InspectorDeps,
} from "./inspector.js";
import { isRecord } from "./json.js";
import { judge, reviewOnce } from "./judge.js";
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
  const typeCheck = env.adapters.typeCheck?.(dir, issue.file);
  // Names no kind of case: nothing before the reveal may say which case is which.
  const onUnchecked = (): void => env.ledger.append("inspector.typecheck", null, { issueKey: issue.key, typecheck: "not checked" });
  return {
    ...(typeCheck === undefined ? {} : { typeCheck }),
    onUnchecked,
    runTests: env.adapters.testRunner(dir, issue.file),
    seed: `${env.seed}:${issue.key}:${kind}`,
    now: () => env.clock().getTime(),
    onTimeout: () => note(context, `the search for a ${kind} passed its time limit, so there is none`),
  };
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

function toCase(
  identity: Identity,
  kind: CaseKind,
  source: string,
  faultType: CaseState["faultType"],
  hiddenTests: readonly string[] = [],
): CaseState {
  return { id: identity.id, kind, source, faultType, hiddenTests, nonce: identity.nonce };
}

function buildCases(state: IssueState): CaseState[] {
  const { ids, fix, decoy: broken, control: harmless } = state;
  if (ids === undefined || fix?.ok !== true) return [];
  const cases = [toCase(ids.real, "real", fix.after, null)];
  if (broken) cases.push(toCase(ids.decoy, "decoy", broken.source, broken.faultType, broken.hiddenTests));
  if (harmless) cases.push(toCase(ids.control, "control", harmless.source, null));
  return cases;
}

/**
 * What is hashed and later revealed: the case as a diff from the base commit. It is redacted here, so that the
 * hash covers exactly what the ledger will hold.
 */
function committedCase({ env, state }: Pick<StepContext, "env" | "state">, item: CaseState): CommittedCase {
  const before = state.fix?.before ?? "";
  const { id, kind, faultType, hiddenTests, source } = item;
  const diff = exactDiff(before, source);
  if (applyDiff(before, diff) !== source) throw new Error(`the diff of case ${id} does not rebuild it`);
  return {
    id,
    kind,
    faultType,
    hiddenTests: env.ledger.redacted([...hiddenTests]),
    baseSha: state.baseSha as string,
    diff: env.ledger.redacted(diff),
  };
}

/** Publishes a hash of every case before any review, so no kind can be changed afterwards. */
export function commit({ env, issue, state }: StepContext): Promise<IssueState> {
  const cases = shuffle(buildCases(state), seededRandom(`${env.seed}:${issue.key}:order`));
  for (const item of cases) {
    const hash = commitment(committedCase({ env, state }, item), item.nonce);
    env.ledger.append("case.committed", item.id, { hash });
  }
  return Promise.resolve({ cases });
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
    const hidden = state.decoy?.hiddenTests ?? [];
    const result = await reviewOnce(context, "case.reviewed", item.id, () => judge(context, item.source, hidden));
    handoff(env.ledger, "Skeptic", "Inspector", subject, `verdict: ${result.verdict}`);
    const { verdict, answered, reason } = result;
    return { [key]: { caseId: item.id, verdict, answered, reason } };
  };
}

type RevealContext = Pick<StepContext, "env" | "issue" | "state">;

function isLogged({ ledger }: StepContext["env"], step: string, caseId: string): boolean {
  return ledger.entries().some((entry) => entry.step === step && entry.caseId === caseId);
}

function revealCase({ env, issue, state }: RevealContext, item: CaseState): void {
  const published = env.ledger.entries().findLast((e) => e.step === "case.committed" && e.caseId === item.id)?.data;
  const committedValue = committedCase({ env, state }, item);
  const { baseSha, diff, hiddenTests } = committedValue;
  const hash = commitment(committedValue, item.nonce);
  const { kind, faultType, nonce } = item;
  env.ledger.append("case.revealed", item.id, {
    kind,
    faultType,
    hashMatches: JSON.stringify(published) === JSON.stringify({ hash }),
    nonce,
    issueKey: issue.key,
    rule: issue.rule,
    // For the morning report. It is not part of the hash.
    message: issue.message,
    file: issue.file,
    baseSha,
    diff,
    hiddenTests: [...hiddenTests],
  });
}

/** A kill can leave commitments logged and the commit step unsaved. The cases are then rebuilt from the saved steps. */
function committedCases({ env, state }: RevealContext): readonly CaseState[] {
  return state.cases ?? buildCases(state).filter((item) => isLogged(env, "case.committed", item.id));
}

/** Runs once every blind case of the issue is reviewed. Enough is logged to rebuild each hash offline. */
export function reveal(context: RevealContext): Promise<IssueState> {
  const { env, issue } = context;
  for (const item of committedCases(context)) {
    // A step replayed after a kill reveals nothing twice.
    if (!isLogged(env, "case.revealed", item.id)) revealCase(context, item);
    if (item.kind === "real" && !isLogged(env, "case.fixed", item.id)) linkFix(env, issue.key, item.id);
  }
  return Promise.resolve({});
}

/** The fix was logged by issue key alone. Now that the real case is known, its entry is repeated under the id. */
function linkFix({ ledger }: StepContext["env"], issueKey: string, caseId: string): void {
  const fixed = ledger
    .entries()
    .findLast((entry) => entry.step === "case.fixed" && isRecord(entry.data) && entry.data["issueKey"] === issueKey);
  if (fixed !== undefined) ledger.append("case.fixed", caseId, fixed.data);
}
