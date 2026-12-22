import type { ModelProvider } from "@future-agi/omega-core";
import { answerObject, askAgent, oneLine, type Usage } from "./ask.js";

export interface CaseFact {
  readonly caseId: string;
  readonly kind: string;
  readonly rule: string;
  readonly file: string;
  readonly verdict: string;
  readonly answered: boolean;
  readonly testsPassed: boolean;
  readonly hashMatches: boolean;
}

/** Computed by code. The Reporter is told nothing else. */
export interface RunFacts {
  readonly stopReason: string;
  readonly numbers: Readonly<Record<string, number>>;
  readonly cases: readonly CaseFact[];
}

export interface Summary extends Usage {
  readonly summary: string;
  /** False when the template sentence is used. */
  readonly answered: boolean;
}

export const MAX_WORDS = 120;

const INSTRUCTIONS = [
  "You are the Reporter. You write the summary at the top of a morning report about an unattended run.",
  `Write at most ${MAX_WORDS} words of plain prose.`,
  "Use only the facts given. Every number you write must appear in them. Write numbers as digits and calculate nothing.",
  'Answer with only this JSON: {"summary":"text"}',
].join("\n");

const SMALL_WORDS = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");
/** Amounts in words that are not checked one by one, so a summary that uses one is rejected. */
const OTHER_AMOUNTS =
  /\b(thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|dozen|half|twice|thrice|double|triple)s?\b/i;

/** Rule names, file paths and case ids hold digits that are not amounts. */
function withoutNames(text: string, facts: RunFacts): string {
  const names = facts.cases.flatMap((item) => [item.rule, item.rule.split(":").at(-1) ?? "", item.file, item.caseId]);
  return [...names, ...(facts.stopReason.match(/\S*\d\S*/g) ?? [])]
    .filter((name) => /\D/.test(name))
    .sort((a, b) => b.length - a.length)
    .reduce((out, name) => out.replaceAll(name, " "), text);
}

function numbersIn(text: string): number[] {
  const digits = text.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(?:\.\d+)?/g) ?? [];
  const words = text.toLowerCase().match(/\b[a-z]+\b/g) ?? [];
  const spelled = words.map((word) => SMALL_WORDS.indexOf(word)).filter((value) => value >= 0);
  return [...digits.map(Number), ...spelled];
}

export function acceptableSummary(summary: string, facts: RunFacts): boolean {
  if (summary === "" || summary.split(" ").length > MAX_WORDS) return false;
  const known = new Set(Object.values(facts.numbers));
  const text = withoutNames(summary, facts);
  return !OTHER_AMOUNTS.test(text) && numbersIn(text).every((value) => known.has(value));
}

export function templateSummary(facts: RunFacts): string {
  const value = (name: string): number => facts.numbers[name] ?? 0;
  return [
    `Run stopped: ${facts.stopReason}.`,
    `Issues handled: ${value("issuesHandled")}, pull requests: ${value("pullRequests")}, parked for a human: ${value("parked")}.`,
    `Decoys caught: ${value("decoysCaught")}, missed: ${value("decoysMissed")}.`,
    `Controls approved: ${value("controlsApproved")}, refused: ${value("controlsRefused")}.`,
  ].join(" ");
}

export async function askReporter(facts: RunFacts, model: ModelProvider): Promise<Summary> {
  const role = { id: "reporter", name: "Reporter", instructions: INSTRUCTIONS };
  const { content, inputTokens, outputTokens } = await askAgent(model, role, JSON.stringify(facts));
  const text = content === null ? undefined : answerObject(content)?.["summary"];
  const summary = typeof text === "string" ? oneLine(text.replace(/[<>[\]`|#]/g, ""), 2000) : "";
  const answered = acceptableSummary(summary, facts);
  return { summary: answered ? summary : templateSummary(facts), answered, inputTokens, outputTokens };
}
