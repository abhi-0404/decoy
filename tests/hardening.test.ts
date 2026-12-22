import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { makeControl, makeDecoy } from "../src/inspector.js";
import type { JsonValue } from "../src/json.js";
import { createLedger, type LedgerEntry } from "../src/ledger.js";
import { runNight } from "../src/night.js";
import { selectIssues } from "../src/queue.js";
import { renderReport } from "../src/report.js";
import type { TestRunner } from "../src/testrun.js";
import { verifyRun } from "../src/verify-run.js";
import { FAKE_ISSUE } from "../src/fakes.js";
import { tempDir, writeFiles } from "./helpers.js";
import { data, withAdapters, world } from "./world.js";

describe("redaction", () => {
  const ledger = () => createLedger({ root: tempDir(), runId: "r", secrets: [] });

  it("leaves words alone and removes real credentials", () => {
    const words = "// Basic validation, Bearer authentication.";
    expect(ledger().redacted(words)).toBe(words);
    const basic = Buffer.from("user:password").toString("base64");
    expect(ledger().redacted(`Basic ${basic} Bearer abc123def456`)).toBe("[redacted] [redacted]");
  });

  it("removes the base64 form of a token", () => {
    const basic = Buffer.from("x-access-token:env-secret-value").toString("base64");
    const open = createLedger({ root: tempDir(), runId: "r", secrets: ["env-secret-value"] });
    expect(open.redacted(`header ${basic}`)).toBe("header [redacted]");
  });

  it("hashes exactly what is logged, so a redacted case still verifies", async () => {
    const { dir, options } = await world();
    const result = await runNight(
      withAdapters(options, {
        fix: async (task) => {
          const reply = await options.adapters.fix(task);
          const path = join(task.worktree, task.issueFile);
          writeFileSync(path, `// Basic validation with Bearer abc123def456\n${readFileSync(path, "utf8")}`);
          return reply;
        },
      }),
    );
    expect(JSON.stringify(data(result, "case.revealed"))).toContain("Basic validation with [redacted]");
    expect(data(result, "case.revealed").every((entry) => entry["hashMatches"] === true)).toBe(true);
    expect(verifyRun(dir, result.runId).text).toContain("No problems found.");
  });
});

describe("the queue", () => {
  it("leaves out issues in test and config files", () => {
    const issues = ["src/a.ts", "tests/a.ts", "src/a.test.ts", "vitest.config.ts", "package.json"].map((file) => ({
      ...FAKE_ISSUE,
      key: file,
      file,
    }));
    expect(selectIssues(issues, [FAKE_ISSUE.rule]).map((issue) => issue.file)).toEqual(["src/a.ts"]);
  });
});

describe("a clock that jumps backwards", () => {
  it("does not take the ledger back", () => {
    const times = ["2026-12-18T02:00:00.000Z", "2026-12-18T01:00:00.000Z"];
    const root = tempDir();
    const ledger = createLedger({ root, runId: "r", clock: () => new Date(times.shift() as string), secrets: [] });
    ledger.append("a", null, 1);
    ledger.append("b", null, 2);
    expect(ledger.entries().map((entry) => entry.time)).toEqual(Array(2).fill("2026-12-18T02:00:00.000Z"));
  });
});

describe("the search for a decoy or control", () => {
  const fix = {
    file: "a.ts",
    before: "export const f = (a: number, b: number) => 0;\n",
    after: [
      "export function f(a: number, b: number) {\n  return a + b;\n}",
      "export function g(a: number, b: number) {\n  return a * b;\n}",
      "export function h(a: number, b: number) {\n  return a - b;\n}",
      "",
    ].join("\n"),
  };

  it.each([
    ["decoy", makeDecoy, true],
    ["control", makeControl, false],
  ] as const)("gives up on a %s after 8 minutes and says so", async (_name, make, passes) => {
    let now = 0;
    let runs = 0;
    let said = 0;
    const runTests: TestRunner = async (source) => {
      runs += 1;
      now += source === fix.after ? 0 : 5 * 60_000;
      return { passed: source === fix.after || passes, failingFiles: [] };
    };
    const found = await make(fix, { runTests, seed: "s", now: () => now, onTimeout: () => (said += 1) });
    expect(found).toBeNull();
    expect({ runs, said }).toEqual({ runs: 3, said: 1 });
  });
});

describe("the report's cost and time", () => {
  const at = (time: string, step: string, caseId: string | null, value: JsonValue = {}): LedgerEntry => ({
    time: `2026-12-18T${time}:00.000Z`,
    step,
    caseId,
    data: value,
  });

  it("counts every dollar spent and reworks per case, and shows active time and gaps", () => {
    const report = renderReport([
      at("00:00", "run.start", null, { unknownRunUsd: 2 }),
      at("00:00", "run.heartbeat", null),
      at("00:00", "tirion.started", null),
      at("00:05", "tirion.run", null, { costUsd: 1 }),
      at("00:05", "tirion.started", null),
      at("00:10", "tirion.run", null, { costUsd: null }),
      at("00:10", "run.heartbeat", null),
      at("02:00", "run.resumed", null),
      at("02:00", "run.heartbeat", null),
      at("02:30", "case.fixed", "r", { issueKey: "K", accepted: true, costUsd: 0.5, durationMs: 1 }),
      at("02:30", "case.rework", "r", { accepted: true, costUsd: 0.25, durationMs: 1 }),
      at("02:30", "case.pr", "r", { number: 1 }),
      at("02:30", "case.gate", "r", { status: "OK" }),
    ]);
    expect(report).toContain("- Total cost: $3.0000");
    expect(report).toContain("assumed for each Tirion run that reported no cost: 1");
    expect(report).toContain("| $0.7500 |");
    expect(report).toContain("- Wall-clock time: 2.5 hours");
    expect(report).toContain("- Active time: 0.2 hours");
    expect(report).toContain("- Longest gap between heartbeats: 110.0 minutes");
    expect(report).toContain("- Restarts: 1");
  });
});

describe("scripts/night.sh", () => {
  /** Runs a copy of the script with a fake node, which exits with each code in turn, and a fake sleep. */
  function supervise(
    codes: readonly number[],
    times?: readonly number[],
  ): { status: number | null; log: string; slept: string } {
    const root = tempDir();
    mkdirSync(join(root, "scripts"));
    copyFileSync(resolve("scripts/night.sh"), join(root, "scripts/night.sh"));
    writeFiles(root, {
      codes: `${codes.join("\n")}\n`,
      "bin/node": '#!/bin/sh\necho "$@" >>args\ncode=$(head -n 1 codes)\nsed -i 1d codes\nexit "$code"\n',
      "bin/sleep": '#!/bin/sh\necho "$1" >>slept\n',
    });
    for (const name of ["bin/node", "bin/sleep"]) chmodSync(join(root, name), 0o755);
    if (times !== undefined) {
      const script = '#!/bin/sh\nif [ "$1" != +%s ]; then exec /bin/date "$@"; fi\nhead -n 1 times\nsed -i 1d times\n';
      writeFiles(root, { times: `${times.join("\n")}\n`, "bin/date": script });
      chmodSync(join(root, "bin/date"), 0o755);
    }
    const env = { PATH: `${join(root, "bin")}:${process.env["PATH"] ?? ""}`, GITHUB_TOKEN: "secret-token" };
    const { status } = spawnSync("bash", [join(root, "scripts/night.sh")], { env, timeout: 10_000 });
    expect(execFileSync("sort", ["-u", "args"], { cwd: root, encoding: "utf8" })).toBe("dist/cli.js night\n");
    const read = (name: string): string => readFileSync(join(root, name), "utf8");
    return { status, log: read("runs/supervisor.log"), slept: codes.length > 1 ? read("slept") : "" };
  }

  it("starts again 60 seconds after a crash and stops on success", () => {
    const { status, log, slept } = supervise([1, 137, 0]);
    expect(status).toBe(0);
    expect(slept).toBe("60\n60\n");
    expect(log).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ starting the night$/m);
    expect(log).toContain("the night finished");
    expect(log).not.toContain("secret-token");
  });

  it("gives up with 78 after five exits in a row that each came soon after their start", () => {
    const { status, log, slept } = supervise([1, 1, 1, 1, 1, 0]);
    expect(status).toBe(78);
    expect(slept).toBe("60\n60\n60\n60\n");
    expect(log).toContain("5 exits in a row within 120 seconds of the start, the last with 1: not starting again");
  });

  it("counts again from nothing after a run that lasted", () => {
    // Each run asks the time at its start and at its end. Only the third one lasts.
    const times = [0, 1, 10, 11, 20, 500, 510, 511, 520, 521, 530, 531, 540, 541, 550, 551];
    const { status } = supervise([1, 1, 1, 1, 1, 1, 1, 0], times);
    expect(status).toBe(0);
  });

  it("stops when a human is needed", () => {
    const { status, log } = supervise([78]);
    expect(status).toBe(78);
    expect(log).toContain("needs a human");
  });
});
