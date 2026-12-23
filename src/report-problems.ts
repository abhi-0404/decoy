/** What went wrong, split into real problems and notes. Text is returned unescaped, as the ledger holds it. */
import type { JsonRecord } from "./json.js";
import type { LedgerEntry } from "./ledger.js";
import { entriesOf, isUnanswered, isUnjudged, shortRule, type CaseRecord } from "./report-cases.js";
import { plain, shortened } from "./report-facts.js";
import type { Queue } from "./run-queue.js";

/** One issue, with the file and rule when the run knows them. */
export interface Spot {
  readonly issueKey: string;
  /** "file, rule", or null when neither is known. */
  readonly place: string | null;
}

export type FindSpot = (issueKey: string, rule?: unknown, file?: unknown) => Spot;

function textOr(value: unknown, fallback: string | undefined): string | undefined {
  return typeof value === "string" && value !== "" ? value : fallback;
}

function placeOf(file: string | undefined, rule: string | undefined): string | null {
  const parts = [file, rule === undefined ? undefined : shortRule(rule)].filter((part) => part !== undefined);
  return parts.length === 0 ? null : parts.join(", ");
}

/** The ledger is believed before queue.json. */
export function spotFinder(entries: readonly LedgerEntry[], queue: Queue): FindSpot {
  const known = new Map<string, { rule: string | undefined; file: string | undefined }>(queue);
  for (const { data } of entriesOf(entries, "case.fixed", "case.revealed", "issue.parked")) {
    const key = plain(data["issueKey"]);
    const before = known.get(key);
    known.set(key, { rule: textOr(data["rule"], before?.rule), file: textOr(data["file"], before?.file) });
  }
  return (issueKey, rule, file) => {
    const found = known.get(issueKey);
    const name = textOr(file, textOr(found?.file, undefined));
    const broken = textOr(rule, textOr(found?.rule, undefined));
    return { issueKey, place: placeOf(name, broken) };
  };
}

export interface Problem {
  readonly label: string;
  readonly text: string;
  /** Empty for a problem of the whole run. */
  readonly spots: readonly Spot[];
  readonly times: number;
}

export interface Note {
  readonly sentence: string;
  readonly spots: readonly Spot[];
}

export interface Trouble {
  readonly problems: readonly Problem[];
  readonly notes: readonly Note[];
}

interface Raw {
  readonly step: string;
  readonly data: JsonRecord;
}

const RUN_LABELS = new Map([
  ["run.waiting", "Waited"],
  ["run.needs_human", "Needs a human"],
  ["run.error", "Run error"],
  ["run.note", "Run note"],
  ["model.error", "Model error"],
]);

function many(count: number, one: string, more: string): string {
  return `${count} ${count === 1 ? one : more}`;
}

const fixes = (count: number): string => many(count, "fix", "fixes");

function noted(start: string): (raw: Raw) => boolean {
  return ({ step, data }) => step === "issue.note" && String(data["note"]).startsWith(start);
}

interface NoteKind {
  readonly matches: (raw: Raw) => boolean;
  readonly sentence: (count: number) => string;
  /** A note that already explains the same issue, so it is not counted here too. */
  readonly unless?: (raw: Raw) => boolean;
}

const lateDecoy = noted("the search for a decoy passed its time limit");
const lateControl = noted("the search for a control passed its time limit");

const NOTE_KINDS: readonly NoteKind[] = [
  {
    matches: noted("no decoy:"),
    unless: lateDecoy,
    sentence: (count) => `No bug could be planted in ${fixes(count)}, because no test would have caught it.`,
  },
  {
    matches: lateDecoy,
    sentence: (count) => `No bug was planted in ${fixes(count)}, because the search for one ran out of time.`,
  },
  {
    matches: noted("no control:"),
    unless: lateControl,
    sentence: (count) => `No harmless edit could be made in ${fixes(count)}, because none fitted the changed lines.`,
  },
  {
    matches: lateControl,
    sentence: (count) => `No harmless edit was made in ${fixes(count)}, because the search for one ran out of time.`,
  },
  {
    matches: ({ step, data }) => step === "issue.skipped" && data["reason"] === "a pull request exists",
    sentence: (count) => `${many(count, "issue was", "issues were")} skipped, because a pull request already exists.`,
  },
];

function keyOf({ data }: Raw): string {
  return plain(data["issueKey"]);
}

function notesOf(raws: readonly Raw[], find: FindSpot): Note[] {
  return NOTE_KINDS.flatMap(({ matches, unless, sentence }) => {
    const explained = new Set(raws.filter((raw) => unless?.(raw) === true).map(keyOf));
    const keys = [...new Set(raws.filter(matches).map(keyOf))].filter((key) => !explained.has(key));
    return keys.length === 0 ? [] : [{ sentence: sentence(keys.length), spots: keys.map((key) => find(key)) }];
  });
}

function toProblem(raw: Raw, find: FindSpot): Problem {
  const { step, data } = raw;
  const said = data["error"] ?? data["reason"] ?? data["note"];
  const text = plain(typeof said === "string" ? shortened(said) : said);
  const label = RUN_LABELS.get(step);
  if (label !== undefined) return { label, text, spots: [], times: 1 };
  return { label: step.slice("issue.".length), text, spots: [find(keyOf(raw))], times: 1 };
}

/** The same problem on many issues is one. A replayed step repeats its entry, so keys are counted once. */
function grouped(all: readonly Problem[]): Problem[] {
  const groups = new Map<string, Problem>();
  for (const problem of all) {
    const key = JSON.stringify([problem.label, problem.text]);
    const before = groups.get(key);
    const spots = new Map([...(before?.spots ?? []), ...problem.spots].map((spot) => [spot.issueKey, spot]));
    groups.set(key, { ...problem, spots: [...spots.values()], times: (before?.times ?? 0) + 1 });
  }
  return [...groups.values()];
}

function counted(entries: readonly LedgerEntry[], cases: readonly CaseRecord[]): Problem[] {
  const retried = cases.filter((record) => Number(record.steps.get("case.fixed")?.["attempts"]) > 1);
  const rows: [string, number][] = [
    ["Fixes that took more than one attempt", retried.length],
    ["Restarts after an interruption", entries.filter((entry) => entry.step === "run.resumed").length],
    ["Reviews with no valid answer", cases.filter(isUnanswered).length],
    ["Cases not judged because the visible tests failed", cases.filter(isUnjudged).length],
  ];
  return rows.flatMap(([label, count]) => (count === 0 ? [] : [{ label, text: String(count), spots: [], times: 1 }]));
}

export function trouble(entries: readonly LedgerEntry[], cases: readonly CaseRecord[], find: FindSpot): Trouble {
  const steps = [...RUN_LABELS.keys(), "issue.failed", "issue.skipped", "issue.abandoned", "issue.note"];
  const raws = entriesOf(entries, ...steps);
  const isNote = (raw: Raw): boolean => NOTE_KINDS.some((kind) => kind.matches(raw));
  const real = raws.filter((raw) => !isNote(raw)).map((raw) => toProblem(raw, find));
  return { problems: [...grouped(real), ...counted(entries, cases)], notes: notesOf(raws, find) };
}

const NAMED_ISSUES = 3;

type Show = (text: string) => string;

/** "file, rule (KEY)", or the key alone. `show` escapes the ledger's text. */
export function spotName({ issueKey, place }: Spot, show: Show): string {
  return place === null ? show(issueKey) : `${show(place)} (${show(issueKey)})`;
}

function oneIssue({ issueKey, place }: Spot, label: string, text: string, show: Show): string {
  if (place === null) return `${show(issueKey)} (${label}): ${text}`;
  return `${show(place)} (${show(issueKey)}, ${label}): ${text}`;
}

/** One problem as a line that leads with where it happened. */
export function problemLine({ label, text, spots, times }: Problem, show: Show): string {
  const shown = show(text);
  const [first] = spots;
  const repeated = times === 1 ? "" : ` (${times} times)`;
  if (first === undefined) return `${label}: ${shown}${repeated}`;
  if (spots.length === 1) return oneIssue(first, label, shown, show);
  const between = spots.some((spot) => spot.place !== null) ? "; " : ", ";
  const examples = spots.slice(0, NAMED_ISSUES).map((spot) => spotName(spot, show));
  return `${spots.length} issues (${label}): ${shown}, for example ${examples.join(between)}`;
}

/** A note and, below it, the first few places it is about. */
export function noteLines({ sentence, spots }: Note, show: Show): string[] {
  const named = spots.slice(0, NAMED_ISSUES).map((spot) => `  - ${spotName(spot, show)}`);
  const more = spots.length - named.length;
  return [`- ${sentence}`, ...named, ...(more > 0 ? [`  - and ${more} more`] : [])];
}
