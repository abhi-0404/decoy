import type { ModelProvider } from "@future-agi/omega-core";
import { answerObject, askAgent, oneLine, type Usage } from "./ask.js";

/** Sentences computed by code, with their units. The Reporter is told nothing else. */
export interface RunFacts {
  readonly stopReason: string;
  readonly ready: readonly string[];
  readonly needsYou: readonly string[];
  readonly reviewer: readonly string[];
  readonly lock: readonly string[];
  /** Issue keys, rules and files, whose digits are not amounts. */
  readonly names: readonly string[];
}

export interface Summary extends Usage {
  readonly summary: string;
  /** False when the template sentence is used. */
  readonly answered: boolean;
}

export const MAX_WORDS = 120;

const INSTRUCTIONS = [
  "You are the Reporter. You write the summary at the top of a morning report about an unattended run.",
  "Write for a tired developer reading it at 7 AM, in short plain sentences.",
  "Say in this order: what is ready to merge, what needs them, how far to trust the reviewer, and why the lock is closed or open.",
  "Say what a number means instead of reciting it. Do not list counts of zero.",
  `Write at most ${MAX_WORDS} words of plain prose.`,
  "Use only the facts given. Every number you write must appear in them. Write numbers as digits and calculate nothing.",
  'Answer with only this JSON: {"summary":"text"}',
].join("\n");

const SMALL_WORDS = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");
/** Amounts in words that are not checked one by one, so a summary that uses one is rejected. */
const OTHER_AMOUNTS =
  /\b(thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|dozen|half|twice|thrice|double|triple)s?\b/i;

/** Rule names, file paths and issue keys hold digits that are not amounts. */
function withoutNames(text: string, facts: RunFacts): string {
  const names = facts.names.flatMap((name) => [name, name.split(":").at(-1) ?? ""]);
  return [...names, ...(facts.stopReason.match(/\S*\d\S*/g) ?? [])]
    .filter((name) => /\D/.test(name))
    .sort((a, b) => b.length - a.length)
    .reduce((out, name) => out.replaceAll(name, " "), text);
}

function factText(facts: RunFacts): string {
  return [
    `Why the run stopped: ${facts.stopReason}`,
    "Ready:",
    ...facts.ready,
    "Needs the developer:",
    ...facts.needsYou,
    "The reviewer:",
    ...facts.reviewer,
    "The lock:",
    ...facts.lock,
  ].join("\n");
}

function numbersIn(text: string): number[] {
  const digits = text.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(?:\.\d+)?/g) ?? [];
  const words = text.toLowerCase().match(/\b[a-z]+\b/g) ?? [];
  const spelled = words.map((word) => SMALL_WORDS.indexOf(word)).filter((value) => value >= 0);
  return [...digits.map(Number), ...spelled];
}

export function acceptableSummary(summary: string, facts: RunFacts): boolean {
  if (summary === "" || summary.split(" ").length > MAX_WORDS) return false;
  const known = new Set(numbersIn(withoutNames(factText(facts), facts)));
  const text = withoutNames(summary, facts);
  return !OTHER_AMOUNTS.test(text) && numbersIn(text).every((value) => known.has(value));
}

export function templateSummary(facts: RunFacts): string {
  const sentences = [...facts.ready, ...facts.needsYou, ...facts.reviewer, ...facts.lock];
  return [`Run stopped: ${facts.stopReason}.`, ...sentences].join(" ");
}

export async function askReporter(facts: RunFacts, model: ModelProvider): Promise<Summary> {
  const role = { id: "reporter", name: "Reporter", instructions: INSTRUCTIONS };
  const { content, inputTokens, outputTokens } = await askAgent(model, role, factText(facts));
  const text = content === null ? undefined : answerObject(content)?.["summary"];
  const summary = typeof text === "string" ? oneLine(text.replace(/[<>[\]`|]/g, ""), 2000) : "";
  const answered = acceptableSummary(summary, facts);
  return { summary: answered ? summary : templateSummary(facts), answered, inputTokens, outputTokens };
}
