/** Reads why a Tirion run failed, when the failure is its provider's and not the issue's. */
import { isRecord } from "./json.js";

export interface ProviderFailure {
  /** An outage passes. A refused key or used-up credit needs a human. */
  readonly kind: "outage" | "human";
  readonly detail: string;
}

/** Looked for first: a used-up account can also answer with a rate limit or a bad request. */
const NEEDS_HUMAN =
  /authentication_error|permission_error|invalid (x-)?api[ _-]?key|(no|missing) api[ _-]?key|unauthori[sz]ed|\b40[123]\b|credit balance|insufficient[ _](quota|credits?|funds)|billing|payment required/i;
/** The request or the run itself was refused, so waiting would not help. */
const NOT_PASSING = /permission_fail|budget_cap|structured_output_invalid|invalid_request_error|prompt is too long|context[ _-](length|window)|content[ _-]?(policy|filter)/i;
const OUTAGE =
  /connection_lost|overloaded|rate[ _-]?limit|too many requests|service[ _-]?unavailable|temporarily unavailable|internal server error|bad gateway|gateway timeout|api_error|provider|network|connection (error|lost|refused|reset|closed|timed out)|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|\b(429|500|502|503|504|529)\b/i;

/** The exit code Tirion gives when the provider connection failed after its retries. */
const CONNECTION_LOST_EXIT = 75;
const MAX_DETAIL = 300;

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
  if (NEEDS_HUMAN.test(text)) return { kind: "human", detail };
  if (NOT_PASSING.test(text)) return null;
  return exitCode === CONNECTION_LOST_EXIT || OUTAGE.test(text) ? { kind: "outage", detail } : null;
}
