/** Reads why a Tirion run failed, when the failure is its provider's and not the issue's. */
import { isRecord } from "./json.js";

export interface ProviderFailure {
  /** An outage passes. A refused key or used-up credit needs a human. */
  readonly kind: "outage" | "human";
  readonly detail: string;
}

/** What to look for in an error. Phrases are lower case and match in any case. */
interface Signs {
  readonly phrases: readonly string[];
  /** HTTP statuses, as whole words. */
  readonly statuses?: RegExp;
}

const SEPARATORS = [" ", "_", "-"];
const OPTIONAL_SEPARATORS = ["", ...SEPARATORS];

/** Every first word joined to every second word by every separator. */
function joined(firsts: readonly string[], separators: readonly string[], seconds: readonly string[]): string[] {
  return firsts.flatMap((first) => separators.flatMap((between) => seconds.map((second) => `${first}${between}${second}`)));
}

const API_KEY = joined(["api"], OPTIONAL_SEPARATORS, ["key"]);

/** Looked for first: a used-up account can also answer with a rate limit or a bad request. */
const NEEDS_HUMAN: Signs = {
  phrases: [
    "authentication_error",
    "permission_error",
    ...joined(["invalid ", "invalid x-", "no ", "missing "], [""], API_KEY),
    "unauthorised",
    "unauthorized",
    "credit balance",
    ...joined(["insufficient"], [" ", "_"], ["quota", "credit", "funds"]),
    "billing",
    "payment required",
  ],
  statuses: /\b40[123]\b/,
};
/** The request or the run itself was refused, so waiting would not help. */
const NOT_PASSING: Signs = {
  phrases: [
    "permission_fail",
    "budget_cap",
    "structured_output_invalid",
    "invalid_request_error",
    "prompt is too long",
    ...joined(["context"], SEPARATORS, ["length", "window"]),
    ...joined(["content"], OPTIONAL_SEPARATORS, ["policy", "filter"]),
  ],
};
const OUTAGE: Signs = {
  phrases: [
    "connection_lost",
    "overloaded",
    ...joined(["rate"], OPTIONAL_SEPARATORS, ["limit"]),
    "too many requests",
    ...joined(["service"], OPTIONAL_SEPARATORS, ["unavailable"]),
    "temporarily unavailable",
    "internal server error",
    "bad gateway",
    "gateway timeout",
    "api_error",
    "provider",
    "network",
    ...joined(["connection"], [" "], ["error", "lost", "refused", "reset", "closed", "timed out"]),
    "fetch failed",
    "econnreset",
    "econnrefused",
    "etimedout",
    "enotfound",
    "eai_again",
  ],
  statuses: /\b(429|500|502|503|504|529)\b/,
};

/** The exit code Tirion gives when the provider connection failed after its retries. */
const CONNECTION_LOST_EXIT = 75;
const MAX_DETAIL = 300;

function mentions(text: string, { phrases, statuses }: Signs): boolean {
  const lower = text.toLowerCase();
  return phrases.some((phrase) => lower.includes(phrase)) || statuses?.test(text) === true;
}

/** Every string in a value. Field names are left out, so that a field called "provider" says nothing. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  return isRecord(value) ? Object.values(value).flatMap(strings) : [];
}

/** What the result file says went wrong. Without a result file, standard error is all there is. */
function said(report: unknown, stderr: string): string {
  if (!isRecord(report)) return stderr;
  const { exit_classification: classification, error, outcome } = report;
  return [classification, error, outcome].flatMap(strings).join(" ");
}

export function providerFailure(report: unknown, exitCode: number, stderr: string): ProviderFailure | null {
  const text = said(report, stderr).replace(/\s+/g, " ").trim();
  const detail = text.slice(0, MAX_DETAIL);
  if (mentions(text, NEEDS_HUMAN)) return { kind: "human", detail };
  if (mentions(text, NOT_PASSING)) return null;
  return exitCode === CONNECTION_LOST_EXIT || mentions(text, OUTAGE) ? { kind: "outage", detail } : null;
}
