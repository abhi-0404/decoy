import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import ts from "typescript";
import { parseConfig, type Config } from "./config.js";
import type { Adapters } from "./env.js";
import { createGitHub } from "./github.js";
import type { NightOptions } from "./night.js";
import type { SonarClient, SonarIssue } from "./sonar.js";
import { readJson, writeJson } from "./store.js";
import { runProcess, systemClock, type ProcessRunner } from "./system.js";
import type { TestRunner } from "./testrun.js";
import { tirionFixer } from "./tirion.js";

/**
 * Fake Tirion, model, GitHub, SonarQube and tests, over real local git repositories. Used by the plug test.
 * The GitHub client and the Tirion wrapper are the real ones; only what they talk to is fake.
 */
export const FAKE_ISSUE: SonarIssue = {
  key: "FAKE-1",
  rule: "typescript:S3358",
  message: "Replace this ternary with an if statement",
  file: "src/limit.ts",
  line: 2,
};

const HEADER = "export function limit(value: number, max: number): number {\n";
const BEFORE = `${HEADER}  return value > max ? max : value + 0;\n}\n`;
const AFTER = `${HEADER}  if (value > max) return max;\n  return value;\n}\n`;
/** A correct fix that the fake Skeptic refuses, so that the rework path runs. */
const REFUSED = `${HEADER}  const capped = value > max;\n  if (capped) return max;\n  return value;\n}\n`;

/** A file in the installed packages of the fake target repository. */
export const FAKE_PACKAGE = "target/node_modules/fake/index.js";

/** Called just after a step or an outside action, so a kill can land there. */
export type KillPoint = (point: string) => void;

function trace(dir: string, file: string, line: string): void {
  appendFileSync(join(dir, file), `${line}\n`);
}

export function readLines(path: string): string[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => line !== "");
  } catch {
    return [];
  }
}

async function gitIn(cwd: string, args: readonly string[]): Promise<string> {
  const identity = ["-c", "user.name=fake", "-c", "user.email=fake@example.invalid", "-c", "commit.gpgsign=false"];
  const result = await runProcess({ command: "git", args: [...identity, ...args], cwd });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

/** A target repository on `main` and the bare repository that stands in for GitHub. */
export async function setUpFakeWorld(dir: string): Promise<void> {
  const target = join(dir, "target");
  mkdirSync(join(target, "src"), { recursive: true });
  writeFileSync(join(target, FAKE_ISSUE.file), BEFORE);
  await gitIn(dir, ["init", "-q", "--bare", "remote.git"]);
  await gitIn(target, ["init", "-q", "-b", "main"]);
  await gitIn(target, ["add", "-A"]);
  await gitIn(target, ["commit", "-qm", "base"]);
  await gitIn(target, ["push", "-q", join(dir, "remote.git"), "main"]);
  // Installed packages, which every attempt links into its worktree and none may remove.
  mkdirSync(dirname(join(dir, FAKE_PACKAGE)), { recursive: true });
  writeFileSync(join(dir, FAKE_PACKAGE), "export {};\n");
}

export function fakeConfig(dir: string): Config {
  return parseConfig(
    {
      repoDir: "target",
      owner: "fake",
      repo: "fake",
      baseBranch: "main",
      projectKey: "fake",
      organization: "fake",
      allowedRules: [FAKE_ISSUE.rule],
      commitAuthor: { name: "Fake Author", email: "author@example.invalid" },
      paceMinutes: 0,
      limits: { hours: 1, usd: 5 },
      minHours: 0,
      tirion: { model: "fake-model", timeoutSeconds: 60, maxModelRequests: 5 },
      gate: { pollSeconds: 0.01, timeoutMinutes: 1 },
    },
    dir,
  );
}

interface FakeHub {
  pulls: { number: number; html_url: string; head: string }[];
  comments: { id: number; body: string }[];
}

function hubState(dir: string): FakeHub {
  return (readJson(join(dir, "github.json")) as FakeHub | undefined) ?? { pulls: [], comments: [] };
}

function fakeGitHubAnswer(dir: string, kill: KillPoint, url: URL, init: RequestInit | undefined): Response {
  const state = hubState(dir);
  const isPulls = url.pathname.endsWith("/pulls");
  if (init?.method !== "POST") {
    const head = url.searchParams.get("head")?.split(":")[1];
    return Response.json(isPulls ? state.pulls.filter((pull) => pull.head === head) : state.comments);
  }
  const sent = JSON.parse(String(init.body)) as { head?: string; body?: string };
  const number = (isPulls ? state.pulls.length : state.comments.length) + 1;
  const pull = { number, html_url: `https://example.invalid/pull/${number}`, head: sent.head ?? "" };
  const comment = { id: number, body: sent.body ?? "" };
  if (isPulls) state.pulls.push(pull);
  else state.comments.push(comment);
  writeJson(join(dir, "github.json"), state);
  trace(dir, "actions.log", isPulls ? "pr" : "comment");
  kill(isPulls ? "after-pr" : "after-comment");
  return Response.json(isPulls ? pull : comment);
}

function fakeGitHubFetch(dir: string, kill: KillPoint): typeof fetch {
  return (input, init) => Promise.resolve(fakeGitHubAnswer(dir, kill, new URL(String(input)), init));
}

/** Real git. Records each push that reached the fake remote. */
function recordingRunner(dir: string, kill: KillPoint): ProcessRunner {
  return async (request) => {
    const result = await runProcess(request);
    if (result.code === 0 && request.args.includes("push")) {
      trace(dir, "actions.log", "push");
      const count = readLines(join(dir, "actions.log")).filter((line) => line === "push").length;
      kill(`after-push-${count}`);
    }
    return result;
  };
}

export interface FakeBehaviour {
  /** The first fix is one the fake Skeptic refuses. */
  readonly refuseFirstFix?: boolean;
}

function fakeFix(prompt: string, behaviour: FakeBehaviour): string {
  if (prompt.includes("quality gate failed")) return `// Upper limit only.\n${AFTER}`;
  const first = !prompt.includes("A reviewer refused");
  return behaviour.refuseFirstFix === true && first ? REFUSED : AFTER;
}

function fakeTirion(behaviour: FakeBehaviour): ProcessRunner {
  return (request) => {
    if (request.command === "git") return runProcess(request);
    writeFileSync(join(request.cwd, FAKE_ISSUE.file), fakeFix(request.input ?? "", behaviour));
    const resultFile = request.args[request.args.indexOf("--result-file") + 1] ?? "";
    const usage = { session: { estimated_usd_micros: 40_000, input_tokens: 1200, output_tokens: 80 } };
    const said = { final_text: "Replaced the ternary with an if statement.", session_id: "fake-session" };
    const report = { exit_classification: "success", usage, effective_model: "fake-model", ...said };
    writeFileSync(resultFile, JSON.stringify(report));
    return Promise.resolve({ code: 0, stdout: "", stderr: "" });
  };
}

const FAKE_TESTS = [
  { file: "tests/high.test.ts", value: 5, max: 3, expected: 3 },
  { file: "tests/low.test.ts", value: 1, max: 3, expected: 1 },
];

/** Really runs the changed function against two assertions, without starting a test framework. */
export const fakeTestRunner: TestRunner = async (source, exclude) => {
  const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
  const url = `data:text/javascript,${encodeURIComponent(javascript)}`;
  const loaded = (await import(url)) as { limit: (value: number, max: number) => unknown };
  const failingFiles = FAKE_TESTS.filter(
    (test) => !exclude.includes(test.file) && loaded.limit(test.value, test.max) !== test.expected,
  ).map((test) => test.file);
  const passedCount = FAKE_TESTS.filter((test) => !exclude.includes(test.file)).length - failingFiles.length;
  const passed = failingFiles.length === 0;
  return passed ? { passed, failingFiles, passedCount } : { passed, failingFiles };
};

/** The gate fails on the first pushed commit and passes after the second. */
function fakeSonar(dir: string): SonarClient {
  const remote = join(dir, "remote.git");
  const branch = `refs/heads/night-fix/${FAKE_ISSUE.key}`;
  const head = async (): Promise<string> => (await gitIn(remote, ["rev-parse", branch])).trim();
  return {
    listIssues: () => Promise.resolve([FAKE_ISSUE]),
    analysis: async () => ({ commit: await head(), date: null }),
    gateStatus: async () => {
      const commits = Number(await gitIn(remote, ["rev-list", "--count", `refs/heads/main..${branch}`]));
      if (commits > 1) return { status: "OK", failedConditions: [] };
      const condition = { metric: "new_coverage", comparator: "LT", threshold: "80", actual: "50" };
      return { status: "ERROR", failedConditions: [condition] };
    },
  };
}

/** Answers for whichever of the three agents is asking. */
function fakeAnswer(request: string): string {
  if (request.includes("You are the Scout")) {
    return '{"decision":"fix","brief":"Use an if statement.","keep":"A value equal to max is returned as it is.","risk":"Low."}';
  }
  if (request.includes("You are the Reporter")) return '{"order":["lock"]}';
  const refused = request.includes("+  const capped");
  return JSON.stringify({ verdict: refused ? "refuse" : "approve", reason: "fake reviewer" });
}

export const fakeModel: ModelProvider = {
  id: "fake-skeptic",
  supports: ["text"],
  generate: (request) =>
    Promise.resolve({
      content: fakeAnswer(JSON.stringify(request)),
      usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
    }),
};

export function fakeAdapters(dir: string, kill: KillPoint, behaviour: FakeBehaviour = {}): Adapters {
  const run = recordingRunner(dir, kill);
  return {
    github: createGitHub({
      owner: "fake",
      repo: "fake",
      token: "fake-token",
      remoteUrl: join(dir, "remote.git"),
      fetch: fakeGitHubFetch(dir, kill),
      run,
    }),
    sonar: fakeSonar(dir),
    fix: tirionFixer(fakeConfig(dir).tirion, undefined, fakeTirion(behaviour)),
    model: fakeModel,
    testRunner: () => fakeTestRunner,
  };
}

/** The options of one night over the fake world. Steps are traced to trace.log. */
export function fakeNight(dir: string, kill: KillPoint, behaviour: FakeBehaviour = {}): NightOptions {
  return {
    root: dir,
    mode: "night",
    config: fakeConfig(dir),
    adapters: fakeAdapters(dir, kill, behaviour),
    versions: { fake: "yes" },
    skepticModel: fakeModel.id,
    seed: "plug-test",
    clock: systemClock,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    hook: (_issue, step, phase) => {
      trace(dir, "trace.log", `${step} ${phase}`);
      kill(`${step}:${phase}`);
    },
  };
}
