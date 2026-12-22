import { oneLine, type Usage } from "./agents/ask.js";
import type { Config } from "./config.js";
import type { Ledger } from "./ledger.js";
import type { SonarIssue } from "./sonar.js";

export type Subject = { readonly caseId: string } | { readonly issueKey: string } | { readonly runId: string };

/** One agent passing work to another. While reviews run, the summary must say nothing about a case's kind. */
export function handoff(ledger: Ledger, from: string, to: string, subject: Subject, summary: string): void {
  const caseId = "caseId" in subject ? subject.caseId : null;
  ledger.append("handoff", caseId, { from, to, ...subject, summary: oneLine(summary) });
}

/** The issue is left for a human. */
export function park(ledger: Ledger, issue: SonarIssue, reason: string): void {
  const { key: issueKey, rule, file } = issue;
  ledger.append("issue.parked", null, { issueKey, rule, file, reason: oneLine(reason, 1000) });
}

/** Empty when the config gives no prices. The same prices cover all three Gemini agents. */
export function modelCost(config: Config, usage: Usage): { costUsd?: number } {
  const price = config.skeptic;
  if (price === null) return {};
  const input = usage.inputTokens * price.usdPerMillionInputTokens;
  const output = usage.outputTokens * price.usdPerMillionOutputTokens;
  return { costUsd: (input + output) / 1_000_000 };
}
