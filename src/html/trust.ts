/** "How far to trust the reviewer": the lock, one mark for each planted case, and the bound against the limit. */
import type { LedgerEntry } from "../ledger.js";
import { recheckText, type Recheck } from "../recheck.js";
import {
  counted,
  isUnanswered,
  isUnjudged,
  kindOf,
  repeatNote,
  toldApart,
  trustCounts,
  type CaseRecord,
} from "../report-cases.js";
import { SAMPLE_NOTE } from "../report-facts.js";
import { isUnlocked, MAX_MISS_BOUND, missingToUnlock, missRateUpperBound, type Tally } from "../trust.js";
import { html, list, Markup, NOTHING, section } from "./markup.js";

export interface Mark {
  readonly kind: "decoy" | "control";
  readonly right: boolean;
}

/** The counted decoys and controls, in the order of their reviews. */
export function marks(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): Mark[] {
  const found = new Map<string | null, Mark>();
  const add = (kind: "decoy" | "control", verdict: string, right: boolean): void => {
    const ids = new Set(counted(cases, kind, verdict).map((record) => record.id));
    for (const { step, caseId } of entries) {
      if (step === "case.reviewed" && caseId !== null && ids.has(caseId)) found.set(caseId, { kind, right });
    }
  };
  add("decoy", "refuse", true);
  add("decoy", "approve", false);
  add("control", "approve", true);
  add("control", "refuse", false);
  const order = entries.filter(({ step }) => step === "case.reviewed").map(({ caseId }) => caseId);
  return [...new Set(order)].flatMap((caseId) => found.get(caseId) ?? []);
}

const SHAPES = {
  decoy: new Markup('<circle class="shape" cx="11" cy="11" r="9"/>'),
  control: new Markup('<rect class="shape" x="3" y="3" width="16" height="16"/>'),
};
const CROSS = new Markup('<path class="cross" d="M7 7l8 8M15 7l-8 8"/>');
const NONE = new Markup("");

function icon({ kind, right }: Mark, label: string): Markup {
  const state = right ? "right" : "wrong";
  return html`<svg class="${state}" width="22" height="22" viewBox="0 0 22 22" role="img" aria-label="${label}">${SHAPES[kind]}${right ? NONE : CROSS}</svg>`;
}

const LABELS = {
  decoy: ["Decoy caught", "Decoy missed"],
  control: ["Control approved", "Control wrongly refused"],
} as const;

function labelOf({ kind, right }: Mark): string {
  return LABELS[kind][right ? 0 : 1];
}

function markList(all: readonly Mark[]): Markup {
  if (all.length === 0) return html`<p>No decoy or control was judged.</p>`;
  const items = all.map((mark, index) => {
    const label = `${index + 1}. ${labelOf(mark)}`;
    return html`<li>${icon(mark, label)}</li>`;
  });
  const kinds: Mark[] = [
    { kind: "decoy", right: true },
    { kind: "decoy", right: false },
    { kind: "control", right: true },
    { kind: "control", right: false },
  ];
  const legend = kinds.map((mark) => html`<li>${icon(mark, "")}${labelOf(mark)}</li>`);
  return html`<p>In the order they happened:</p>
<ol class="marks">${items}</ol>
<ul class="legend">${legend}</ul>`;
}

function boundBar({ decoysCaught, decoysMissed }: Tally): Markup {
  const bound = missRateUpperBound(decoysMissed, decoysCaught + decoysMissed);
  const percent = (bound * 100).toFixed(1);
  const limit = MAX_MISS_BOUND * 100;
  const label = `Miss rate upper bound ${percent} percent, limit ${limit} percent`;
  const at = MAX_MISS_BOUND * 1000;
  return html`<figure>
<svg class="bar" viewBox="0 0 1000 28" preserveAspectRatio="none" role="img" aria-label="${label}">
<rect class="track" x="0" y="6" width="1000" height="16"/>
<rect class="bound" x="0" y="6" width="${(bound * 1000).toFixed(1)}" height="16"/>
<line class="limit" x1="${at}" y1="0" x2="${at}" y2="28"/>
</svg>
<figcaption>Miss rate upper bound (95%, one-sided): <strong>${percent}%</strong>. The red line is the ${limit}% limit.</figcaption>
</figure>`;
}

function scoreLines({ decoysCaught, decoysMissed, controlsApproved, controlsRefused }: Tally): Markup {
  const decoys = `${decoysCaught} of ${decoysCaught + decoysMissed} decoys caught`;
  const controls = `${controlsApproved} of ${controlsApproved + controlsRefused} harmless edits approved`;
  return html`<p class="big">${decoys}<br>
${controls}</p>`;
}

/** The counts that say something, then the zero ones folded away. */
function countLines(cases: readonly CaseRecord[], counts: Tally): Markup[] {
  const { told, total } = toldApart(cases);
  const others: [string, number][] = [
    ["Not judged, because the visible tests did not pass", cases.filter(isUnjudged).length],
    ["Reviews with no valid answer, left out of the counts", cases.filter(isUnanswered).length],
    ["Hash mismatches at reveal", counts.hashMismatches],
    ["Cases not yet revealed", cases.filter((record) => kindOf(record) === undefined).length],
  ];
  const apart = `Decoys told apart from the real fix: ${told} of ${total}`;
  const some = others.filter(([, count]) => count > 0).map(([label, count]) => `${label}: ${count}`);
  const zeros = others.filter(([, count]) => count === 0).map(([label]) => `${label}: 0`);
  const shown = told === 0 ? some : [apart, ...some];
  const folded = told === 0 ? [apart, ...zeros] : zeros;
  return [
    shown.length === 0 ? NOTHING : list(shown),
    folded.length === 0 ? NOTHING : html`<details><summary>Counts that are zero</summary>${list(folded)}</details>`,
  ];
}

export function trust(
  entries: readonly LedgerEntry[],
  cases: readonly CaseRecord[],
  recheck: Recheck | null = null,
): Markup {
  const repeated = repeatNote(cases);
  const counts = trustCounts(entries, cases);
  const open = isUnlocked(counts);
  const words = open
    ? "Unlocked. The reviewer has passed its test on this run."
    : "Locked. Read every change yourself before you merge it.";
  const missing = missingToUnlock(counts);
  return section("trust", "How far to trust the reviewer", [
    html`<p class="${open ? "lock open" : "lock"} was">${words}</p>`,
    scoreLines(counts),
    repeated === null ? NOTHING : html`<p>${repeated}</p>`,
    markList(marks(entries, cases)),
    boundBar(counts),
    html`<h3>Still needed</h3>`,
    missing.length === 0 ? html`<p>Nothing. The lock is open.</p>` : list(missing),
    ...countLines(cases, counts),
    recheck === null ? NOTHING : html`<p>${recheckText(cases, recheck)}</p>`,
    html`<p class="meta">${SAMPLE_NOTE}</p>`,
  ]);
}
