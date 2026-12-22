import { describe, expect, it } from "vitest";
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

  it("rejects when the command does not exist", async () => {
    await expect(runProcess({ command: "no-such-command-decoy", args: [], cwd: process.cwd() })).rejects.toThrow();
  });
});
