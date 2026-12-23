/** Which cases the game shows: a fixed rule, so nobody picks them by hand. */
import { byCodeUnit } from "../order.js";
import { counted, field, kindOf, type CaseRecord } from "../report-cases.js";

const SHOWN = 5;
const MAX_DECOYS = 3;

export const SELECTION_RULE =
  "Only cases of this run that the reviewer judged are used. First come two planted bugs of different fault types, " +
  "when the run has them. Then, in turn: more planted bugs the reviewer missed, one planted bug if none is chosen yet, " +
  "harmless edits it wrongly refused, and the smallest diffs, a fault type not yet shown first. " +
  "There are at most three planted bugs and never two cases of the same issue. " +
  "A change that only deletes lines, with no surrounding code to show, is used only when nothing else is left. " +
  "The cases are listed by case id, so the order says nothing.";

export function diffOf(record: CaseRecord): string {
  return String(field(record, "case.revealed", "diff"));
}

function diffSize(record: CaseRecord): number {
  return diffOf(record)
    .split("\n")
    .filter((line) => line.startsWith("+") || line.startsWith("-")).length;
}

/** False for a change that only deletes. */
export function addsLines(record: CaseRecord): boolean {
  return diffOf(record)
    .split("\n")
    .some((line) => line.startsWith("+"));
}

function smallestFirst(records: readonly CaseRecord[]): CaseRecord[] {
  return [...records].sort((a, b) => diffSize(a) - diffSize(b) || byCodeUnit(a.id, b.id));
}

function candidates(cases: readonly CaseRecord[], kind: string, verdict: string): CaseRecord[] {
  const found = counted(cases, kind, verdict).filter((record) => typeof field(record, "case.revealed", "diff") === "string");
  return smallestFirst(found);
}

const isDecoy = (record: CaseRecord): boolean => kindOf(record) === "decoy";
const faultOf = (record: CaseRecord): unknown => field(record, "case.revealed", "faultType");
const issueOf = (record: CaseRecord): unknown => field(record, "case.revealed", "issueKey") ?? record.id;

function isNewFault(record: CaseRecord, picked: readonly CaseRecord[]): boolean {
  const fault = faultOf(record);
  return typeof fault !== "string" || picked.every((other) => faultOf(other) !== fault);
}

function hasRoom(record: CaseRecord, picked: readonly CaseRecord[]): boolean {
  if (picked.length >= SHOWN || picked.some((other) => issueOf(other) === issueOf(record))) return false;
  return !isDecoy(record) || picked.filter(isDecoy).length < MAX_DECOYS;
}

/** Adds cases from the pool one at a time, a new fault type before a repeated one, up to `most` of them. */
function take(picked: CaseRecord[], pool: readonly CaseRecord[], most = SHOWN): void {
  for (let added = 0; added < most; added += 1) {
    const open = pool.filter((record) => hasRoom(record, picked));
    const next = open.find((record) => isNewFault(record, picked)) ?? open[0];
    if (next === undefined) return;
    picked.push(next);
  }
}

/** The first two decoys, in order of preference, that differ in fault type and in issue. */
function differingPair(decoys: readonly CaseRecord[]): CaseRecord[] {
  for (const first of decoys) {
    const second = decoys.find((other) => faultOf(other) !== faultOf(first) && issueOf(other) !== issueOf(first));
    if (second !== undefined) return [first, second];
  }
  return [];
}

interface Pools {
  readonly missed: readonly CaseRecord[];
  readonly decoys: readonly CaseRecord[];
  readonly refused: readonly CaseRecord[];
  readonly everything: readonly CaseRecord[];
}

function poolsOf(cases: readonly CaseRecord[]): Pools {
  const missed = candidates(cases, "decoy", "approve");
  const decoys = [...missed, ...candidates(cases, "decoy", "refuse")];
  const refused = candidates(cases, "control", "refuse");
  const others = ["real", "control"].flatMap((kind) => [
    ...candidates(cases, kind, "approve"),
    ...candidates(cases, kind, "refuse"),
  ]);
  return { missed, decoys, refused, everything: smallestFirst([...decoys, ...others]) };
}

/** `standsAlone` says whether a reader can judge the case from what the card shows. */
export function chooseCases(
  cases: readonly CaseRecord[],
  standsAlone: (record: CaseRecord) => boolean = addsLines,
): CaseRecord[] {
  const { missed, decoys, refused, everything } = poolsOf(cases);
  // A stable sort, so within each half the order of preference is kept.
  const clearFirst = [...decoys].sort((a, b) => Number(standsAlone(b)) - Number(standsAlone(a)));
  const picked: CaseRecord[] = differingPair(clearFirst);
  for (const allowed of [standsAlone, () => true]) {
    take(picked, missed.filter(allowed));
    if (!picked.some(isDecoy)) take(picked, decoys.filter(allowed), 1);
    take(picked, refused.filter(allowed));
    take(picked, everything.filter(allowed));
  }
  return picked.sort((a, b) => byCodeUnit(a.id, b.id));
}
