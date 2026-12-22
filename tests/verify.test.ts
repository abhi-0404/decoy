import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { commitment } from "../src/inspector.js";
import type { JsonValue } from "../src/json.js";
import type { LedgerEntry } from "../src/ledger.js";
import { verifyLedger } from "../src/verify.js";

let second = 0;
const entry = (step: string, caseId: string | null, data: JsonValue, time?: string): LedgerEntry => ({
  time: time ?? new Date(Date.UTC(2026, 11, 18, 0, 0, (second += 1))).toISOString(),
  step,
  caseId,
  data,
});

const value = { id: "d1", kind: "decoy", baseSha: "b", diff: "x", faultType: "logical", hiddenTests: ["t"] } as const;
const committed = () => entry("case.committed", "d1", { hash: commitment(value, "n") });
const reviewed = () => entry("case.reviewed", "d1", { verdict: "refuse" });
const revealed = (more: Record<string, JsonValue> = {}) =>
  entry("case.revealed", "d1", {
    kind: "decoy",
    faultType: "logical",
    baseSha: "b",
    diff: "x",
    hiddenTests: ["t"],
    nonce: "n",
    hashMatches: true,
    ...more,
  });

const problems = (...entries: LedgerEntry[]) => verifyLedger(entries).problems;

describe("verifyLedger", () => {
  it("accepts a sound ledger and counts what it checked", () => {
    const result = verifyLedger([
      committed(),
      reviewed(),
      entry("once.result", null, { key: "push:a", value: "1" }),
      revealed(),
    ]);
    expect(result).toEqual({
      problems: [],
      counts: { entries: 4, committed: 1, reviews: 1, revealed: 1, verified: 1, outsideActions: 1 },
    });
  });

  it.each<[string, Record<string, JsonValue>]>([
    ["a changed diff", { diff: "y" }],
    ["a changed base commit", { baseSha: "c" }],
    ["a changed kind", { kind: "control" }],
    ["a changed fault type", { faultType: null }],
    ["a changed nonce", { nonce: "m" }],
    ["changed hidden tests", { hiddenTests: [] }],
  ])("finds %s", (_name, change) => {
    expect(problems(committed(), reviewed(), revealed(change))).toEqual(["case d1: the revealed case does not match its hash"]);
  });

  it("says when a reveal cannot be checked, or has no commitment", () => {
    const bare = () =>
      entry("case.revealed", "d1", { kind: "decoy", faultType: "logical", hiddenTests: ["t"], nonce: "n" });
    expect(problems(committed(), bare())).toEqual(["case d1: cannot be checked, case.revealed has no baseSha, diff"]);
    expect(problems(revealed())).toEqual(["case d1: revealed without a commitment"]);
    expect(problems(committed(), revealed({ hashMatches: false }))).toEqual(["case d1: the run recorded a hash mismatch"]);
  });

  it("finds a review before its commit or after its reveal", () => {
    expect(problems(reviewed(), committed(), revealed())).toEqual(["case d1: reviewed before it was committed"]);
    expect(problems(committed(), revealed(), reviewed())).toEqual(["case d1: reviewed after it was revealed"]);
  });

  it("finds two commitments, two results and a pull request for a decoy", () => {
    const other = () => entry("case.committed", "d1", { hash: "0" });
    expect(problems(committed(), other())).toEqual(["case d1: committed with two different hashes"]);
    const result = () => entry("once.result", null, { key: "pr:a", value: 1 });
    expect(problems(result(), result())).toEqual(['outside action "pr:a" has two results']);
    const pr = () => entry("case.pr", "d1", { url: "u" });
    expect(problems(committed(), revealed(), pr())).toEqual(["case d1: a decoy has a pull request"]);
  });

  it("checks the published seed against the committed SHA-256", () => {
    const start = () => entry("run.start", null, { seedSha256: createHash("sha256").update("s").digest("hex") });
    const stopped = (data: JsonValue) => entry("run.stopped", null, data);
    expect(problems(start(), stopped({ seed: "s" }))).toEqual([]);
    expect(problems(start(), stopped({ seed: "t" }))).toEqual([
      "the seed in run.stopped does not match the SHA-256 in run.start",
    ]);
    expect(problems(start(), stopped({}))).toEqual(["run.stopped has no seed"]);
    expect(problems(stopped({ seed: "s" }))).toEqual(["the seed cannot be checked, run.start has no SHA-256 of it"]);
  });

  it("finds time going backwards", () => {
    const late = entry("run.start", null, {}, "2026-12-19T00:00:00.000Z");
    const early = entry("run.heartbeat", null, {}, "2026-12-18T00:00:00.000Z");
    expect(problems(late, early)).toEqual(["entry 2 (run.heartbeat): time goes backwards"]);
    expect(problems(entry("run.start", null, {}, "soon"))).toEqual(["entry 1 (run.start): time is not readable"]);
  });
});
