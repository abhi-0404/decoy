/** "The night": one row per role from the first entry to the last, in IST, drawn as inline SVG. */
import { isRecord } from "../json.js";
import type { LedgerEntry } from "../ledger.js";
import { plain, shortened } from "../report-facts.js";
import { ist, span } from "../report-totals.js";
import { html, list, NOTHING, section, type Markup } from "./markup.js";

const ROLES = ["Scout", "Tirion", "Inspector", "Skeptic", "SonarQube"] as const;
type Role = (typeof ROLES)[number];

const STEP_ROLES = new Map<string, Role>([
  ["scout.decided", "Scout"],
  ["tirion.run", "Tirion"],
  ["case.committed", "Inspector"],
  ["case.revealed", "Inspector"],
  ["case.reviewed", "Skeptic"],
  ["case.reworkReviewed", "Skeptic"],
  ["case.gateReviewed", "Skeptic"],
  ["case.gate", "SonarQube"],
  ["case.regate", "SonarQube"],
]);

export interface Event {
  readonly time: number;
  readonly role: Role;
}

/** Something a reader has to notice, labeled on the drawing and listed below it. */
export interface Flag {
  readonly time: number;
  readonly label: string;
  readonly detail: string;
  /** Null for a flag of the whole run. */
  readonly role: Role | null;
}

export function events(entries: readonly LedgerEntry[]): Event[] {
  return entries.flatMap(({ step, time }) => {
    const role = STEP_ROLES.get(step);
    const at = Date.parse(time);
    return role === undefined || Number.isNaN(at) ? [] : [{ time: at, role }];
  });
}

interface FlagKind {
  readonly name: string;
  readonly detail: string;
  readonly role: Role | null;
}

function flagKind({ step, data }: LedgerEntry): FlagKind | null {
  const record = isRecord(data) ? data : {};
  const why = shortened(plain(record["reason"] ?? record["error"] ?? ""));
  if (step === "run.waiting") return { name: "wait", detail: why, role: null };
  if (step === "run.needs_human") return { name: "needs a human", detail: why, role: null };
  if (step === "run.resumed") return { name: "restart", detail: "the run carried on after a stop", role: null };
  const isGate = step === "case.gate" || step === "case.regate";
  if (!isGate || record["status"] !== "ERROR") return null;
  return { name: "gate failed", detail: "the quality gate failed", role: "SonarQube" };
}

export function flags(entries: readonly LedgerEntry[]): Flag[] {
  const seen = new Map<string, number>();
  return entries.flatMap((entry) => {
    const kind = flagKind(entry);
    const time = Date.parse(entry.time);
    if (kind === null || Number.isNaN(time)) return [];
    const number = (seen.get(kind.name) ?? 0) + 1;
    seen.set(kind.name, number);
    return [{ time, label: `${kind.name} ${number}`, detail: kind.detail, role: kind.role }];
  });
}

const WIDTH = 900;
const LEFT = 90;
const RIGHT = 840;
const LANE = 16;
const ROW = 34;
const CHAR = 7.5;

type Scale = (time: number) => number;

interface Placed extends Flag {
  readonly x: number;
  readonly lane: number;
}

/** Each label takes the first lane where it does not cover the one before. */
function place(all: readonly Flag[], x: Scale): Placed[] {
  const ends: number[] = [];
  return all.map((flag) => {
    const at = x(flag.time);
    const half = (flag.label.length * CHAR) / 2;
    const free = ends.findIndex((end) => end < at - half);
    const lane = free === -1 ? ends.length : free;
    ends[lane] = at + half + 4;
    return { ...flag, x: at, lane };
  });
}

const rowY = (top: number, role: Role): number => top + ROLES.indexOf(role) * ROW + ROW / 2;

function flagShape(flag: Placed, top: number): Markup {
  const x = flag.x.toFixed(1);
  const y = 12 + flag.lane * LANE;
  const bottom = flag.role === null ? top + ROLES.length * ROW : rowY(top, flag.role);
  const cross =
    flag.role === null
      ? NOTHING
      : html`<path class="cross wrong" d="M${x} ${bottom - 7}l7 7l-7 7l-7 -7z"/>`;
  return html`<line class="flag" x1="${x}" y1="${y + 4}" x2="${x}" y2="${bottom}"/>${cross}
<text class="flagged" x="${x}" y="${y}" text-anchor="middle">${flag.label}</text>`;
}

function row(role: Role, top: number): Markup {
  const y = rowY(top, role);
  return html`<line class="row" x1="${LEFT}" y1="${y}" x2="${RIGHT}" y2="${y}"/><text x="0" y="${y + 4}">${role}</text>`;
}

function axis(first: number, last: number, x: Scale, y: number): Markup[] {
  return [0, 1, 2, 3, 4].map((part) => {
    const time = first + ((last - first) * part) / 4;
    const anchor = part === 4 ? "end" : "middle";
    return html`<text x="${x(time).toFixed(1)}" y="${y}" text-anchor="${anchor}">${ist(time).slice(11)}</text>`;
  });
}

function drawing(entries: readonly LedgerEntry[], first: number, last: number): Markup {
  const x: Scale = (time) => LEFT + ((time - first) / Math.max(1, last - first)) * (RIGHT - LEFT);
  const placed = place(flags(entries), x);
  const top = 8 + (1 + Math.max(-1, ...placed.map((flag) => flag.lane))) * LANE;
  const height = top + ROLES.length * ROW + 24;
  const marked = events(entries).map(
    ({ time, role }) => html`<circle cx="${x(time).toFixed(1)}" cy="${rowY(top, role)}" r="4"/>`,
  );
  const description = `From ${ist(first)} to ${ist(last)}. The counts and times are listed below the drawing.`;
  return html`<div class="scroll" tabindex="0" role="region" aria-label="Timeline, scrolls sideways">
<svg class="timeline" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-labelledby="night-title night-desc">
<title id="night-title">Timeline of the night by role</title>
<desc id="night-desc">${description}</desc>
${ROLES.map((role) => row(role, top))}
${marked}
${placed.map((flag) => flagShape(flag, top))}
${axis(first, last, x, height - 6)}
</svg>
</div>`;
}

function roleLine(all: readonly Event[], role: Role): string {
  const times = all.filter((event) => event.role === role).map((event) => event.time);
  if (times.length === 0) return `${role}: no events`;
  const noun = times.length === 1 ? "event" : "events";
  return `${role}: ${times.length} ${noun}, from ${ist(Math.min(...times))} to ${ist(Math.max(...times))}`;
}

function inWords(entries: readonly LedgerEntry[]): Markup {
  const all = events(entries);
  const noted = flags(entries).map((flag) => `${flag.label}, ${ist(flag.time)}: ${flag.detail}`);
  const notes = noted.length === 0 ? html`<p>No waits, restarts or gate failures.</p>` : list(noted);
  return html`<details>
<summary>The night in words</summary>
${list(ROLES.map((role) => roleLine(all, role)))}
${notes}
</details>`;
}

export function night(entries: readonly LedgerEntry[]): Markup {
  const times = span(entries);
  if (times === null) return section("night", "The night", html`<p>The ledger has no times.</p>`);
  return section("night", "The night", [
    html`<p class="meta">All times are IST. A dot is one event.</p>`,
    drawing(entries, times.first, times.last),
    inWords(entries),
  ]);
}
