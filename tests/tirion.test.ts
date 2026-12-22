import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runProcess, type ProcessRequest, type ProcessRunner } from "../src/system.js";
import { parseJson } from "../src/json.js";
import { costFromUsage, isTestOrConfig, rejectionReason, runTirion, tirionFixer } from "../src/tirion.js";
import { git, tempDir, writeFiles } from "./helpers.js";

function repository(): string {
  const dir = tempDir();
  writeFiles(dir, { "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 1;\n" });
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  return dir;
}

interface Fake {
  readonly edit: (cwd: string) => void;
  readonly code?: number;
  readonly report?: string;
}

const successReport = JSON.stringify({
  exit_classification: "success",
  usage: { session: { estimated_usd_micros: 250_000 } },
});

/** Real git, fake tirion. */
function fakeRunner(fake: Fake, calls: ProcessRequest[]): ProcessRunner {
  return async (request) => {
    if (request.command === "git") return runProcess(request);
    calls.push(request);
    fake.edit(request.cwd);
    const resultFile = request.args[request.args.indexOf("--result-file") + 1] as string;
    writeFileSync(resultFile, fake.report ?? successReport);
    return { code: fake.code ?? 0, stdout: "", stderr: "" };
  };
}

async function run(fake: Fake) {
  const worktree = repository();
  const calls: ProcessRequest[] = [];
  let now = 0;
  const result = await runTirion(
    { worktree, issueFile: "src/a.ts", prompt: "Fix the issue" },
    { timeoutSeconds: 60, maxModelRequests: 5, run: fakeRunner(fake, calls), clock: () => new Date((now += 1000)) },
  );
  return { result, calls, worktree };
}

const editFile = (name: string) => (cwd: string) => writeFiles(cwd, { [name]: "export const changed = 2;\n" });

describe("runTirion", () => {
  it("runs tirion with the task on stdin and accepts a change to the issue file", async () => {
    const { result, calls, worktree } = await run({ edit: editFile("src/a.ts") });
    expect(result).toEqual({
      accepted: true,
      reason: "accepted",
      changedFiles: ["src/a.ts"],
      costUsd: 0.25,
      durationMs: 1000,
    });
    expect(calls[0]?.command).toBe("tirion");
    expect(Object.keys(calls[0]?.env ?? {}).filter((name) => !/^(PATH|HOME|LANG|TERM|TMPDIR)$/.test(name))).toEqual([]);
    expect(calls[0]?.input).toBe("Fix the issue");
    expect(calls[0]?.args.slice(0, -1)).toEqual([
      "--prompt", "-", "--cd", worktree, "--timeout", "60", "--max-model-requests", "5",
      "--format", "result-json", "--result-file",
    ]);
  });

  it.each(["src/b.ts", "src/new.ts", "tests/a.test.ts", "package.json"])("rejects a change to %s", async (name) => {
    const { result } = await run({ edit: editFile(name) });
    expect(result.accepted).toBe(false);
    expect(result.changedFiles).toEqual([name]);
  });

  it("never counts installed packages as a change", async () => {
    const { result } = await run({
      edit: (cwd) => {
        editFile("src/a.ts")(cwd);
        writeFiles(cwd, { "node_modules/pkg/index.js": "x", "src/node_modules/pkg/index.js": "y" });
      },
    });
    expect(result).toMatchObject({ accepted: true, changedFiles: ["src/a.ts"] });
  });

  it("sees changes that tirion committed", async () => {
    const { result } = await run({
      edit: (cwd) => {
        editFile("src/b.ts")(cwd);
        git(cwd, "commit", "-qam", "sneaky");
      },
    });
    expect(result.reason).toContain("src/b.ts");
  });

  it.each([
    ["a nonzero exit", { code: 1 }],
    ["an incomplete run", { report: JSON.stringify({ exit_classification: "incomplete" }) }],
    ["an unreadable report", { report: "nonsense" }],
  ])("rejects %s", async (_name, extra) => {
    const { result } = await run({ edit: editFile("src/a.ts"), ...extra });
    expect(result.accepted).toBe(false);
    expect(result.reason).toContain("did not succeed");
  });

  it("passes on what the result file says about the run", async () => {
    const report = JSON.stringify({
      exit_classification: "success",
      final_text: "Done.",
      session_id: "s-1",
      configured_model: "asked",
      effective_model: "answered",
      usage: { session: { input_tokens: 10, output_tokens: 2 } },
    });
    const { result } = await run({ edit: editFile("src/a.ts"), report });
    expect(result).toMatchObject({ message: "Done.", sessionId: "s-1", model: "answered", inputTokens: 10, outputTokens: 2 });
  });

  it("reports an unknown cost as null", async () => {
    const report = JSON.stringify({ exit_classification: "success" });
    const { result } = await run({ edit: editFile("src/a.ts"), report });
    expect(result.costUsd).toBeNull();
  });

  it("throws outside a git repository", async () => {
    const task = { worktree: tempDir(), issueFile: "a.ts", prompt: "x" };
    await expect(runTirion(task, { timeoutSeconds: 1, maxModelRequests: 1 })).rejects.toThrow("git rev-parse");
  });
});

describe("cost", () => {
  const sample = parseJson(readFileSync("tests/fixtures/tirion-result.json", "utf8")) as { usage: Usage };

  interface Scope {
    estimated_usd_micros: number;
    provider_requests: { estimated_usd_micros: number }[];
  }
  interface Usage {
    turn: Scope;
    session: Scope;
  }

  it("counts a real session once, not its turn or its requests again", () => {
    expect(sample.usage.session.provider_requests.length).toBeGreaterThan(1);
    expect(costFromUsage(sample.usage)).toBeCloseTo(1.06929, 6);
  });

  it("adds the requests when a scope has no total", () => {
    const { provider_requests } = sample.usage.session;
    expect(costFromUsage({ session: { provider_requests } })).toBeCloseTo(1.06929, 6);
    expect(costFromUsage({ turn: sample.usage.turn })).toBeCloseTo(1.067669, 6);
  });

  it.each([null, {}, { session: { provider_requests: [] } }, { session: { provider_requests: [{}] } }])(
    "is unknown for %j",
    (usage) => {
      expect(costFromUsage(usage)).toBeNull();
    },
  );

  it("pins the model and runs unattended", async () => {
    const seen: ProcessRequest[] = [];
    const worktree = repository();
    const fixer = tirionFixer(
      { model: "claude-x", timeoutSeconds: 9, maxModelRequests: 2 },
      new AbortController().signal,
      fakeRunner({ edit: () => undefined }, seen),
    );
    await fixer({ worktree, issueFile: "src/a.ts", prompt: "p" });
    expect(seen[0]?.args.join(" ")).toContain(
      "--build-provider-profile anthropic --build-base-model claude-x --access auto",
    );
  });
});

describe("change rules", () => {
  it.each([
    "test/a.ts", "src/__tests__/a.ts", "src/a.spec.tsx", ".github/workflows/ci.yml", ".eslintrc",
    "vitest.config.ts", "tsconfig.json", "pnpm-lock.yaml", "sonar-project.properties", "Dockerfile",
  ])("treats %s as a test or config file", (path) => {
    expect(isTestOrConfig(path)).toBe(true);
  });

  it("allows ordinary source", () => {
    expect(isTestOrConfig(join("src", "latest.ts"))).toBe(false);
  });

  it("rejects no change and a protected issue file", () => {
    expect(rejectionReason([], "src/a.ts")).toContain("nothing");
    expect(rejectionReason(["vitest.config.ts"], "vitest.config.ts")).toContain("test or config");
  });
});
