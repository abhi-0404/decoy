/** The morning report as one self-contained HTML file, from the ledger alone. */
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Ledger, LedgerEntry } from "../ledger.js";
import { collectCases } from "../report-cases.js";
import { ist, span } from "../report-totals.js";
import { writeAtomic } from "../store.js";
import { game } from "./game.js";
import { header } from "./headline.js";
import { checkIt, lists } from "./lists.js";
import { html, Markup } from "./markup.js";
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

export function renderHtml(entries: readonly LedgerEntry[], { runId, head }: RunProof): string {
  const cases = collectCases(entries);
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
${game(cases)}
${trust(entries, cases)}
${night(entries)}
${lists(entries, cases)}
${checkIt(runId, head)}
</main>
<script>${new Markup(SCRIPT)}</script>
</body>
</html>
`;
  return page.text;
}

export function writeHtmlReport(ledger: Ledger, runId: string, runDir: string): string {
  const path = join(runDir, "morning-report.html");
  writeAtomic(path, renderHtml(ledger.entries(), { runId, head: ledger.head().head }));
  return path;
}
