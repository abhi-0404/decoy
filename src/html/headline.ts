/** The first screen: one sentence written from the facts, and when the night ran. */
import { duplicateNote, pullCount } from "../changes.js";
import type { LedgerEntry } from "../ledger.js";
import { collectCases, outcomes, trustCounts } from "../report-cases.js";
import { clockFacts, span, totalSpent } from "../report-totals.js";
import { isUnlocked } from "../trust.js";
import { money, nightTime } from "./format.js";
import { html, NOTHING, type Markup } from "./markup.js";

function readyText(ready: number): string {
  if (ready === 0) return "No pull request is ready.";
  return ready === 1 ? "1 pull request is ready." : `${ready} pull requests are ready.`;
}

function trustText(ready: number, unlocked: boolean): string {
  if (unlocked) return "The reviewer has passed its test. You still decide what to merge.";
  if (ready === 0) return "The reviewer is not trusted yet.";
  const them = ready === 1 ? "it" : "them";
  return `Read ${them} yourself: the reviewer is not trusted yet.`;
}

export function headlineText(entries: readonly LedgerEntry[]): string {
  const cases = collectCases(entries);
  const ready = outcomes(cases, entries).ready.length;
  return `${readyText(ready)} ${trustText(ready, isUnlocked(trustCounts(entries, cases)))}`;
}

/** Times a person had to act: the run asked for one, or someone stopped it. */
function humanWaits(entries: readonly LedgerEntry[]): number {
  return entries.filter(({ step }) => step === "run.needs_human" || step === "run.interrupted").length;
}

function fact(name: string, value: string | number): Markup {
  return html`<div><dt>${name}</dt><dd>${value}</dd></div>`;
}

function facts(entries: readonly LedgerEntry[]): Markup[] {
  const times = span(entries);
  const clock = clockFacts(entries);
  const waits = humanWaits(entries);
  const pulls = pullCount(collectCases(entries));
  return [
    fact("When", times === null ? "unknown" : nightTime(times.first, times.last)),
    fact("Active", clock.active),
    fact("Cost", money(totalSpent(entries))),
    pulls.qualified ? fact("Pull requests", pulls.text) : NOTHING,
    fact("Restarts", clock.restarts),
    waits === 0 ? NOTHING : fact("Waits for a human", waits),
  ];
}

const SECTIONS = [
  ["game", "Game"],
  ["trust", "Trust"],
  ["night", "The night"],
  ["ready", "Ready for you"],
  ["human", "Needs a human"],
  ["fooled", "Fooled us"],
  ["refused", "Wrongly refused"],
  ["wrong", "What went wrong"],
  ["check", "Check it"],
] as const;

function sectionLinks(): Markup {
  const links = SECTIONS.map(([id, name]) => html`<a href="#${id}">${name}</a>`);
  return html`<nav aria-label="Sections">${links}</nav>`;
}

export function header(entries: readonly LedgerEntry[]): Markup {
  const running = !entries.some(({ step }) => step === "run.stopped");
  const untouched = !running && humanWaits(entries) === 0;
  const nobody = html`<p class="untouched">Nobody touched it: the run never waited for a human.</p>`;
  const unstopped = html`<p>The run has not stopped. These are the facts so far.</p>`;
  const duplicates = duplicateNote(entries);
  return html`<header>
<p class="kicker">Night shift logbook</p>
<h1>${headlineText(entries)}</h1>
${sectionLinks()}
<dl class="facts">${facts(entries)}</dl>
${duplicates === null ? NOTHING : html`<p>${duplicates}</p>`}
${untouched ? nobody : NOTHING}
${running ? unstopped : NOTHING}
</header>`;
}
