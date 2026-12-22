import { describe, expect, it } from "vitest";
import { applyEdit, findFaults, findHarmlessEdits, hasSyntaxErrors, type FaultType } from "../src/edits.js";
import { commitment, makeControl, makeDecoy, type CommittedCase } from "../src/inspector.js";
import { seededRandom, shuffle } from "../src/random.js";
import type { TestResult, TestRunner } from "../src/testrun.js";

const faultsOn = (source: string, line = 1) => findFaults(source, new Set([line]), "a.ts");
const mutants = (source: string, type: FaultType) =>
  faultsOn(source)
    .filter((fault) => fault.type === type)
    .map((fault) => applyEdit(source, fault));

describe("fault types", () => {
  it.each<[FaultType, string, string]>([
    ["arithmetic", "const x = a + b;", "const x = a - b;"],
    ["arithmetic", "const x = a * b;", "const x = a / b;"],
    ["logical", "const x = a && b;", "const x = a || b;"],
    ["logical", "const x = a || b;", "const x = a && b;"],
    ["comparison", "const x = a < b;", "const x = a <= b;"],
    ["comparison", "const x = a === b;", "const x = a !== b;"],
    ["negation", "const x = !a;", "const x = a;"],
    ["negation", "if (a) b = 1;", "if (!(a)) b = 1;"],
    ["negation", "const x = a ? 1 : 2;", "const x = !(a) ? 1 : 2;"],
    ["statement-removal", "save(a);", ";"],
    ["statement-removal", "if (a) save(a);", "if (a) ;"],
  ])("%s: %s", (type, source, expected) => {
    expect(mutants(source, type)).toContain(expected);
  });

  it("removes return, throw, break and continue", () => {
    const source = "function f() { for (;;) { break; continue; } throw e; return 1; }";
    expect(mutants(source, "statement-removal")).toHaveLength(4);
  });

  it("only touches the given lines", () => {
    const source = "const x = a + b;\nconst y = c + d;";
    expect(findFaults(source, new Set([2]), "a.ts").map((fault) => applyEdit(source, fault))).toEqual([
      "const x = a + b;\nconst y = c - d;",
    ]);
  });
});

describe("harmless edits", () => {
  const edited = (source: string) => findHarmlessEdits(source, new Set([1]), "a.ts").map((edit) => applyEdit(source, edit));

  it("mirrors comparisons of plain operands and adds parentheses", () => {
    expect(edited("const x = a < 2;")).toEqual(["const x = (a < 2);", "const x = 2 > a;"]);
  });

  it("does not reorder operands that could have side effects", () => {
    expect(edited("f() === g();")).toEqual([]);
  });
});

describe("syntax check", () => {
  it("detects broken source", () => {
    expect(hasSyntaxErrors("const x = ;", "a.ts")).toBe(true);
    expect(hasSyntaxErrors("const x = 1;", "a.ts")).toBe(false);
  });

  it.each<[string, string, boolean]>([
    ["a.tsx", "const x = <div>{a}</div>;", false],
    ["a.jsx", "const x = <div>{a}</div>;", false],
    ["a.ts", "const x = <div>{a}</div>;", true],
    ["a.ts", "const x = <number>a;", false],
    ["a.tsx", "const x = <number>a;", true],
    ["a.js", "const x = 1;", false],
    ["a.js", "const x: number = 1;", true],
    ["a.mjs", "export const x = 1;", false],
  ])("reads %s by its own rules: %s", (file, source, broken) => {
    expect(hasSyntaxErrors(source, file)).toBe(broken);
  });

  it("finds faults inside JSX in a .tsx file", () => {
    const source = "const x = <div>{a && b}</div>;";
    const found = findFaults(source, new Set([1]), "a.tsx").map((fault) => applyEdit(source, fault));
    expect(found).toContain("const x = <div>{a || b}</div>;");
  });
});

const fix = {
  file: "src/f.ts",
  before: "export function f(a: number, b: number) {\n  return a;\n}",
  after: "export function f(a: number, b: number) {\n  return a + b;\n}",
};

const passing: TestResult = { passed: true, failingFiles: [] };
const failing: TestResult = { passed: false, failingFiles: ["tests/z.test.ts", "tests/a.test.ts"] };

/** The fix itself passes. Other sources get the given verdict. */
function runner(mutant: (source: string) => TestResult, seen: string[] = []): TestRunner {
  return async (source) => {
    if (source === fix.after) return passing;
    seen.push(source);
    return mutant(source);
  };
}

describe("makeDecoy", () => {
  it("returns a caught fault on a changed line and hides the failing tests", async () => {
    const decoy = await makeDecoy(fix, { seed: "s", runTests: runner(() => failing) });
    expect(decoy?.line).toBe(2);
    expect(decoy?.source).not.toBe(fix.after);
    expect(decoy?.hiddenTests).toEqual(["tests/a.test.ts", "tests/z.test.ts"]);
  });

  it("tries the next fault when tests do not notice one", async () => {
    const seen: string[] = [];
    const onlyRemoval = (source: string) => (source.includes("a + b") || source.includes("a - b") ? passing : failing);
    const decoy = await makeDecoy(fix, { seed: "s", runTests: runner(onlyRemoval, seen) });
    expect(decoy?.faultType).toBe("statement-removal");
    expect(seen.at(-1)).toBe(decoy?.source);
  });

  it("repeats its choice for the same seed", async () => {
    const choose = async (seed: string) => (await makeDecoy(fix, { seed, runTests: runner(() => failing) }))?.faultType;
    expect(await choose("one")).toBe(await choose("one"));
    const all = await Promise.all(Array.from({ length: 20 }, (_, n) => choose(`seed-${n}`)));
    expect(new Set(all).size).toBe(2);
  });

  it("returns null when no fault is caught, or a run crashes without a failing file", async () => {
    expect(await makeDecoy(fix, { seed: "s", runTests: runner(() => passing) })).toBeNull();
    const crash = runner(() => ({ passed: false, failingFiles: [] }));
    expect(await makeDecoy(fix, { seed: "s", runTests: crash })).toBeNull();
  });

  it("refuses a fix that already fails", async () => {
    await expect(makeDecoy(fix, { seed: "s", runTests: async () => failing })).rejects.toThrow("full tests");
  });
});

describe("makeControl", () => {
  it("returns an edit that passes the full tests", async () => {
    const control = await makeControl(fix, { seed: "s", runTests: runner(() => passing) });
    expect(control).toEqual({ source: fix.after.replace("a + b", "(a + b)"), line: 2 });
  });

  it("returns null when the edit fails the tests or none exists", async () => {
    expect(await makeControl(fix, { seed: "s", runTests: runner(() => failing) })).toBeNull();
    const imports = { file: "a.ts", before: "", after: 'import "x";' };
    expect(await makeControl(imports, { seed: "s", runTests: async () => passing })).toBeNull();
  });
});

describe("commitment", () => {
  const value: CommittedCase = { id: "c1", kind: "decoy", source: "x", faultType: "logical" };

  it("is a SHA-256 that reveals reproduce", () => {
    expect(commitment(value, "n")).toMatch(/^[0-9a-f]{64}$/);
    expect(commitment({ faultType: "logical", source: "x", kind: "decoy", id: "c1" }, "n")).toBe(commitment(value, "n"));
  });

  it.each<Partial<CommittedCase>>([{ kind: "real" }, { source: "y" }, { id: "c2" }, { faultType: null }])(
    "changes with %o",
    (change) => {
      expect(commitment({ ...value, ...change }, "n")).not.toBe(commitment(value, "n"));
    },
  );

  it("changes with the nonce", () => {
    expect(commitment(value, "m")).not.toBe(commitment(value, "n"));
  });
});

describe("seeded random", () => {
  it("repeats for a seed and stays in range", () => {
    const first = seededRandom("s");
    const second = seededRandom("s");
    const values = Array.from({ length: 50 }, () => first());
    expect(values).toEqual(Array.from({ length: 50 }, () => second()));
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(shuffle([1, 2, 3], seededRandom("s")).sort()).toEqual([1, 2, 3]);
  });
});
