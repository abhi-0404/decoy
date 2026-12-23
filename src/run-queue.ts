/** What the run folder's queue.json says about each issue. It fills gaps that older ledgers leave. */
import { join } from "node:path";
import { isRecord, textOf, type JsonValue } from "./json.js";
import type { Ledger } from "./ledger.js";
import { readJson } from "./store.js";

export interface QueuedIssue {
  readonly rule: string;
  readonly file: string;
  readonly message: string;
}

export type Queue = ReadonlyMap<string, QueuedIssue>;

/** Empty when there is no readable queue. Its text is redacted as the ledger's is. */
export function readQueue(ledger: Ledger, runDir: string): Queue {
  const saved = readJson(join(runDir, "queue.json"));
  const listed: unknown[] = Array.isArray(saved) ? ledger.redacted(saved as JsonValue[]) : [];
  const issues = listed.filter(isRecord);
  return new Map(
    issues.map((issue) => {
      const about = (name: string): string => textOf(issue[name], "");
      return [about("key"), { rule: about("rule"), file: about("file"), message: about("message") }];
    }),
  );
}
