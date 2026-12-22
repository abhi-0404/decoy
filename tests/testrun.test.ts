import { readFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { makeDecoy } from "../src/inspector.js";
import { createCopyTestRunner } from "../src/testrun.js";
import { tempDir, writeFiles } from "./helpers.js";

const source = "export const add = (a: number, b: number) => {\n  return a + b;\n};\n";

function project(): string {
  const dir = tempDir();
  writeFiles(dir, {
    "src/add.ts": source,
    "tests/add.test.ts":
      'import { expect, it } from "vitest";\nimport { add } from "../src/add";\nit("adds", () => expect(add(2, 3)).toBe(5));\n',
    "tests/other.test.ts": 'import { expect, it } from "vitest";\nit("passes", () => expect(1).toBe(1));\n',
  });
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "dir");
  return dir;
}

describe("createCopyTestRunner", () => {
  it("runs real tests on a copy, reports failing files and can hide them", async () => {
    const repoDir = project();
    const runTests = createCopyTestRunner({ repoDir, file: "src/add.ts" });
    const broken = source.replace("+", "-");
    expect(await runTests(source, [])).toEqual({ passed: true, failingFiles: [] });
    const failed = await runTests(broken, []);
    expect(failed).toMatchObject({ passed: false, failingFiles: ["tests/add.test.ts"] });
    expect(failed.output).toContain("adds");
    expect(await runTests(broken, ["tests/add.test.ts"])).toEqual({ passed: true, failingFiles: [] });
    expect(readFileSync(join(repoDir, "src/add.ts"), "utf8")).toBe(source);

    const decoy = await makeDecoy({ file: "src/add.ts", before: "", after: source }, { seed: "s", runTests });
    expect(decoy?.hiddenTests).toEqual(["tests/add.test.ts"]);
  }, 90_000);

  it("fails closed when no report is produced", async () => {
    const run = async () => ({ code: 1, stdout: "", stderr: "crash" });
    const runTests = createCopyTestRunner({ repoDir: project(), file: "src/add.ts", run });
    expect(await runTests(source, [])).toEqual({ passed: false, failingFiles: [], output: "crash" });
  });
});
