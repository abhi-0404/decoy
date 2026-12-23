/** The morning report as one self-contained HTML file, from the ledger alone. */
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Ledger, LedgerEntry } from "../ledger.js";
import { readRecheck } from "../recheck.js";
import { collectCases } from "../report-cases.js";
import { ist, span } from "../report-totals.js";
import { readQueue } from "../run-queue.js";
import { writeAtomic } from "../store.js";
import { rebuildCases } from "./context.js";
import { game, NO_EXTRAS, type Extras } from "./game.js";
import { header } from "./headline.js";
import { checkIt, lists } from "./lists.js";
import { html, Markup, NOTHING } from "./markup.js";
import { SCRIPT } from "./script.js";
import { STYLE } from "./style.js";
import { night } from "./timeline.js";
import { trust } from "./trust.js";

function hashOf(content: string): string {
  return "'sha256-" + createHash("sha256").update(content).digest("base64") + "'";
}

/** Nothing may be loaded, and only the style and script written here may apply. */
function policy(): Markup {
  const rules = [
    "default-src 'none'",
    "style-src " + hashOf(STYLE),
    "script-src " + hashOf(SCRIPT),
    "base-uri 'none'",
    "form-action 'none'",
  ];
  // Written as it is: the hashes are our own, and the quotes belong to the policy.
  return new Markup('<meta http-equiv="Content-Security-Policy" content="' + rules.join("; ") + '">');
}

export interface RunProof {
  readonly runId: string;
  readonly head: string;
}

const QUEUE_NOTE =
  "This ledger does not record every SonarQube message shown in the game. The missing ones come from queue.json in the run folder, for the same issue key.";

function queueNote(used: boolean): Markup {
  return used ? html`<p class="meta">${QUEUE_NOTE}</p>` : NOTHING;
}

export function renderHtml(entries: readonly LedgerEntry[], { runId, head }: RunProof, extras: Extras = NO_EXTRAS): string {
  const cases = collectCases(entries);
  const played = game(cases, extras);
  const times = span(entries);
  const date = times === null ? "date unknown" : ist(times.first).slice(0, 10);
  const page = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${policy()}
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Morning report, ${date}</title>
<style>${new Markup(STYLE)}</style>
</head>
<body>
<main>
${header(entries)}
${played.markup}
${trust(entries, cases, extras.recheck)}
${night(entries)}
${lists(entries, cases, extras.queue)}
${checkIt(runId, head)}
${queueNote(played.usedQueue)}
</main>
<script>${new Markup(SCRIPT)}</script>
</body>
</html>
`;
  return page.text;
}

/** `repoDir` is the target repository, when the config names one. It is only read. */
export async function writeHtmlReport(ledger: Ledger, runId: string, runDir: string, repoDir?: string): Promise<string> {
  const path = join(runDir, "morning-report.html");
  const entries = ledger.entries();
  const extras: Extras = {
    queue: readQueue(ledger, runDir),
    rebuilt: repoDir === undefined ? new Map() : await rebuildCases(repoDir, collectCases(entries)),
    redact: (text) => ledger.redacted(text),
    recheck: readRecheck(runDir, entries),
  };
  writeAtomic(path, renderHtml(entries, { runId, head: ledger.head().head }, extras));
  return path;
}
