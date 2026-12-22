import ts from "typescript";
import { describe, expect, it } from "vitest";
import { changedLines } from "../src/diff.js";
import { applyEdit, findFaults, hasSyntaxErrors, type FaultType } from "../src/edits.js";
import { findHarmlessEdits } from "../src/harmless.js";
import { SAMPLE_FIXES, type SampleFix } from "./fixtures/fixes.js";

const allLines = (source: string) => new Set(source.split("\n").map((_, index) => index + 1));
const mutants = (source: string, type: FaultType) =>
  findFaults(source, allLines(source), "a.ts")
    .filter((fault) => fault.type === type)
    .map((fault) => applyEdit(source, fault));
const edited = (source: string) => findHarmlessEdits(source, allLines(source), "a.ts").map((e) => applyEdit(source, e));

describe("fault shapes", () => {
  it.each<[FaultType, string, string]>([
    ["negation", "if (a) b = 1;", "if (!a) b = 1;"],
    ["negation", "if (a.has(1)) b = 1;", "if (!a.has(1)) b = 1;"],
    ["negation", "if (a < b) c = 1;", "if (a >= b) c = 1;"],
    ["negation", "if (!(a && b)) c = 1;", "if (a && b) c = 1;"],
    ["negation", "const x = !a;", "const x = a;"],
    ["index", "const x = a.at(-1);", "const x = a.at(-2);"],
    ["index", "const x = a.at(-1);", "const x = a.at(0);"],
    ["replace-count", 'const x = a.replaceAll(" ", "-");', 'const x = a.replace(" ", "-");'],
    ["literal", 'const x = a.endsWith("/");', 'const x = a.endsWith(".");'],
    ["literal", 'const x = a.split("ab");', 'const x = a.split("ac");'],
    ["literal", "const x = /\\d+-/.exec(a);", "const x = /\\d*-/.exec(a);"],
    ["dropped-argument", "out.push(a, b);", "out.push(b);"],
    ["dropped-argument", "out.push(a, b);", "out.push(a);"],
    ["dropped-argument", "out.push(\n  a,\n  b,\n);", "out.push(\n  b,\n);"],
    ["swapped-branches", "const x = a ? b : c;", "const x = a ? c : b;"],
    ["swapped-branches", "if (a) {\n  f();\n} else {\n  g();\n}", "if (a) {\n  g();\n} else {\n  f();\n}"],
    ["fallback", "const x = a?.b;", "const x = a.b;"],
    ["fallback", "const x = a?.[0];", "const x = a[0];"],
    ["fallback", "const x = a ?? 0;", "const x = a || 0;"],
    ["fallback", "const x = a ?? 0;", "const x = a ?? 1;"],
    ["boundary", "for (const x of list) f(x);", "for (const x of list.slice(1)) f(x);"],
    ["boundary", "for (const [i, x] of list.entries()) f(i, x);", "for (const [i, x] of list.slice(1).entries()) f(i, x);"],
    ["boundary", "for (let i = 0; i < n; i += 1) f(i);", "for (let i = 1; i < n; i += 1) f(i);"],
    ["statement-removal", "function f() {\n  save();\n  done();\n}", "function f() {\n  done();\n}"],
  ])("%s: %s", (type, source, expected) => {
    expect(mutants(source, type)).toContain(expected);
  });

  it.each(["save(a);", "if (a) save(a);", "function f() {\n  return 1;\n}", "function f() { a(); b(); }"])(
    "never empties a block or splits a line: %s",
    (source) => {
      expect(mutants(source, "statement-removal")).toEqual([]);
    },
  );

  it("keeps replaceAll with a pattern that is not a string", () => {
    expect(mutants('const x = a.replaceAll(/b/g, "");', "replace-count")).toEqual([]);
  });

  it("never drops a ! where that would leave extra parentheses", () => {
    expect(mutants("const x = !(a && b) || c;", "negation")).toEqual([]);
  });
});

describe("control shapes", () => {
  it("renames a local everywhere in its scope", () => {
    const source = "function f(list: number[]) {\n  const result = list.length;\n  return result + result;\n}";
    expect(edited(source)).toContain(
      "function f(list: number[]) {\n  const outcome = list.length;\n  return outcome + outcome;\n}",
    );
  });

  it("extracts a pure expression or a returned value to a const", () => {
    const source = "function totalPrice(a: number, b: number) {\n  return a * b;\n}";
    expect(edited(source)).toContain(
      "function totalPrice(a: number, b: number) {\n  const price = a * b;\n  return price;\n}",
    );
  });

  it.each([
    "function f() {\n  const value = 1;\n  return { value };\n}",
    "export const value = 1;",
    "function f() {\n  const value = 1;\n  eval('value');\n}",
  ])("does not rename where it could change behavior: %s", (source) => {
    expect(edited(source).filter((out) => !out.includes("value"))).toEqual([]);
  });

  it.each([
    ["const last = turns.at(-1);", "const latest = turns.at(-1);"],
    ["const m = re.exec(text);", "const match = re.exec(text);"],
    ["const set = lookup(seq);", "const group = lookup(seq);"],
  ])("gives a renamed local a name a developer would pick: %s", (line, renamedLine) => {
    const source = `function f() {\n  ${line}\n}`;
    expect(edited(source)).toContain(`function f() {\n  ${renamedLine}\n}`);
  });

  it("does not build a name from a function that is called", () => {
    expect(edited("function f() {\n  const gap = measure(1);\n  return gap;\n}").join()).not.toContain("measureGap");
  });

  it("leaves an outer variable of the same name alone", () => {
    const source = "const item = 0;\nfunction f() {\n  const item = 1;\n  return item;\n}\ng(item);";
    expect(edited(source)).toContain("const item = 0;\nfunction f() {\n  const entry = 1;\n  return entry;\n}\ng(item);");
  });

  it("does not move an expression before a call that runs first", () => {
    const source = "function f() {\n  log(next() + count * 2);\n}";
    expect(edited(source)).toEqual([]);
  });

  it("does not move an expression that only runs on one side", () => {
    expect(edited("function f(a?: { b: number }) {\n  send(a && a.b + 1);\n}")).toEqual([]);
  });
});

const ODD = ["!(", "(("];

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** Parentheses around something that the grammar already encloses. */
function isDoubled(node: ts.Node): boolean {
  if (!ts.isParenthesizedExpression(node)) return false;
  const { parent } = node;
  const enclosed = ts.isParenthesizedExpression(parent) || ts.isIfStatement(parent) || ts.isReturnStatement(parent);
  return enclosed || (ts.isVariableDeclaration(parent) && parent.initializer === node);
}

/** Empty statements (a bare ";") and redundant parentheses. */
function oddNodes(source: string): number {
  let found = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isEmptyStatement(node) || isDoubled(node)) found += 1;
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("a.ts", source, ts.ScriptTarget.Latest, true));
  return found;
}

function variants(fix: SampleFix): { faults: string[]; controls: string[] } {
  const lines = changedLines(fix.before, fix.after);
  const apply = (found: ReturnType<typeof findHarmlessEdits>): string[] =>
    found.map((change) => applyEdit(fix.after, change)).filter((out) => !hasSyntaxErrors(out, fix.file));
  return {
    faults: apply(findFaults(fix.after, lines, fix.file)),
    controls: apply(findHarmlessEdits(fix.after, lines, fix.file)),
  };
}

describe("realistic fixes", () => {
  it.each(SAMPLE_FIXES)("$rule gets decoys and controls that do not give the kind away", (fix) => {
    const { faults, controls } = variants(fix);
    expect(faults.length).toBeGreaterThan(0);
    // A merged push and an else-if declare nothing and compute nothing, so no natural edit exists.
    if (!["S7778", "S6660"].includes(fix.rule)) expect(controls.length).toBeGreaterThan(0);
    for (const out of [...faults, ...controls]) {
      expect(out).not.toBe(fix.after);
      expect(oddNodes(out), out).toBeLessThanOrEqual(oddNodes(fix.after));
      for (const part of ODD) expect(count(out, part), `${part} in ${out}`).toBeLessThanOrEqual(count(fix.after, part));
    }
  });

  it.each(SAMPLE_FIXES)("$rule controls behave like the fix", async (fix) => {
    const inputs: Record<string, unknown[][]> = {
      S7755: [[["a", "b"]], [[]]],
      S6582: [[{ home: { city: "x" } }], [undefined]],
      S3358: [[10], [3], [0]],
      S7781: [["a b c"]],
      S7778: [[[], "h", "t"]],
      S6660: [[2], [-2], [0]],
      S4624: [[1], [2]],
      S6594: [["2026-12"], ["x"]],
      S4138: [[[1, 2, 3]]],
      S6557: [["a/"], ["a"]],
      S7735: [[null], ["x"]],
      S1940: [[false, ["a"]], [true, ["a"]]],
    };
    const run = async (source: string): Promise<string> => {
      const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
      const loaded = (await import(`data:text/javascript,${encodeURIComponent(javascript)}`)) as Record<string, unknown>;
      const subject = Object.values(loaded)[0] as (...args: unknown[]) => unknown;
      const results = (inputs[fix.rule] ?? []).map((args) => {
        const copy = structuredClone(args);
        return [subject(...copy), copy];
      });
      return JSON.stringify(results);
    };
    const expected = await run(fix.after);
    for (const control of variants(fix).controls) expect(await run(control), control).toBe(expected);
  });
});
