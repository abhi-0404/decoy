import type { LedgerEntry } from "./ledger.js";
import { entriesOf, isUnanswered, isUnjudged, kindOf, type CaseRecord } from "./report-cases.js";
import type { JsonRecord } from "./json.js";

type Row = readonly [role: string, did: string, count: number];

/** A replayed step is logged again, so issues are counted by their key. */
function issues(entries: readonly LedgerEntry[], step: string, matches: (data: JsonRecord) => boolean): number {
  const found = entriesOf(entries, step).filter(({ data }) => matches(data));
  return new Set(found.map(({ data }) => data["issueKey"])).size;
}

function scoutRows(entries: readonly LedgerEntry[]): Row[] {
  const count = (matches: (data: JsonRecord) => boolean): number => issues(entries, "scout.decided", matches);
  return [
    ["Scout", "briefed for a fix", count((data) => data["decision"] === "fix" && data["answered"] !== false)],
    ["Scout", "sent to a human", count((data) => data["decision"] === "human")],
    ["Scout", "gave no answer, fixed without a brief", count((data) => data["answered"] === false)],
  ];
}

export function acceptedFixes(entries: readonly LedgerEntry[]): number {
  return issues(entries, "case.fixed", (data) => data["accepted"] === true);
}

function builderRows(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): Row[] {
  const planted = (kind: string): number => cases.filter((record) => kindOf(record) === kind).length;
  return [
    ["Tirion", "fix attempts", entriesOf(entries, "tirion.run").length],
    ["Tirion", "issues with an accepted fix", acceptedFixes(entries)],
    ["Inspector", "decoys planted (broken on purpose)", planted("decoy")],
    ["Inspector", "controls planted (harmless edits)", planted("control")],
  ];
}

/** Blind reviews, and the second looks at a reworked or repaired fix. */
function skepticRows(cases: readonly CaseRecord[]): Row[] {
  const steps = ["case.reviewed", "case.reworkReviewed", "case.gateReviewed"];
  const reviews = cases.flatMap((record) =>
    steps.flatMap<JsonRecord>((step) => record.steps.get(step) ?? []),
  );
  const judged = reviews.filter((data) => data["answered"] !== false && data["testsPassed"] !== false);
  const verdicts = (verdict: string): number => judged.filter((data) => data["verdict"] === verdict).length;
  return [
    ["Skeptic", "changes approved", verdicts("approve")],
    ["Skeptic", "changes refused", verdicts("refuse")],
    ["Skeptic", "reviews with no valid answer", cases.filter(isUnanswered).length],
    ["Skeptic", "not asked, visible tests failed", cases.filter(isUnjudged).length],
  ];
}

function reporterRows(entries: readonly LedgerEntry[]): Row[] {
  const last = entriesOf(entries, "report.summarised").at(-1)?.data;
  if (last === undefined) return [];
  const did = last["answered"] === false ? "order not usable, default order used" : "summary sentences ordered";
  return [["Reporter", did, 1]];
}

/** One table of who did what. Rows with nothing to count are left out. */
export function crewSection(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): string[] {
  const rows = [
    ...scoutRows(entries),
    ...builderRows(entries, cases),
    ...skepticRows(cases),
    ...reporterRows(entries),
  ].filter(([, , count]) => count > 0);
  if (rows.length === 0) return ["Nothing was done."];
  return ["| Role | What it did | Count |", "|---|---|---|", ...rows.map((row) => `| ${row.join(" | ")} |`)];
}
