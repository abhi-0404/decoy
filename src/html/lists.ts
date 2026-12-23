/** What is ready, what needs a person, where the reviewer was wrong, and how to check all of it. */
import type { LedgerEntry } from "../ledger.js";
import { isWebAddress } from "../markdown.js";
import {
  field,
  judged,
  outcomes,
  rescuedByRework,
  shortRule,
  total,
  type CaseRecord,
  type OpenItem,
} from "../report-cases.js";
import { caseName, faultDiff, hiddenTests, linesText, plain, shortened } from "../report-facts.js";
import { problemLine, spotFinder, trouble, type FindSpot, type Note, type Spot } from "../report-problems.js";
import type { Queue } from "../run-queue.js";
import { gateWords, money } from "./format.js";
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
<td class="nowrap">${linesText(record)}</td>
<td>${gateWords(record)}</td>
<td>${money(total(record, "costUsd"))}</td>
<td>${reworked ? "refused once, approved after a rework" : ""}</td>
</tr>`;
}

const ROWS_SHOWN = 12;

function readyTable(records: readonly CaseRecord[], rescued: ReadonlySet<CaseRecord>): Markup {
  const headings = ["Pull request", "Rule", "File", "Lines", "Gate", "Cost", "Note"].map(
    (name) => html`<th scope="col">${name}</th>`,
  );
  return html`<div class="scroll" tabindex="0" role="region" aria-labelledby="ready">
<table>
<thead><tr>${headings}</tr></thead>
<tbody>${records.map((record) => readyRow(record, rescued.has(record)))}</tbody>
</table>
</div>`;
}

function ready(records: readonly CaseRecord[], cases: readonly CaseRecord[]): Markup {
  if (records.length === 0) return section("ready", "Ready for you", html`<p>Nothing is ready.</p>`);
  const rescued = new Set(rescuedByRework(cases));
  const rest = records.slice(ROWS_SHOWN);
  const more =
    rest.length === 0
      ? NOTHING
      : html`<details><summary>${rest.length} more</summary>
${readyTable(rest, rescued)}
</details>`;
  return section("ready", "Ready for you", [readyTable(records.slice(0, ROWS_SHOWN), rescued), more]);
}

/** Where it happened, with the issue key small after it. */
function where({ issueKey, place }: Spot): Markup {
  if (place === null) return html`<strong>${issueKey}</strong>`;
  return html`<strong>${place}</strong> <small>${issueKey}</small>`;
}

function humanItem({ issueKey, rule, file, why, record }: OpenItem, find: FindSpot): Markup {
  const cost = record === null ? "" : `Cost ${money(total(record, "costUsd"))}`;
  const pull = record?.steps.has("case.pr") === true ? html`, pull request ${pullLink(record)}` : NOTHING;
  return html`<li class="entry">${where(find(issueKey, rule, file))}<br>
${shortened(why)}<br>
<span class="meta">${cost}${pull}</span></li>`;
}

function human(items: readonly OpenItem[], find: FindSpot): Markup {
  const body = items.length === 0 ? html`<p>None.</p>` : html`<ul>${items.map((item) => humanItem(item, find))}</ul>`;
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

function refusedEntry(record: CaseRecord, find: FindSpot): Markup {
  const name = plain(caseName(record));
  const spot = find(name, field(record, "case.revealed", "rule"), field(record, "case.revealed", "file"));
  const diff = field(record, "case.revealed", "diff");
  const label = `Refused change for ${name}`;
  const change = typeof diff === "string" ? diffBlock(diff, label) : html`<p>Not recorded.</p>`;
  return html`<article class="entry">
<p>${where(spot)}<br>
${plain(field(record, "case.reviewed", "reason"))}</p>
<details><summary>The diff it refused</summary>
${change}
</details>
</article>`;
}

function refused(cases: readonly CaseRecord[], find: FindSpot): Markup {
  const found = judged(cases, "control", "refuse");
  const body = found.length === 0 ? html`<p>None.</p>` : found.map((record) => refusedEntry(record, find));
  return section("refused", "Wrongly refused", body);
}

function noteItem({ sentence, spots }: Note): Markup {
  const items = spots.map((spot) => html`<li>${where(spot)}</li>`);
  return html`<li>${sentence}
<details><summary>Which ones</summary><ul>${items}</ul></details></li>`;
}

function wrong(entries: readonly LedgerEntry[], cases: readonly CaseRecord[], find: FindSpot): Markup {
  const { problems, notes } = trouble(entries, cases, find);
  const lines = problems.map((problem) => problemLine(problem, (text) => text));
  const real = lines.length === 0 ? html`<p>Nothing.</p>` : list(lines);
  const after = notes.length === 0 ? NOTHING : html`<h3>Notes</h3>
<ul>${notes.map(noteItem)}</ul>`;
  return section("wrong", "What went wrong", [real, after]);
}

export function lists(entries: readonly LedgerEntry[], cases: readonly CaseRecord[], queue: Queue): Markup[] {
  const found = outcomes(cases, entries);
  const find = spotFinder(entries, queue);
  return [ready(found.ready, cases), human(found.human, find), fooled(cases), refused(cases, find), wrong(entries, cases, find)];
}

export function checkIt(runId: string, head: string): Markup {
  return section("check", "Check it yourself", [
    html`<p>Ledger head: <code>${head}</code></p>`,
    html`<p>Verify it: <code>pnpm verify --run ${runId}</code></p>`,
    html`<p><a href="ledger.jsonl">The ledger file</a>, from which every number on this page was worked out.</p>`,
  ]);
}
