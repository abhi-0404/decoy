import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { killTree } from "./process-tree.js";

export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

export interface ProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly input?: string;
  /** No child runs for ever: without one, `DEFAULT_TIMEOUT_MS` applies. */
  readonly timeoutMs?: number;
  /** The whole environment of the child. Defaults to the minimal one. */
  readonly env?: NodeJS.ProcessEnv;
  /** Aborting kills the whole process tree. */
  readonly signal?: AbortSignal;
}

export interface ProcessResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** Present when a signal ended the process. */
  readonly signal?: NodeJS.Signals;
}

export type ProcessRunner = (request: ProcessRequest) => Promise<ProcessResult>;

export const DEFAULT_TIMEOUT_MS = 10 * 60_000;
export const GIT_TIMEOUT_MS = 2 * 60_000;
/** How long output may stay open after a kill or an exit before it is given up on. */
const DRAIN_MS = 3_000;

const PASSED_NAMES = new Set(["PATH", "HOME", "LANG", "TERM", "TMPDIR"]);

/** All a child process is given: enough to run, and none of this tool's keys or any other variable. */
export function scrubbedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => PASSED_NAMES.has(name)));
}

interface Ending {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
}

/**
 * Calls `finish` once, when the child is done. A timeout or an abort kills the whole tree. A process that
 * survives and holds the output open cannot delay the result for longer than `DRAIN_MS`. Returns the release
 * of the timers, for a child that never started.
 */
function watch(
  child: ChildProcessWithoutNullStreams,
  request: ProcessRequest,
  mark: string,
  finish: (ending: Ending) => void,
): () => void {
  let timedOut = false;
  let done = false;
  let fallback: NodeJS.Timeout | undefined;
  const release = (): void => {
    done = true;
    clearTimeout(timer);
    clearTimeout(fallback);
    request.signal?.removeEventListener("abort", stop);
  };
  const end = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (done) return;
    release();
    child.stdout.destroy();
    child.stderr.destroy();
    finish({ code, signal, timedOut });
  };
  const giveUp = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (done) return;
    fallback ??= setTimeout(() => {
      killTree(child.pid, mark);
      end(code, signal);
    }, DRAIN_MS);
  };
  const stop = (): void => {
    killTree(child.pid, mark);
    giveUp(null, "SIGKILL");
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, request.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  child.on("exit", giveUp);
  child.on("close", end);
  request.signal?.addEventListener("abort", stop, { once: true });
  if (request.signal?.aborted === true) stop();
  return release;
}

/** Runs a command without a shell. */
export const runProcess: ProcessRunner = (request) =>
  new Promise((resolve, reject) => {
    // An environment variable of this child alone, which everything it starts inherits.
    const mark = `DECOY_TREE_${randomBytes(8).toString("hex")}`;
    const env = { ...(request.env ?? scrubbedEnv()), [mark]: "1" };
    const child = spawn(request.command, [...request.args], { cwd: request.cwd, detached: true, env });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    // A child that exits without reading stdin raises EPIPE; its exit code reports the failure.
    child.stdin.on("error", () => undefined);
    const release = watch(child, request, mark, ({ code, signal, timedOut }) => {
      const limit = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const note = timedOut ? `\ntimed out after ${limit} ms` : "";
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: `${Buffer.concat(stderr).toString("utf8")}${note}`,
        ...(signal === null ? {} : { signal }),
      });
    });
    child.on("error", (error) => {
      release();
      reject(error);
    });
    child.stdin.end(request.input ?? "");
  });
