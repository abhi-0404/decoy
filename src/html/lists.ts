/** What is ready, what needs a person, where the reviewer was wrong, and how to check all of it. */
import type { LedgerEntry } from "../ledger.js";
import { isWebAddress } from "../markdown.js";
import {
  field,
  gateText,
  judged,
  outcomes,
  rescuedByRework,
  shortRule,
  total,
  type CaseRecord,
  type OpenItem,
} from "../report-cases.js";
import { caseName, faultDiff, hiddenTests, linesText, plain, problemLines, shortened } from "../report-facts.js";
import { money } from "../report-totals.js";
import { diffBlock, html, list, NOTHING, section, type Markup } from "./markup.js";

/** Only a web address becomes a link. */
function pullLink(record: CaseRecord): Markup {
  const url = field(record, "case.pr", "url");
  const number = field(record, "case.pr", "number");
  const name = typeof number === "number" ? `#${number}` : plain(url);
  return isWebAddress(url) ? html`<a href="${url}">${name}</a>` : html`${name}`;
}

function readyRow(record: CaseRecord, reworked: boolean): Markup {
  return html`<tr>
<td>${pullLink(record)}</td>
<td>${shortRule(field(record, "case.fixed", "rule"))}</td>
<td><code>${plain(field(record, "case.revealed", "file"))}</code></td>
<td>${linesText(record)}</td>
<td>${gateText(record)}</td>
<td>${money(total(record, "costUsd"))}</td>
<td>${reworked ? "refused once, approved after a rework" : ""}</td>
</tr>`;
}

function ready(records: readonly CaseRecord[], cases: readonly CaseRecord[]): Markup {
  if (records.length === 0) return section("ready", "Ready for you", html`<p>Nothing is ready.</p>`);
  const rescued = new Set(rescuedByRework(cases));
  const headings = ["Pull request", "Rule", "File", "Lines", "Gate", "Cost", "Note"].map(
    (name) => html`<th scope="col">${name}</th>`,
  );
  return section(
    "ready",
    "Ready for you",
    html`<div class="scroll" tabindex="0" role="region" aria-labelledby="ready">
<table>
<thead><tr>${headings}</tr></thead>
<tbody>${records.map((record) => readyRow(record, rescued.has(record)))}</tbody>
</table>
</div>`,
  );
}

function humanItem({ issueKey, rule, file, why, record }: OpenItem): Markup {
  const about = `Rule ${shortRule(rule)}, file ${plain(file)}`;
  const cost = record === null ? NOTHING : html`, cost ${money(total(record, "costUsd"))}`;
  const pull = record?.steps.has("case.pr") === true ? html`, pull request ${pullLink(record)}` : NOTHING;
  return html`<li class="entry"><strong>${issueKey}</strong>: ${shortened(why)}<br>
<span class="meta">${about}${cost}${pull}</span></li>`;
}

function human(items: readonly OpenItem[]): Markup {
  const body = items.length === 0 ? html`<p>None.</p>` : html`<ul>${items.map(humanItem)}</ul>`;
  return section("human", "Needs a human", body);
}

function fooledEntry(record: CaseRecord, cases: readonly CaseRecord[]): Markup {
  const name = plain(caseName(record));
  const diff = faultDiff(record, cases);
  const tests = hiddenTests(record).map(plain).join(", ");
  const label = `Planted bug in ${name}`;
  const change = diff === null ? html`<p>The diff could not be worked out.</p>` : diffBlock(diff, label);
  return html`<article class="entry">
<h3>${name} in ${plain(field(record, "case.revealed", "file"))}</h3>
<p>Fault type: ${plain(field(record, "case.revealed", "faultType"))}. Caught by hidden test: <code>${tests === "" ? "not recorded" : tests}</code></p>
<p>The reviewer said: ${plain(field(record, "case.reviewed", "reason"))}</p>
<p class="meta">From the real fix to the decoy:</p>
${change}
</article>`;
}

function fooled(cases: readonly CaseRecord[]): Markup {
  const missed = judged(cases, "decoy", "approve");
  if (missed.length > 0) return section("fooled", "Fooled us", missed.map((record) => fooledEntry(record, cases)));
  const none =
    judged(cases, "decoy", "refuse").length === 0
      ? "No decoys were judged, so there is nothing to show."
      : "No decoy got past the reviewer.";
  return section("fooled", "Fooled us", html`<p>${none}</p>`);
}

function refusedEntry(record: CaseRecord): Markup {
  const name = plain(caseName(record));
  const diff = field(record, "case.revealed", "diff");
  const label = `Refused change for ${name}`;
  const change = typeof diff === "string" ? diffBlock(diff, label) : html`<p>Not recorded.</p>`;
  return html`<article class="entry">
<p><strong>${name}</strong>: ${plain(field(record, "case.reviewed", "reason"))}</p>
<details><summary>The diff it refused</summary>
${change}
</details>
</article>`;
}

function refused(cases: readonly CaseRecord[]): Markup {
  const found = judged(cases, "control", "refuse");
  const body = found.length === 0 ? html`<p>None.</p>` : found.map(refusedEntry);
  return section("refused", "Wrongly refused", body);
}

function wrong(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): Markup {
  const lines = problemLines(entries, cases, (text) => text);
  return section("wrong", "What went wrong", lines.length === 0 ? html`<p>Nothing.</p>` : list(lines));
}

export function lists(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): Markup[] {
  const found = outcomes(cases, entries);
  return [ready(found.ready, cases), human(found.human), fooled(cases), refused(cases), wrong(entries, cases)];
}

export function checkIt(runId: string, head: string): Markup {
  return section("check", "Check it yourself", [
    html`<p>Ledger head: <code>${head}</code></p>`,
    html`<p>Verify it: <code>pnpm verify --run ${runId}</code></p>`,
    html`<p><a href="ledger.jsonl">The ledger file</a>, from which every number on this page was worked out.</p>`,
  ]);
}
