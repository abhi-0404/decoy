/** The pull request body. Only facts the program holds, and outside text only as code. */
import type { RunFacts } from "./fixer.js";
import { codeBlock, codeSpan } from "./markdown.js";
import type { SonarIssue } from "./sonar.js";
import { clip } from "./tirion-note.js";
import { isUnlocked, type Tally } from "./trust.js";

export interface BodyFacts {
  readonly issue: SonarIssue;
  /** From the Scout. Empty when it gave no answer. */
  readonly keep: string;
  /** The run that made the published file. */
  readonly run: RunFacts;
  /** Why the Skeptic approved it. */
  readonly reason: string;
  /** Why the first fix was refused, when the published one is its rework. */
  readonly refusal?: string;
  /** Revealed cases of the whole night. */
  readonly trust: Tally;
}

const MAX_MESSAGE = 600;
const WRAP = /(.{1,80})(?:\s+|$)/g;

/** Code blocks do not wrap on their own. */
function quoted(message: string): string[] {
  const lines = clip(message.trim(), MAX_MESSAGE)
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(WRAP, "$1\n").trimEnd());
  return codeBlock("text", lines.join("\n"));
}

function testLine(count: number | undefined): string {
  if (count === undefined) return "- Full tests: passed, count not recorded.";
  return `- Full tests: ${count} passed.`;
}

function trustLine(trust: Tally): string {
  const controls = trust.controlsApproved + trust.controlsRefused;
  const decoys = `decoys ${trust.decoysCaught} caught and ${trust.decoysMissed} missed`;
  const approved = `controls approved ${trust.controlsApproved} of ${controls}`;
  return `Trust so far tonight: ${decoys}, ${approved}, ${isUnlocked(trust) ? "UNLOCKED" : "LOCKED"}.`;
}

function quotedReason(reason: string): string {
  return reason === "" ? "not recorded" : codeSpan(reason);
}

function skepticLines(reason: string, refusal: string | undefined): string[] {
  if (refusal === undefined) return [`- Skeptic: approved. Reason: ${quotedReason(reason)}`];
  return [
    `- Skeptic: refused once, approved after a rework. First reason: ${quotedReason(refusal)}`,
    `- Reason for the approval: ${quotedReason(reason)}`,
  ];
}

export function pullBody({ issue, keep, run, reason, refusal, trust }: BodyFacts): string {
  return [
    "## What SonarQube said",
    "",
    codeSpan(issue.message),
    "",
    `Rule ${codeSpan(issue.rule)}, file ${codeSpan(issue.file)}, line ${issue.line ?? "not given"}.`,
    "",
    "## What must not change",
    "",
    keep === "" ? "The Scout gave no answer." : codeSpan(keep),
    "",
    "## What Tirion said",
    "",
    ...(run.message === undefined ? ["No final message was recorded."] : quoted(run.message)),
    "",
    "## Checks",
    "",
    testLine(run.passedCount),
    ...skepticLines(reason, refusal),
    "",
    trustLine(trust),
    "",
    "Nothing here merges itself. A human reviews and merges.",
  ].join("\n");
}
