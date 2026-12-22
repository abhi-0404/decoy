import { spawn } from "node:child_process";

export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

export interface ProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly input?: string;
  readonly timeoutMs?: number;
}

export interface ProcessResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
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

/** Runs a command without a shell. A timeout kills the whole process group. */
export const runProcess: ProcessRunner = (request) =>
  new Promise((resolve, reject) => {
    const child = spawn(request.command, [...request.args], { cwd: request.cwd, detached: true });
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
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
    child.stdin.end(request.input ?? "");
  });
