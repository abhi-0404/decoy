import { spawn } from "node:child_process";

export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

export interface ProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly input?: string;
  readonly timeoutMs?: number;
  /** The whole environment of the child. Defaults to this process's environment. */
  readonly env?: NodeJS.ProcessEnv;
  /** Aborting kills the whole process group. */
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

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group has already exited.
  }
}

const PRIVATE_NAMES = ["GITHUB_TOKEN", "GH_TOKEN", "SONAR_TOKEN", "GEMINI_API_KEY"];

/** The environment for code that changes or runs the target repository, without this tool's own keys. */
export function scrubbedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !PRIVATE_NAMES.includes(name)));
}

/** Runs a command without a shell. A timeout kills the whole process group. */
export const runProcess: ProcessRunner = (request) =>
  new Promise((resolve, reject) => {
    const env = request.env === undefined ? {} : { env: request.env };
    const child = spawn(request.command, [...request.args], { cwd: request.cwd, detached: true, ...env });
    const abort = (): void => killGroup(child.pid);
    request.signal?.addEventListener("abort", abort, { once: true });
    if (request.signal?.aborted === true) abort();
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer =
      request.timeoutMs === undefined ? undefined : setTimeout(() => killGroup(child.pid), request.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    // A child that exits without reading stdin raises EPIPE; its exit code reports the failure.
    child.stdin.on("error", () => undefined);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", abort);
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        ...(signal === null ? {} : { signal }),
      });
    });
    child.stdin.end(request.input ?? "");
  });
