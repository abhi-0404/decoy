import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FAKE_PACKAGE, fakeNight, readLines, setUpFakeWorld } from "./fakes.js";
import { isRecord, parseJson } from "./json.js";
import { runNight } from "./night.js";
import { readJson } from "./store.js";
import { runProcess, scrubbedEnv } from "./system.js";
import { STEP_NAMES } from "./workflow.js";

/** Steps also cut just after their result is saved, when the checkpoint does not yet say so. */
const CUT_AFTER_SAVE: readonly string[] = ["reveal", "publish", "gate-push", "comment"];

/**
 * Every step is cut with its work done and its result not yet saved; every outside action is cut before it is
 * recorded.
 */
export const KILL_POINTS: readonly string[] = [
  ...STEP_NAMES.map((step) => `${step}:unsaved`),
  ...CUT_AFTER_SAVE.map((step) => `${step}:saved`),
  "after-push-1",
  "after-pr",
  "after-push-2",
  "after-comment",
];

/** Runs one night in `dir` in its own process. Returns true when it ended by being killed. */
export type Launch = (dir: string, killAt: string | null) => Promise<boolean>;

export interface Outcome {
  readonly point: string;
  readonly killed: boolean;
  readonly reran: number;
  readonly pushes: number;
  readonly pulls: number;
  readonly comments: number;
  readonly finished: boolean;
  /** No worktree is left and the installed packages are still there. */
  readonly clean: boolean;
  readonly ok: boolean;
}

/** A step that starts again after its result was saved ran twice. */
export function rerunSteps(trace: readonly string[]): number {
  const saved = new Set<string>();
  let reran = 0;
  for (const line of trace) {
    const [step = "", phase] = line.split(" ");
    if (phase === "saved") saved.add(step);
    else if (phase === "start" && saved.has(step)) reran += 1;
  }
  return reran;
}

function oneRunFinished(dir: string): boolean {
  const runs = readdirSync(join(dir, "runs"), { withFileTypes: true }).filter((entry) => entry.isDirectory());
  const lines = readLines(join(dir, "runs", runs[0]?.name ?? "", "ledger.jsonl"));
  const steps = lines.map((line) => {
    const entry = parseJson(line);
    return isRecord(entry) ? entry["step"] : undefined;
  });
  const count = (step: string): number => steps.filter((value) => value === step).length;
  return runs.length === 1 && count("issue.done") === 1 && count("issue.failed") === 0 && count("run.stopped") === 1;
}

function isClean(dir: string): boolean {
  const runs = readdirSync(join(dir, "runs"), { recursive: true, encoding: "utf8" });
  return !runs.some((path) => path.endsWith("worktrees")) && existsSync(join(dir, FAKE_PACKAGE));
}

function inspect(dir: string, point: string, killed: boolean): Outcome {
  const actions = readLines(join(dir, "actions.log"));
  const count = (name: string): number => actions.filter((line) => line === name).length;
  const hub = readJson(join(dir, "github.json")) as { pulls?: unknown[]; comments?: unknown[] } | undefined;
  const reran = rerunSteps(readLines(join(dir, "trace.log")));
  const outcome = {
    point,
    killed,
    reran,
    pushes: count("push"),
    pulls: hub?.pulls?.length ?? 0,
    comments: hub?.comments?.length ?? 0,
    finished: oneRunFinished(dir),
    clean: isClean(dir),
  };
  // Two pushes are expected: the fix, then the one change after the fake gate fails.
  const once = outcome.pushes === 2 && outcome.pulls === 1 && outcome.comments === 1;
  return { ...outcome, ok: killed && reran === 0 && once && outcome.finished && outcome.clean };
}

export async function checkKillPoint(point: string, launch: Launch): Promise<Outcome> {
  const dir = await mkdtemp(join(tmpdir(), "decoy-plug-"));
  try {
    await setUpFakeWorld(dir);
    const killed = await launch(dir, point);
    await launch(dir, null);
    return inspect(dir, point, killed);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function formatTable(outcomes: readonly Outcome[]): string {
  const row = (cells: readonly string[]): string =>
    cells.map((cell, index) => cell.padEnd(index === 0 ? 22 : 9)).join("").trimEnd();
  const passed = outcomes.filter((outcome) => outcome.ok).length;
  return [
    "PLUG TEST WITH FAKES: fake Tirion, model, GitHub, SonarQube and tests. No keys, no network.",
    "The real workflow is SIGKILLed at each point, then started again.",
    "",
    row(["killed at", "killed", "reran", "pushes", "PRs", "comments", "finished", "clean", "result"]),
    ...outcomes.map((item) =>
      row([
        item.point,
        item.killed ? "yes" : "NO",
        String(item.reran),
        String(item.pushes),
        String(item.pulls),
        String(item.comments),
        item.finished ? "yes" : "NO",
        item.clean ? "yes" : "NO",
        item.ok ? "ok" : "FAIL",
      ]),
    ),
    "",
    `${passed} of ${outcomes.length} kill points passed (2 pushes expected: the fix, then one change after a fake gate failure).`,
  ].join("\n");
}

export async function runPlugTest(points: readonly string[], launch: Launch, parallel: number): Promise<Outcome[]> {
  const outcomes = new Array<Outcome>(points.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < points.length) {
      const index = next;
      next += 1;
      outcomes[index] = await checkKillPoint(points[index] as string, launch);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, parallel) }, worker));
  return outcomes;
}

/** The child process: one night over the fake world, which kills itself at the given point. */
export async function runChild(dir: string, killAt: string | null, kill: () => void): Promise<void> {
  const killPoint = (point: string): void => {
    if (point === killAt) kill();
  };
  // A refused first fix and a failed first gate, so that every step has work to do.
  const result = await runNight(fakeNight(dir, killPoint, { refuseFirstFix: true }));
  if (result.reason !== "queue empty") throw new Error(`the fake night stopped early: ${result.reason}`);
}

function processLaunch(script: string): Launch {
  // Compiled code is shared between the many children, which is most of their start-up time.
  const env = { ...scrubbedEnv(), NODE_COMPILE_CACHE: join(tmpdir(), "decoy-plug-cache") };
  return async (dir, killAt) => {
    const args = [script, "--child", dir, ...(killAt === null ? [] : [killAt])];
    const result = await runProcess({ command: process.execPath, args, cwd: dir, env, timeoutMs: 120_000 });
    const killed = result.signal === "SIGKILL";
    if (!killed && result.code !== 0) console.error(result.stderr);
    return killed;
  };
}

export async function main(args: readonly string[]): Promise<number> {
  const [flag, dir, killAt] = args;
  if (flag === "--child" && dir !== undefined) {
    await runChild(dir, killAt ?? null, () => process.kill(process.pid, "SIGKILL"));
    return 0;
  }
  const points = args.length === 0 ? KILL_POINTS : args;
  const launch = processLaunch(fileURLToPath(import.meta.url));
  const outcomes = await runPlugTest(points, launch, availableParallelism());
  console.log(formatTable(outcomes));
  return outcomes.every((outcome) => outcome.ok) ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
    },
  );
}
