import { isRecord, type JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { byCodeUnit } from "./order.js";
import { tally, type RevealedReview, type Tally } from "./trust.js";

export interface CaseRecord {
  readonly id: string;
  readonly steps: Map<string, JsonRecord>;
}

/** A later entry for the same case and step replaces an earlier one, so a replayed step counts once. */
export function collectCases(entries: readonly LedgerEntry[]): CaseRecord[] {
  const cases = new Map<string, CaseRecord>();
  for (const { caseId, step, data } of entries) {
    if (caseId === null || !isRecord(data)) continue;
    const record = cases.get(caseId) ?? { id: caseId, steps: new Map<string, JsonRecord>() };
    record.steps.set(step, data);
    cases.set(caseId, record);
  }
  return [...cases.values()];
}

export function field(record: CaseRecord, step: string, name: string): unknown {
  return record.steps.get(step)?.[name];
}

export function kindOf(record: CaseRecord): unknown {
  return field(record, "case.revealed", "kind");
}

export function isUnanswered(record: CaseRecord): boolean {
  return field(record, "case.reviewed", "answered") === false;
}

/** The reviewer was never asked, because the visible tests failed. */
export function isUnjudged(record: CaseRecord): boolean {
  return !isUnanswered(record) && field(record, "case.reviewed", "testsPassed") === false;
}

/** Revealed cases with the same kind, file, base commit and diff are the same change. */
export function changeKey(record: CaseRecord): string {
  const parts = ["kind", "file", "baseSha", "diff"].map((name) => field(record, "case.revealed", name));
  return parts.every((part) => typeof part === "string") ? JSON.stringify(parts) : record.id;
}

/** The copies of one change. */
interface Group {
  readonly verdict: string;
  /** The first copy that got this verdict. */
  readonly record: CaseRecord;
  readonly members: readonly CaseRecord[];
}

/** Answered reviews of one kind, one group for each different change. The worst verdict of the copies stands. */
function groups(cases: readonly CaseRecord[], kind: string): Group[] {
  const worst = kind === "decoy" ? "approve" : "refuse";
  const found = new Map<string, Group>();
  for (const record of cases) {
    const verdict = field(record, "case.reviewed", "verdict");
    if (kindOf(record) !== kind || isUnanswered(record) || isUnjudged(record) || typeof verdict !== "string") continue;
    const before = found.get(changeKey(record));
    const members = [...(before?.members ?? []), record];
    const stands = before !== undefined && (before.verdict === worst || verdict !== worst);
    found.set(changeKey(record), stands ? { ...before, members } : { verdict, record, members });
  }
  return [...found.values()];
}

function withVerdict(found: readonly Group[], verdict: string): Group[] {
  return found.filter((group) => group.verdict === verdict);
}

const matchesHash = (record: CaseRecord): boolean => field(record, "case.revealed", "hashMatches") === true;

/** Different changes of one kind where the reviewer itself gave this verdict. */
export function judged(cases: readonly CaseRecord[], kind: string, verdict: string): CaseRecord[] {
  return withVerdict(groups(cases, kind), verdict).map((group) => group.record);
}

/** Judged changes of one kind that also match their hash: the ones the trust counts use. */
export function counted(cases: readonly CaseRecord[], kind: string, verdict: string): CaseRecord[] {
  return judged(cases.filter(matchesHash), kind, verdict);
}

/** How many counted cases of one kind repeat another one. */
function repeats(cases: readonly CaseRecord[], kind: string): number {
  return groups(cases.filter(matchesHash), kind).reduce((sum, group) => sum + group.members.length - 1, 0);
}

export function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** One sentence about the copies the trust counts left out, or null when there were none. */
export function repeatNote(cases: readonly CaseRecord[]): string | null {
  const found: [number, string][] = [
    [repeats(cases, "decoy"), "repeated decoy"],
    [repeats(cases, "control"), "repeated harmless edit"],
  ];
  const some = found.filter(([count]) => count > 0);
  if (some.length === 0) return null;
  const listed = some.map(([count, noun]) => countOf(count, noun)).join(" and ");
  const total = some.reduce((sum, [count]) => sum + count, 0);
  return `${listed} ${total === 1 ? "was" : "were"} counted once.`;
}

const issueOf = (record: CaseRecord): unknown => field(record, "case.revealed", "issueKey");

/** A reviewer that refuses everything also catches decoys, so this asks that it approved the same issue's real fix. */
export function toldApart(cases: readonly CaseRecord[]): { told: number; total: number } {
  const hashed = cases.filter(matchesHash);
  const real = groups(hashed, "real");
  const issuesWith = (verdict: string): Set<unknown> =>
    new Set(withVerdict(real, verdict).flatMap((group) => group.members.map(issueOf)));
  const approved = issuesWith("approve");
  const refused = issuesWith("refuse");
  const decoys = groups(hashed, "decoy");
  const told = withVerdict(decoys, "refuse").filter((group) => {
    const issues = group.members.map(issueOf).filter((issue) => issue !== undefined);
    return issues.some((issue) => approved.has(issue)) && !issues.some((issue) => refused.has(issue));
  }).length;
  return { told, total: decoys.length };
}

export interface FaultCount {
  readonly faultType: string;
  readonly caught: number;
  readonly missed: number;
}

export function faultCounts(cases: readonly CaseRecord[]): FaultCount[] {
  const typesOf = (verdict: string): string[] =>
    counted(cases, "decoy", verdict).map((record) => text(field(record, "case.revealed", "faultType")));
  const caught = typesOf("refuse");
  const missed = typesOf("approve");
  const count = (list: readonly string[], type: string): number => list.filter((item) => item === type).length;
  return [...new Set([...caught, ...missed])]
    .sort(byCodeUnit)
    .map((faultType) => ({ faultType, caught: count(caught, faultType), missed: count(missed, faultType) }));
}

/** Real fixes the reviewer itself refused at the blind review. */
export function refusedAtFirst(cases: readonly CaseRecord[]): CaseRecord[] {
  return cases.filter(
    (record) => kindOf(record) === "real" && !isUnanswered(record) && field(record, "case.reviewed", "verdict") === "refuse",
  );
}

export function rescuedByRework(cases: readonly CaseRecord[]): CaseRecord[] {
  return refusedAtFirst(cases).filter((record) => field(record, "case.reworkReviewed", "verdict") === "approve");
}

/** The status of the last quality gate of a fix, if it has one. */
export function lastGate(record: CaseRecord): unknown {
  return field(record, "case.regate", "status") ?? field(record, "case.gate", "status");
}

export function revealedReviews(cases: readonly CaseRecord[]): RevealedReview[] {
  return cases.flatMap((record) => {
    const kind = kindOf(record);
    const verdict = field(record, "case.reviewed", "verdict");
    if (kind !== "real" && kind !== "decoy" && kind !== "control") return [];
    if (verdict !== "approve" && verdict !== "refuse") return [];
    const answered = !isUnanswered(record);
    const testsPassed = field(record, "case.reviewed", "testsPassed") !== false;
    const hashMatches = field(record, "case.revealed", "hashMatches") === true;
    return [{ kind, verdict, answered, testsPassed, hashMatches, change: changeKey(record) }];
  });
}

export interface MissingChecks {
  readonly noDecoy: number;
  readonly noControl: number;
  readonly neither: number;
}

/** Issues whose real fix was revealed with no decoy, no control or neither beside it. */
export function missingChecks(cases: readonly CaseRecord[]): MissingChecks {
  const issuesOf = (kind: string): Set<unknown> => {
    const found = cases.filter((record) => kindOf(record) === kind);
    return new Set(found.map((record) => field(record, "case.revealed", "issueKey")));
  };
  const decoys = issuesOf("decoy");
  const controls = issuesOf("control");
  const issues = [...issuesOf("real")];
  return {
    noDecoy: issues.filter((issue) => !decoys.has(issue)).length,
    noControl: issues.filter((issue) => !controls.has(issue)).length,
    neither: issues.filter((issue) => !decoys.has(issue) && !controls.has(issue)).length,
  };
}

/** Counted over every entry, so a later matching reveal cannot hide a mismatch. */
export function mismatchedCases(entries: readonly LedgerEntry[]): number {
  const ids = entries.flatMap(({ step, caseId, data }) =>
    step === "case.revealed" && isRecord(data) && data["hashMatches"] !== true ? [caseId] : [],
  );
  return new Set(ids).size;
}

/** What the revealed cases of the run say about the reviewer. */
export function trustCounts(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): Tally {
  return { ...tally(revealedReviews(cases)), hashMismatches: mismatchedCases(entries) };
}

export function shortRule(rule: unknown): string {
  return typeof rule === "string" ? rule.replace(/^typescript:/, "") : "unknown";
}

export function entriesOf(entries: readonly LedgerEntry[], ...steps: string[]): { step: string; data: JsonRecord }[] {
  return entries.flatMap(({ step, data }) => (steps.includes(step) && isRecord(data) ? [{ step, data }] : []));
}

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "unknown";
}

export function gateText(record: CaseRecord): string {
  const first = text(field(record, "case.gate", "status") ?? "NONE");
  return record.steps.has("case.regate") ? `${first} then ${text(field(record, "case.regate", "status"))}` : first;
}

function conditionText(record: CaseRecord): string {
  const step = record.steps.has("case.regate") ? "case.regate" : "case.gate";
  const conditions = field(record, step, "failedConditions");
  if (!Array.isArray(conditions)) return "";
  return conditions
    .filter(isRecord)
    .map((item) => `, ${text(item["metric"])} ${text(item["actual"])} (${text(item["comparator"])} ${text(item["threshold"])})`)
    .join("");
}

function reviewText(record: CaseRecord): string {
  if (isUnanswered(record)) return "refuse (no answer)";
  if (isUnjudged(record)) return "not judged, visible tests failed";
  return text(field(record, "case.reviewed", "verdict") ?? "not reviewed");
}

/** Why a fix is not ready for a human to merge, or null when it is. */
function humanReason(record: CaseRecord): string | null {
  if (field(record, "case.fixed", "accepted") === false) return "no accepted fix";
  if (!record.steps.has("case.pr")) return `no pull request, review: ${reviewText(record)}`;
  return lastGate(record) === "OK" ? null : `gate ${gateText(record)}${conditionText(record)}`;
}

/** One issue that a human has to look at. */
export interface OpenItem {
  readonly issueKey: string;
  readonly rule: unknown;
  readonly file: unknown;
  readonly why: string;
  /** The fix behind it, when there is one. */
  readonly record: CaseRecord | null;
}

export interface Outcomes {
  readonly ready: readonly CaseRecord[];
  /** One per issue. */
  readonly human: readonly OpenItem[];
}

/** The parked reason says more than a missing pull request or a missing fix does. */
function bestReason(why: string, parked: OpenItem | undefined): string {
  if (parked === undefined) return why;
  return why.startsWith("no pull request") || parked.why.startsWith(why) ? parked.why : why;
}

/** A duplicate is left to a human only when the pull request it relies on did not end with a passed gate. */
function openDuplicate(cases: readonly CaseRecord[], data: JsonRecord): OpenItem | null {
  const earlier = cases.find((item) => item.steps.has("case.pr") && issueOf(item) === data["earlierIssueKey"]);
  if (earlier !== undefined && lastGate(earlier) === "OK") return null;
  const issueKey = text(data["issueKey"]);
  const gate = earlier === undefined ? "unknown" : gateText(earlier);
  const why = `same change as the pull request of ${text(data["earlierIssueKey"])}, whose gate is ${gate}`;
  const record = cases.find((item) => field(item, "case.fixed", "issueKey") === issueKey) ?? null;
  return { issueKey, rule: record?.steps.get("case.fixed")?.["rule"], file: undefined, why, record };
}

export function outcomes(cases: readonly CaseRecord[], entries: readonly LedgerEntry[]): Outcomes {
  const open = new Map<string, OpenItem>();
  for (const { data } of entriesOf(entries, "issue.parked")) {
    const issueKey = text(data["issueKey"]);
    open.set(issueKey, { issueKey, rule: data["rule"], file: data["file"], why: text(data["reason"]), record: null });
  }
  const duplicates = entriesOf(entries, "issue.duplicate").map(({ data }) => data);
  const repeated = new Set(duplicates.map((data) => text(data["issueKey"])));
  const ready: CaseRecord[] = [];
  for (const record of cases.filter((item) => item.steps.has("case.fixed"))) {
    const why = humanReason(record);
    const issueKey = text(field(record, "case.fixed", "issueKey"));
    if (why === null) {
      ready.push(record);
      continue;
    }
    if (!record.steps.has("case.pr") && repeated.has(issueKey)) continue;
    const rule = field(record, "case.fixed", "rule");
    const file = field(record, "case.revealed", "file");
    open.set(issueKey, { issueKey, rule, file, why: bestReason(why, open.get(issueKey)), record });
  }
  for (const item of duplicates.map((data) => openDuplicate(cases, data))) {
    if (item !== null) open.set(item.issueKey, item);
  }
  return { ready, human: [...open.values()] };
}

const REVIEW_STEPS = new Set(["case.reviewed", "case.reworkReviewed", "case.gateReviewed"]);
const COSTED_STEPS = ["case.fixed", "case.rework", "case.gateFix", ...REVIEW_STEPS];

/** The sum of one numeric field over a case, or null when a part is unknown. A review with no cost was not priced. */
export function total(record: CaseRecord, name: "costUsd" | "durationMs"): number | null {
  let sum = 0;
  for (const step of COSTED_STEPS) {
    const data = record.steps.get(step);
    const unpriced = name === "costUsd" && REVIEW_STEPS.has(step);
    if (data === undefined || (unpriced && data[name] === undefined)) continue;
    const value = data[name];
    if (typeof value !== "number") return null;
    sum += value;
  }
  return sum;
}
