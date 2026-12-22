import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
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
    expect(await runTests(source, [])).toEqual({ passed: true, failingFiles: [], passedCount: 2 });
    const failed = await runTests(broken, []);
    expect(failed).toMatchObject({ passed: false, failingFiles: ["tests/add.test.ts"] });
    expect(failed.output).toContain("adds");
    expect(await runTests(broken, ["tests/add.test.ts"])).toEqual({ passed: true, failingFiles: [], passedCount: 1 });
    expect(readFileSync(join(repoDir, "src/add.ts"), "utf8")).toBe(source);

    const decoy = await makeDecoy({ file: "src/add.ts", before: "", after: source }, { seed: "s", runTests });
    expect(decoy?.hiddenTests).toEqual(["tests/add.test.ts"]);
  }, 90_000);

  it("fails closed when no report is produced", async () => {
    const run = async () => ({ code: 1, stdout: "", stderr: "crash" });
    const runTests = createCopyTestRunner({ repoDir: project(), file: "src/add.ts", run });
    expect(await runTests(source, [])).toEqual({ passed: false, failingFiles: [], output: "crash" });
  });

  it("copies no .env file of any name", async () => {
    const repoDir = project();
    writeFiles(repoDir, { ".env": "A=1", ".env.local": "B=2", "src/.env.test": "C=3" });
    let copied: string[] = [];
    const run = async ({ cwd }: { cwd: string }) => {
      copied = readdirSync(cwd, { recursive: true, encoding: "utf8" });
      return { code: 0, stdout: "", stderr: "" };
    };
    await createCopyTestRunner({ repoDir, file: "src/add.ts", run })(source, []);
    expect(copied.filter((name) => name.includes(".env"))).toEqual([]);
  });

  it.each(["../outside.ts", "/tmp/outside.ts", "linked/outside.ts", "node_modules/outside.ts"])(
    "refuses to write %s",
    async (file) => {
      const repoDir = project();
      const outside = tempDir();
      symlinkSync(outside, join(repoDir, "linked"), "dir");
      const run = async () => ({ code: 0, stdout: "", stderr: "" });
      await expect(createCopyTestRunner({ repoDir, file, run })(source, [])).rejects.toThrow("outside the copy");
      expect(existsSync(join(outside, "outside.ts"))).toBe(false);
    },
  );

  it("keeps Vitest caches out of the shared packages", async () => {
    const modulesDir = join(tempDir(), "node_modules");
    mkdirSync(modulesDir);
    for (const name of readdirSync("node_modules")) {
      if (![".vite", ".vitest", ".cache"].includes(name)) symlinkSync(resolve("node_modules", name), join(modulesDir, name));
    }
    const runTests = createCopyTestRunner({ repoDir: project(), file: "src/add.ts", modulesDir });
    expect(await runTests(source, [])).toEqual({ passed: true, failingFiles: [], passedCount: 2 });
    expect(readdirSync(modulesDir).filter((name) => [".vite", ".vitest", ".cache"].includes(name))).toEqual([]);
  }, 90_000);

  it("stops a run that never ends at the given timeout", async () => {
    const runTests = createCopyTestRunner({ repoDir: project(), file: "src/add.ts" });
    const endless = "export const add = (a: number, b: number) => {\n  for (;;) a += b;\n};\n";
    const started = Date.now();
    expect(await runTests(endless, [], 3_000)).toMatchObject({ passed: false, failingFiles: [] });
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 60_000);
});
