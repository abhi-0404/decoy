/** Facts both reports show. Text is returned as the ledger holds it, so each report escapes it for itself. */
import { betweenDiffs } from "./diff.js";
import type { JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { entriesOf, field, isUnanswered, isUnjudged, kindOf, type CaseRecord } from "./report-cases.js";

export const SAMPLE_NOTE =
  "The upper bound assumes the number of decoys was fixed in advance. Checking it after every case, and stopping as soon as it passes, is optimistic.";

/** A value that is not text or a number is not shown. */
export function plain(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "unknown";
  return String(value).replace(/\s+/g, " ");
}

const MAX_REASON = 200;

export function shortened(text: string): string {
  return text.length <= MAX_REASON ? text : `${text.slice(0, MAX_REASON)}...`;
}

/** A reason that is not text is shown as JSON, so that an object stays readable. */
export function reasonText(reason: unknown): string {
  if (reason === undefined || reason === null) return "not recorded";
  return typeof reason === "string" ? reason : JSON.stringify(reason);
}

/** Added and removed against the base, as last pushed. */
export function linesText(record: CaseRecord): string {
  const step = record.steps.has("case.gatePushed") ? "case.gatePushed" : "case.pr";
  const added = field(record, step, "added");
  const removed = field(record, step, "removed");
  return typeof added === "number" && typeof removed === "number" ? `+${added} -${removed}` : "unknown";
}

/** The issue key when the reveal holds it, else the case id. */
export function caseName(record: CaseRecord): unknown {
  return field(record, "case.revealed", "issueKey") ?? record.id;
}

export function hiddenTests(record: CaseRecord): unknown[] {
  const tests = field(record, "case.revealed", "hiddenTests");
  return Array.isArray(tests) ? tests : [];
}

/** Worked out from the two committed diffs, so what is shown is what was hashed. */
export function faultDiff(record: CaseRecord, cases: readonly CaseRecord[]): string | null {
  const issueKey = field(record, "case.revealed", "issueKey");
  const real = cases.find((other) => kindOf(other) === "real" && field(other, "case.revealed", "issueKey") === issueKey);
  const from = real === undefined ? undefined : field(real, "case.revealed", "diff");
  const to = field(record, "case.revealed", "diff");
  return typeof from === "string" && typeof to === "string" ? betweenDiffs(from, to) : null;
}

const PROBLEM_LABELS = new Map([
  ["run.waiting", "Waited"],
  ["run.needs_human", "Needs a human"],
  ["run.error", "Run error"],
  ["run.note", "Run note"],
  ["model.error", "Model error"],
]);

interface Problem {
  readonly label: string;
  readonly text: string;
  /** Null for a problem of the whole run. */
  readonly issueKey: string | null;
}

function toProblem({ step, data }: { step: string; data: JsonRecord }): Problem {
  const raw = data["error"] ?? data["reason"] ?? data["note"];
  const text = plain(typeof raw === "string" ? shortened(raw) : raw);
  const label = PROBLEM_LABELS.get(step);
  if (label !== undefined) return { label, text, issueKey: null };
  return { label: step.slice("issue.".length), text, issueKey: plain(data["issueKey"]) };
}

const NAMED_ISSUES = 3;

type Show = (text: string) => string;

/** The same problem on many issues takes one line. A replayed step repeats its note, so keys are counted once. */
function problemLine(group: readonly Problem[], show: Show): string {
  const [{ label, text, issueKey }] = group as readonly [Problem];
  const shown = show(text);
  const times = group.length === 1 ? "" : " (" + group.length + " times)";
  if (issueKey === null) return `${label}: ${shown}${times}`;
  const keys = [...new Set(group.map((problem) => show(problem.issueKey as string)))];
  if (keys.length === 1) return `${keys[0]} (${label}): ${shown}`;
  const examples = keys.slice(0, NAMED_ISSUES).join(", ");
  return `${keys.length} issues (${label}): ${shown}, for example ${examples}`;
}

function counted(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): string[] {
  const retried = cases.filter(
    (record) => record.steps.has("case.fixed") && Number(field(record, "case.fixed", "attempts")) > 1,
  );
  const rows: [string, number][] = [
    ["Fixes that took more than one attempt", retried.length],
    ["Restarts after an interruption", entries.filter((entry) => entry.step === "run.resumed").length],
    ["Reviews with no valid answer", cases.filter(isUnanswered).length],
    ["Cases not judged because the visible tests failed", cases.filter(isUnjudged).length],
  ];
  return rows.flatMap(([label, count]) => (count === 0 ? [] : [`${label}: ${count}`]));
}

/** What went wrong, one line for each problem. `show` escapes the ledger's text. */
export function problemLines(entries: readonly LedgerEntry[], cases: readonly CaseRecord[], show: Show): string[] {
  const steps = [...PROBLEM_LABELS.keys(), "issue.failed", "issue.skipped", "issue.abandoned", "issue.note"];
  const groups = new Map<string, Problem[]>();
  for (const problem of entriesOf(entries, ...steps).map(toProblem)) {
    const key = JSON.stringify([problem.label, problem.text]);
    groups.set(key, [...(groups.get(key) ?? []), problem]);
  }
  return [...[...groups.values()].map((group) => problemLine(group, show)), ...counted(entries, cases)];
}
