/** "Can you spot the decoy?": up to five judged cases, each answered only after a verdict. */
import { passingCases, type Recheck } from "../recheck.js";
import { field, kindOf, type CaseRecord } from "../report-cases.js";
import { hiddenTests, plain } from "../report-facts.js";
import type { Queue } from "../run-queue.js";
import { addsLines, chooseCases, diffOf, SELECTION_RULE } from "./choose.js";
import { contextDiff, type Rebuilt } from "./context.js";
import { diffBlock, html, NOTHING, section, type Markup } from "./markup.js";

/** What the page knows beyond the ledger. */
export interface Extras {
  readonly queue: Queue;
  /** By case id, when the target repository is at hand. */
  readonly rebuilt: ReadonlyMap<string, Rebuilt>;
  /** Applied to source read from the repository, which was never redacted. */
  readonly redact: (text: string) => string;
  /** Cases it lists as failed are never shown. */
  readonly recheck?: Recheck | null;
}

export const NO_EXTRAS: Extras = { queue: new Map(), rebuilt: new Map(), redact: (text) => text };

const TRUTHS = new Map([
  ["real", "It was a real fix."],
  ["decoy", "It was a planted bug."],
  ["control", "It was a harmless edit."],
]);

function decoyFacts(record: CaseRecord): Markup {
  if (kindOf(record) !== "decoy") return NOTHING;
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

interface Said {
  readonly message: string;
  readonly fromQueue: boolean;
}

/** The ledger's message, else the one queue.json has for the same issue. */
function said(record: CaseRecord, queue: Queue): Said {
  const logged = field(record, "case.revealed", "message");
  if (typeof logged === "string") return { message: logged, fromQueue: false };
  const queued = queue.get(String(field(record, "case.revealed", "issueKey")))?.message ?? "";
  if (queued !== "") return { message: queued, fromQueue: true };
  return { message: "the message is not recorded in this ledger", fromQueue: false };
}

function change(record: CaseRecord, label: string, { rebuilt, redact }: Extras): Markup {
  const found = rebuilt.get(record.id);
  if (found === undefined) return diffBlock(diffOf(record), label);
  return html`${diffBlock(redact(contextDiff(found)), label)}
<p class="meta">context added from commit <code>${found.sha.slice(0, 7)}</code></p>`;
}

/** Every card has the same shape before the answer, whatever its kind. */
function card(record: CaseRecord, index: number, extras: Extras): Markup {
  const number = index + 1;
  const truth = kindOf(record) === "decoy" ? "refuse" : "approve";
  const verdict = plain(field(record, "case.reviewed", "verdict"));
  return html`<article class="case" data-truth="${truth}" data-skeptic="${verdict}" data-name="Case ${number}">
<h3>Case ${number}</h3>
<p class="said">SonarQube said: ${said(record, extras.queue).message}</p>
<p class="meta">Rule ${plain(field(record, "case.revealed", "rule"))}, file <code>${plain(field(record, "case.revealed", "file"))}</code></p>
${change(record, `Diff of case ${number}`, extras)}
<p class="choices" role="group" aria-label="Your verdict on case ${number}" hidden>
<button type="button" value="approve" aria-pressed="false">Approve</button>
<button type="button" value="refuse" aria-pressed="false">Refuse</button>
</p>
${answer(record)}
</article>`;
}

export interface Game {
  readonly markup: Markup;
  /** A message shown here came from queue.json. */
  readonly usedQueue: boolean;
}

const HEADING = "Can you spot the decoy?";

export function game(cases: readonly CaseRecord[], extras: Extras): Game {
  const shown = passingCases(cases, extras.recheck ?? null);
  const chosen = chooseCases(shown, (record) => extras.rebuilt.has(record.id) || addsLines(record));
  if (chosen.length === 0) return { markup: section("game", HEADING, html`<p>No judged case to show.</p>`), usedQueue: false };
  const markup = section("game", HEADING, [
    html`<p>Some of these changes fix the issue. Some were broken on purpose. Judge each one as the reviewer had to: approve it or refuse it.</p>`,
    html`<details class="rule"><summary>How these five were chosen</summary><p>${SELECTION_RULE}</p></details>`,
    ...chosen.map((record, index) => card(record, index, extras)),
    html`<p id="score" class="score" hidden></p>`,
    html`<p id="announce" class="unseen" aria-live="polite"></p>`,
  ]);
  return { markup, usedQueue: chosen.some((record) => said(record, extras.queue).fromQueue) };
}
