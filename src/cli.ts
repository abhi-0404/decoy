import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createRetryingModelProvider } from "@future-agi/omega-core";
import { loadConfig, type Config } from "./config.js";
import { InterruptedError, type Adapters } from "./env.js";
import { NEEDS_HUMAN_EXIT, NeedsHumanError } from "./errors.js";
import { examTable, HALVES, runExam } from "./exam.js";
import { isPromptVersion } from "./agents/skeptic.js";
import { createGitHub } from "./github.js";
import { writeHtmlReport } from "./html/page.js";
import { isRecord, parseJson, textOf } from "./json.js";
import { createLedger } from "./ledger.js";
import { createGeminiModel, DEFAULT_SKEPTIC_MODEL } from "./agents/model.js";
import { runNight } from "./night.js";
import { readRecheck } from "./recheck.js";
import { writeReport } from "./summary.js";
import { verifyRun } from "./verify-run.js";
import { createSonarClient } from "./sonar.js";
import { runProcess, systemClock } from "./system.js";
import { createCopyTestRunner } from "./testrun.js";
import { createCopyTypeCheck } from "./typecheck.js";
import { renderStats } from "./stats.js";
import { tirionFixer } from "./tirion.js";

const USAGE = "usage: pnpm night | pnpm once [--issue KEY] | pnpm report [--run RUN_ID] [--html] | pnpm verify --run RUN_ID [--anchors FILE] | pnpm stats --run RUN_ID | pnpm exam --run RUN_ID [--prompt v1|v2] [--half tune|test|all]";

function required(name: string): string {
  const value = process.env[name] ?? "";
  if (value === "") throw new Error(`${name} is not set`);
  return value;
}

function adapters(config: Config, skepticModel: string, signal: AbortSignal): Adapters {
  required("GITHUB_TOKEN");
  return {
    github: createGitHub({ owner: config.owner, repo: config.repo }),
    sonar: createSonarClient({
      projectKey: config.projectKey,
      organization: config.organization,
      allowedRules: config.allowedRules,
      // Optional: a public project needs none.
      token: process.env["SONAR_TOKEN"] ?? "",
    }),
    fix: tirionFixer(config.tirion, signal),
    model: createRetryingModelProvider(createGeminiModel({ model: skepticModel })),
    testRunner: (dir, file) =>
      createCopyTestRunner({ repoDir: dir, file, modulesDir: join(config.repoDir, "node_modules") }),
    typeCheck: (dir, file) =>
      createCopyTypeCheck({ repoDir: dir, file, modulesDir: join(config.repoDir, "node_modules") }),
  };
}

function abortableSleep(signal: AbortSignal): (ms: number) => Promise<void> {
  return (ms) =>
    new Promise((resolve, reject) => {
      const stop = (): void => {
        clearTimeout(timer);
        reject(new InterruptedError());
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      }, ms);
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
    });
}

/** A bad config or a missing key will not put itself right, so the supervisor must not restart on it. */
function setUp<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw new NeedsHumanError(error instanceof Error ? error.message : String(error));
  }
}

function exitCode(reason: string): number {
  if (reason.startsWith("needs a human")) return NEEDS_HUMAN_EXIT;
  if (reason === "interrupted") return 130;
  return reason.startsWith("error") ? 1 : 0;
}

async function versions(): Promise<Record<string, string>> {
  const manifest = parseJson(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const dependencies = isRecord(manifest) && isRecord(manifest["dependencies"]) ? manifest["dependencies"] : {};
  const tirion = await runProcess({ command: "tirion", args: ["--version"], cwd: process.cwd(), timeoutMs: 60_000 });
  return {
    decoy: isRecord(manifest) ? textOf(manifest["version"]) : "unknown",
    node: process.version,
    tirion: tirion.stdout.trim() || "unknown",
    ...Object.fromEntries(Object.entries(dependencies).map(([name, version]) => [name, textOf(version)])),
  };
}

function option(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

async function start(mode: "night" | "once", args: readonly string[]): Promise<void> {
  const root = process.cwd();
  const config = setUp(() => loadConfig(root));
  const skepticModel = process.env["DECOY_SKEPTIC_MODEL"] || DEFAULT_SKEPTIC_MODEL;
  const controller = new AbortController();
  for (const name of ["SIGTERM", "SIGINT"] as const) process.once(name, () => controller.abort());
  const issueKey = option(args, "--issue");
  const result = await runNight({
    root,
    mode,
    config,
    skepticModel,
    adapters: setUp(() => adapters(config, skepticModel, controller.signal)),
    versions: await versions(),
    clock: systemClock,
    sleep: abortableSleep(controller.signal),
    signal: controller.signal,
    log: (line) => console.log(line),
    ...(issueKey === undefined ? {} : { issueKey }),
  });
  console.log(`run ${result.runId} stopped: ${result.reason}`);
  console.log(`report: ${result.reportPath}`);
  process.exitCode = exitCode(result.reason);
}

function latestRunId(root: string, args: readonly string[]): string {
  const given = option(args, "--run");
  if (given !== undefined) return given;
  const folder = join(root, "runs");
  const ledger = (name: string): string => join(folder, name, "ledger.jsonl");
  const names = existsSync(folder) ? readdirSync(folder).filter((name) => existsSync(ledger(name))) : [];
  const newest = names
    .map((name) => ({ name, time: statSync(ledger(name)).mtimeMs }))
    .sort((a, b) => b.time - a.time)[0];
  if (newest === undefined) throw new Error("there is no run yet");
  return newest.name;
}

function printStats(root: string, runId: string): void {
  const entries = createLedger({ root, runId }).entries();
  if (entries.length === 0) throw new Error(`there is no ledger for run ${runId}`);
  console.log(renderStats(entries, readRecheck(join(root, "runs", runId), entries)));
}

async function exam(args: readonly string[]): Promise<void> {
  const root = process.cwd();
  const runId = option(args, "--run");
  const prompt = option(args, "--prompt") ?? "v1";
  const given = option(args, "--half") ?? "all";
  const half = HALVES.find((known) => known === given);
  if (runId === undefined || half === undefined || !isPromptVersion(prompt)) throw new Error(USAGE);
  const skepticModel = process.env["DECOY_SKEPTIC_MODEL"] || DEFAULT_SKEPTIC_MODEL;
  const report = await runExam({
    root,
    runId,
    prompt,
    half,
    repoDir: setUp(() => loadConfig(root)).repoDir,
    model: setUp(() => createRetryingModelProvider(createGeminiModel({ model: skepticModel }))),
    clock: systemClock,
    sleep: (ms) => sleep(ms),
  });
  console.log(examTable(report));
}

async function main(args: readonly string[]): Promise<void> {
  const [command, ...rest] = args;
  if (command === "night" || command === "once") {
    await start(command, rest);
    return;
  }
  if (command === "exam") {
    await exam(rest);
    return;
  }
  if (command !== "report" && command !== "verify" && command !== "stats") throw new Error(USAGE);
  const root = process.cwd();
  const runId = latestRunId(root, rest);
  if (command === "stats") {
    printStats(root, runId);
    return;
  }
  if (command === "verify") {
    const file = option(rest, "--anchors");
    const { text, ok } = verifyRun(root, runId, file === undefined ? undefined : readFileSync(file, "utf8"));
    console.log(text);
    if (!ok) process.exitCode = 1;
    return;
  }
  const ledger = createLedger({ root, runId });
  const runDir = join(root, "runs", runId);
  console.log(writeReport(ledger, runDir));
  if (rest.includes("--html")) console.log(await writeHtmlReport(ledger, runId, runDir, targetRepo(root)));
}

/** The report needs no config. With one, the page can show the code around each change. */
function targetRepo(root: string): string | undefined {
  try {
    return loadConfig(root).repoDir;
  } catch {
    return undefined;
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = error instanceof NeedsHumanError ? NEEDS_HUMAN_EXIT : 1;
}
