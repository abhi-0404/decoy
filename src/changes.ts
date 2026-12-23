/** What each pull request changes, so that the same change is opened once and counted as one. */
import { createHash } from "node:crypto";
import { textOf } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { collectCases, countOf, entriesOf, field, type CaseRecord } from "./report-cases.js";

/** Equal for the same file, base commit and exact diff. */
export function changeHash(file: string, baseSha: string, diff: string): string {
  return createHash("sha256").update(JSON.stringify([file, baseSha, diff])).digest("hex");
}

/** The revealed real fix, which is what a pull request holds unless it was reworked. */
function revealedChange(record: CaseRecord): string | null {
  if (field(record, "case.reworkReviewed", "verdict") === "approve") return null;
  const [file, baseSha, diff] = ["file", "baseSha", "diff"].map((name) => field(record, "case.revealed", name));
  if (typeof file !== "string" || typeof baseSha !== "string" || typeof diff !== "string") return null;
  return changeHash(file, baseSha, diff);
}

/** The change one push left in the pull request. Older ledgers hold it for the first push of an unreworked fix only. */
function pushedChange(record: CaseRecord, step: "case.pr" | "case.gatePushed"): string | null {
  const logged = field(record, step, "change");
  if (typeof logged === "string") return logged;
  return step === "case.pr" ? revealedChange(record) : null;
}

export interface EarlierPull {
  readonly earlierIssueKey: string;
  readonly url: string;
}

/** The pull request of another issue of this run that had exactly this change, after any of its pushes. */
export function samePull(entries: readonly LedgerEntry[], issueKey: string, change: string): EarlierPull | null {
  const found = collectCases(entries).find((record) => {
    if (!record.steps.has("case.pr") || field(record, "case.revealed", "issueKey") === issueKey) return false;
    const pushed = [pushedChange(record, "case.pr"), pushedChange(record, "case.gatePushed")];
    return pushed.includes(change);
  });
  if (found === undefined) return null;
  const earlierIssueKey = textOf(field(found, "case.revealed", "issueKey"));
  return { earlierIssueKey, url: textOf(field(found, "case.pr", "url")) };
}

export function isDuplicate(entries: readonly LedgerEntry[], issueKey: string): boolean {
  return entriesOf(entries, "issue.duplicate").some(({ data }) => data["issueKey"] === issueKey);
}

/** "73 (65 different changes)", or the count alone when every pull request differs. */
export function pullCount(cases: readonly CaseRecord[]): { text: string; repeated: boolean } {
  const pulls = cases.filter((record) => record.steps.has("case.pr"));
  const changes = new Set(
    pulls.map((record) => {
      const last = record.steps.has("case.gatePushed") ? "case.gatePushed" : "case.pr";
      return pushedChange(record, last) ?? record.id;
    }),
  );
  const repeated = changes.size < pulls.length;
  const different = repeated ? ` (${countOf(changes.size, "different change")})` : "";
  return { text: `${pulls.length}${different}`, repeated };
}

/** One line about the issues that needed no pull request of their own, or null when there were none. */
export function duplicateNote(entries: readonly LedgerEntry[]): string | null {
  const found = entriesOf(entries, "issue.duplicate");
  const count = new Set(found.map(({ data }) => data["issueKey"])).size;
  if (count === 0) return null;
  return `${countOf(count, "issue")} ${count === 1 ? "was" : "were"} already fixed by another pull request.`;
}
