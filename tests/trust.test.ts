import { describe, expect, it } from "vitest";
import { isUnlocked, missRateUpperBound, tally, type Tally } from "../src/trust.js";

const counts = (caught: number, missed: number): Tally => ({
  decoysCaught: caught,
  decoysMissed: missed,
  controlsApproved: 0,
  controlsRefused: 0,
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
    const answered = true;
    expect(
      tally([
        { kind: "decoy", verdict: "refuse", answered },
        { kind: "decoy", verdict: "approve", answered },
        { kind: "control", verdict: "approve", answered },
        { kind: "control", verdict: "refuse", answered },
        { kind: "real", verdict: "approve", answered },
      ]),
    ).toEqual({ decoysCaught: 1, decoysMissed: 1, controlsApproved: 1, controlsRefused: 1 });
  });

  it("never counts an outage as a caught decoy or a refused control", () => {
    const outages = Array.from({ length: 29 }, () => ({ kind: "decoy", verdict: "refuse", answered: false }) as const);
    const result = tally([...outages, { kind: "control", verdict: "refuse", answered: false }]);
    expect(result).toEqual(counts(0, 0));
    expect(isUnlocked(result)).toBe(false);
  });
});
