import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runProcess } from "../src/system.js";

const node = (script: string, extra: { input?: string; timeoutMs?: number } = {}) =>
  runProcess({ command: process.execPath, args: ["-e", script], cwd: process.cwd(), ...extra });

describe("runProcess", () => {
  it("passes stdin and returns output and exit code", async () => {
    const result = await node("process.stdin.pipe(process.stdout); process.stderr.write('e'); process.exitCode = 3", {
      input: "task",
    });
    expect(result).toEqual({ code: 3, stdout: "task", stderr: "e" });
  });

  it("kills a process that exceeds its timeout", async () => {
    const result = await node("setInterval(() => {}, 1000)", { timeoutMs: 200 });
    expect(result.code).not.toBe(0);
  });

  /** Starts a grandchild in its own session, which keeps the output open, and then `after`. */
  const spawning = (after: string): string =>
    [
      'const { spawn } = require("node:child_process");',
      'const options = { detached: true, stdio: ["ignore", "inherit", "inherit"] };',
      'const inner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], options);',
      "process.stdout.write(String(inner.pid));",
      after,
    ].join("\n");

  const isAlive = (pid: number): boolean => {
    try {
      return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
    } catch {
      return false;
    }
  };

  it.each([
    ["while its parent waits", "setInterval(() => {}, 1000);"],
    ["after its parent has exited", "inner.unref();"],
  ])("kills the whole tree, also a grandchild in another session %s", async (_name, after) => {
    const started = Date.now();
    const result = await node(spawning(after), { timeoutMs: 1_000 });
    expect(Date.now() - started).toBeLessThan(15_000);
    const pid = Number(result.stdout);
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false));
  });

  it("says that a timeout ended the process", async () => {
    const result = await node("setInterval(() => {}, 1000)", { timeoutMs: 200 });
    expect(result).toMatchObject({ code: 1, signal: "SIGKILL", stderr: expect.stringContaining("timed out") });
  });

  it("kills a process when asked to stop", async () => {
    const controller = new AbortController();
    const running = runProcess({
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000)"],
      cwd: process.cwd(),
      signal: controller.signal,
    });
    controller.abort();
    expect(await running).toMatchObject({ signal: "SIGKILL" });
  });

  it("rejects when the command does not exist", async () => {
    await expect(runProcess({ command: "no-such-command-decoy", args: [], cwd: process.cwd() })).rejects.toThrow();
  });
});
