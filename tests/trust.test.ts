import { describe, expect, it } from "vitest";
import { isUnlocked, missingToUnlock, missRateUpperBound, tally, type RevealedReview, type Tally } from "../src/trust.js";

const counts = (caught: number, missed: number, approved = 10, refused = 0): Tally => ({
  decoysCaught: caught,
  decoysMissed: missed,
  controlsApproved: approved,
  controlsRefused: refused,
  hashMismatches: 0,
});

const review = (kind: RevealedReview["kind"], verdict: RevealedReview["verdict"], more: Partial<RevealedReview> = {}) => ({
  kind,
  verdict,
  answered: true,
  testsPassed: true,
  hashMatches: true,
  ...more,
});

describe("missRateUpperBound", () => {
  it("gives about 9.8% for 0 of 29 and 10.1% for 0 of 28", () => {
    expect(missRateUpperBound(0, 29)).toBeCloseTo(0.0981, 4);
    expect(missRateUpperBound(0, 28)).toBeCloseTo(0.1015, 4);
  });

  it("matches known exact values with misses", () => {
    expect(missRateUpperBound(1, 46)).toBeCloseTo(0.0993, 3);
    expect(missRateUpperBound(5, 10)).toBeCloseTo(0.7776, 3);
  });

  it("is 1 with no evidence or only misses", () => {
    expect(missRateUpperBound(0, 0)).toBe(1);
    expect(missRateUpperBound(3, 3)).toBe(1);
  });

  it.each([[-1, 2], [3, 2], [0.5, 2]])("rejects %d of %d", (misses, total) => {
    expect(() => missRateUpperBound(misses, total)).toThrow(RangeError);
  });
});

describe("lock rules", () => {
  it("unlocks only at a bound of 10% or less", () => {
    expect(isUnlocked(counts(29, 0))).toBe(true);
    expect(isUnlocked(counts(28, 0))).toBe(false);
    expect(isUnlocked(counts(45, 1))).toBe(true);
    expect(isUnlocked(counts(44, 1))).toBe(false);
    expect(isUnlocked(counts(0, 0))).toBe(false);
  });

  it("counts decoys and controls, not real cases", () => {
    expect(
      tally([
        review("decoy", "refuse"),
        review("decoy", "approve"),
        review("control", "approve"),
        review("control", "refuse"),
        review("real", "approve"),
      ]),
    ).toEqual(counts(1, 1, 1, 1));
  });

  it("never counts an outage as a caught decoy or a refused control", () => {
    const outages = Array.from({ length: 29 }, () => review("decoy", "refuse", { answered: false }));
    const result = tally([...outages, review("control", "refuse", { answered: false })]);
    expect(result).toEqual(counts(0, 0, 0, 0));
    expect(isUnlocked(result)).toBe(false);
  });

  it("does not count a case the reviewer never judged because its tests failed", () => {
    const unjudged = { testsPassed: false };
    const result = tally([review("decoy", "refuse", unjudged), review("control", "refuse", unjudged)]);
    expect(result).toEqual(counts(0, 0, 0, 0));
  });

  it("counts a case only when its hash matched, and stays locked after any mismatch", () => {
    const good = [
      ...Array.from({ length: 29 }, () => review("decoy", "refuse")),
      ...Array.from({ length: 10 }, () => review("control", "approve")),
    ];
    expect(isUnlocked(tally(good))).toBe(true);
    const tampered = tally([...good, review("decoy", "refuse", { hashMatches: false })]);
    expect(tampered).toEqual({ ...counts(29, 0), hashMismatches: 1 });
    expect(isUnlocked(tampered)).toBe(false);
    expect(missingToUnlock(tampered).join(" ")).toContain("did not match");
  });

  it("never unlocks a reviewer who refuses everything", () => {
    expect(isUnlocked(counts(100, 0, 0, 100))).toBe(false);
    expect(isUnlocked(counts(29, 0, 9, 0))).toBe(false);
    expect(isUnlocked(counts(29, 0, 8, 2))).toBe(true);
    expect(isUnlocked(counts(29, 0, 7, 3))).toBe(false);
  });

  it("says in plain words what is still missing", () => {
    expect(missingToUnlock(counts(20, 0, 4, 0))).toEqual([
      "9 more decoys judged and caught, with no new miss.",
      "6 more controls judged.",
    ]);
    expect(missingToUnlock(counts(29, 0, 7, 3))).toEqual([
      "A higher control approval rate: 70% now, at least 80% needed.",
    ]);
    expect(missingToUnlock(counts(29, 0))).toEqual([]);
  });
});
