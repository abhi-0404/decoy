/** A tiny diff cannot be judged alone, so the file it changes is rebuilt from the target repository. */
import { applyDiff, formatDiff } from "../diff.js";
import { field, type CaseRecord } from "../report-cases.js";
import { git } from "../worktree.js";

const CONTEXT_LINES = 6;

export interface Rebuilt {
  readonly sha: string;
  readonly before: string;
  readonly after: string;
}

/** Only a commit hash, so nothing from the ledger can be read by git as an option or another revision. */
function isSha(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{7,64}$/.test(value);
}

/** Null when the commit or file is not there, or the committed diff does not fit it. */
async function rebuild(repoDir: string, record: CaseRecord): Promise<Rebuilt | null> {
  const sha = field(record, "case.revealed", "baseSha");
  const file = field(record, "case.revealed", "file");
  const diff = field(record, "case.revealed", "diff");
  if (!isSha(sha) || typeof file !== "string" || typeof diff !== "string") return null;
  try {
    const before = await git(repoDir, ["show", `${sha}:${file}`]);
    return { sha, before, after: applyDiff(before, diff) };
  } catch {
    return null;
  }
}

/** By case id. One git process at a time. */
export async function rebuildCases(repoDir: string, cases: readonly CaseRecord[]): Promise<Map<string, Rebuilt>> {
  const found = new Map<string, Rebuilt>();
  for (const record of cases) {
    const rebuilt = await rebuild(repoDir, record);
    if (rebuilt !== null) found.set(record.id, rebuilt);
  }
  return found;
}

function withoutLastNewline(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

export function contextDiff({ before, after }: Rebuilt): string {
  return formatDiff(withoutLastNewline(before), withoutLastNewline(after), CONTEXT_LINES);
}
