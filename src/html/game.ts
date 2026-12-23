/** "Can you spot the decoy?": up to five judged cases, chosen by the fixed rule the page states. */
import { byCodeUnit } from "../order.js";
import { counted, field, kindOf, type CaseRecord } from "../report-cases.js";
import { hiddenTests, plain } from "../report-facts.js";
import { diffBlock, html, NOTHING, section, type Markup } from "./markup.js";

const SHOWN = 5;
const MAX_DECOYS = 3;

export const SELECTION_RULE =
  "How these were chosen, from the cases of this run that the reviewer judged: first decoys it missed (at most three), " +
  "or the smallest decoy if it missed none, then harmless edits it wrongly refused, then the smallest diffs, " +
  "a fault type not yet shown first. Decoys take at most three of the five places while other cases are left. " +
  "They are listed by case id, so the order says nothing.";

function diffOf(record: CaseRecord): string {
  return String(field(record, "case.revealed", "diff"));
}

function diffSize(record: CaseRecord): number {
  return diffOf(record)
    .split("\n")
    .filter((line) => line.startsWith("+") || line.startsWith("-")).length;
}

function smallestFirst(records: readonly CaseRecord[]): CaseRecord[] {
  return [...records].sort((a, b) => diffSize(a) - diffSize(b) || byCodeUnit(a.id, b.id));
}

function candidates(cases: readonly CaseRecord[], kind: string, verdict: string): CaseRecord[] {
  const found = counted(cases, kind, verdict).filter((record) => typeof field(record, "case.revealed", "diff") === "string");
  return smallestFirst(found);
}

const isDecoy = (record: CaseRecord): boolean => kindOf(record) === "decoy";

function isNewFault(record: CaseRecord, picked: readonly CaseRecord[]): boolean {
  const fault = field(record, "case.revealed", "faultType");
  return typeof fault !== "string" || picked.every((other) => field(other, "case.revealed", "faultType") !== fault);
}

/** Adds cases from the pool one at a time while `room` allows, a new fault type before a repeated one. */
function take(picked: CaseRecord[], pool: readonly CaseRecord[], room: (record: CaseRecord) => boolean): void {
  for (;;) {
    const open = pool.filter((record) => !picked.includes(record) && room(record));
    const next = open.find((record) => isNewFault(record, picked)) ?? open[0];
    if (picked.length >= SHOWN || next === undefined) return;
    picked.push(next);
  }
}

export function chooseCases(cases: readonly CaseRecord[]): CaseRecord[] {
  const missed = candidates(cases, "decoy", "approve");
  const decoys = smallestFirst([...missed, ...candidates(cases, "decoy", "refuse")]);
  const refused = candidates(cases, "control", "refuse");
  const others = ["real", "control"].flatMap((kind) => [
    ...candidates(cases, kind, "approve"),
    ...candidates(cases, kind, "refuse"),
  ]);
  const everything = smallestFirst([...decoys, ...others]);
  const picked: CaseRecord[] = [];
  const decoyRoom = (record: CaseRecord): boolean => !isDecoy(record) || picked.filter(isDecoy).length < MAX_DECOYS;
  take(picked, missed, decoyRoom);
  take(picked, decoys, () => !picked.some(isDecoy));
  take(picked, refused, () => true);
  take(picked, everything, decoyRoom);
  take(picked, everything, () => true);
  return picked.sort((a, b) => byCodeUnit(a.id, b.id));
}

const TRUTHS = new Map([
  ["real", "It was a real fix."],
  ["decoy", "It was a planted bug."],
  ["control", "It was a harmless edit."],
]);

function decoyFacts(record: CaseRecord): Markup {
  if (!isDecoy(record)) return NOTHING;
  const tests = hiddenTests(record).map(plain).join(", ");
  return html`<p>Fault type: ${plain(field(record, "case.revealed", "faultType"))}.</p>
<p>Test that catches the bug: <code>${tests === "" ? "not recorded" : tests}</code></p>`;
}

function answer(record: CaseRecord): Markup {
  const verdict = plain(field(record, "case.reviewed", "verdict"));
  return html`<div class="answer">
<p class="result"></p>
<p class="was ${String(kindOf(record))}">${TRUTHS.get(String(kindOf(record))) ?? "unknown"}</p>
<p>The reviewer (the Skeptic) said <strong>${verdict}</strong>: ${plain(field(record, "case.reviewed", "reason"))}</p>
${decoyFacts(record)}
</div>`;
}

/** Every card has the same shape before the answer, whatever its kind. */
function card(record: CaseRecord, index: number): Markup {
  const number = index + 1;
  const message = field(record, "case.revealed", "message");
  const truth = isDecoy(record) ? "refuse" : "approve";
  const verdict = plain(field(record, "case.reviewed", "verdict"));
  const label = `Diff of case ${number}`;
  return html`<article class="case" data-truth="${truth}" data-skeptic="${verdict}" data-name="Case ${number}">
<h3>Case ${number}</h3>
<p class="said">SonarQube said: ${typeof message === "string" ? message : "the message is not recorded in this ledger"}</p>
<p class="meta">Rule ${plain(field(record, "case.revealed", "rule"))}, file <code>${plain(field(record, "case.revealed", "file"))}</code></p>
${diffBlock(diffOf(record), label)}
<p class="choices" role="group" aria-label="Your verdict on case ${number}" hidden>
<button type="button" value="approve" aria-pressed="false">Approve</button>
<button type="button" value="refuse" aria-pressed="false">Refuse</button>
</p>
${answer(record)}
</article>`;
}

export function game(cases: readonly CaseRecord[]): Markup {
  const chosen = chooseCases(cases);
  if (chosen.length === 0) return section("game", "Can you spot the decoy?", html`<p>No judged case to show.</p>`);
  return section("game", "Can you spot the decoy?", [
    html`<p>Some of these changes fix the issue. Some were broken on purpose. Judge each one as the reviewer had to: approve it or refuse it.</p>`,
    html`<p class="rule">${SELECTION_RULE}</p>`,
    ...chosen.map(card),
    html`<p id="score" class="score" hidden>You 0 of 0, the Skeptic 0 of 0</p>`,
    html`<p id="announce" class="unseen" aria-live="polite"></p>`,
  ]);
}
