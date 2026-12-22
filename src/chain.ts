import { createHash } from "node:crypto";
import { isRecord, parseJson } from "./json.js";
import type { LedgerEntry } from "./ledger.js";

/** What the first line of a ledger gives as the hash of the line before it. */
export const FIRST_PREV = "0".repeat(64);

export function lineHash(line: string): string {
  return createHash("sha256").update(line).digest("hex");
}

/** The raw lines of a ledger. The newline that ends the file starts no line. */
export function rawLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function toEntry(line: string): LedgerEntry | null {
  const parsed = parseJson(line);
  if (!isRecord(parsed) || typeof parsed["step"] !== "string") return null;
  return parsed as unknown as LedgerEntry;
}

/** The hash of the last line, which covers every line before it. */
export function headOf(lines: readonly string[]): string {
  const last = lines.at(-1);
  return last === undefined ? FIRST_PREV : lineHash(last);
}

/** A line cut off by a kill is sound only when the program recorded its hash when it carried on. */
function isRepaired(lines: readonly string[], index: number): boolean {
  const next = lines.slice(index + 1).map(toEntry).find((entry) => entry !== null);
  if (next?.step !== "ledger.repaired" || !isRecord(next.data)) return false;
  const recorded = next.data["lineSha256"];
  return Array.isArray(recorded) && recorded.includes(lineHash(lines[index] as string));
}

function anchorProblem(lines: readonly string[], entry: LedgerEntry, where: string): string[] {
  if (entry.step !== "ledger.anchor" || !isRecord(entry.data)) return [];
  const line = lines[Number(entry.data["entry"]) - 1];
  const sound = line !== undefined && lineHash(line) === entry.data["head"];
  return sound ? [] : [`${where}: the ledger head sent to a pull request no longer matches`];
}

function lineProblems(lines: readonly string[], index: number): string[] {
  const where = `line ${index + 1}`;
  const entry = toEntry(lines[index] as string);
  if (entry === null) return isRepaired(lines, index) ? [] : [`${where}: cannot be read`];
  const expected = headOf(lines.slice(Math.max(0, index - 1), index));
  const broken = entry.prev === expected ? [] : [`${where} (${entry.step}): the chain is broken before this line`];
  return [...broken, ...anchorProblem(lines, entry, where)];
}

export function chainProblems(lines: readonly string[]): string[] {
  return lines.flatMap((_line, index) => lineProblems(lines, index));
}

const ANCHOR = /(?:Ledger entry (\d+)\. )?Ledger head: ([0-9a-f]{64})/g;

/** How many ledger heads the anchors hold. */
export function anchorCount(anchors: string): number {
  return [...anchors.matchAll(ANCHOR)].length;
}

/** Checks heads copied from pull request comments, which the owner of this machine cannot rewrite unseen. */
export function anchorProblems(lines: readonly string[], anchors: string): string[] {
  const hashes = lines.map(lineHash);
  const found = [...anchors.matchAll(ANCHOR)];
  if (found.length === 0) return ["the anchors file holds no ledger head"];
  return found.flatMap(([, entry, head = ""]) => {
    const at = entry === undefined ? hashes.indexOf(head) : Number(entry) - 1;
    return hashes[at] === head ? [] : [`the anchor ${head} is not in this ledger`];
  });
}
