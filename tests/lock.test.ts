import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { acquireLock } from "../src/lock.js";
import { tempDir, writeFiles } from "./helpers.js";

describe("run lock", () => {
  it("admits one holder at a time", () => {
    const dir = tempDir();
    const release = acquireLock(dir);
    expect(() => acquireLock(dir)).toThrow(`pid ${process.pid}`);
    release();
    acquireLock(dir)();
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each([
    ["of a process that has exited", { pid: spawnSync(process.execPath, ["-e", ""]).pid, started: null }],
    ["whose process id now belongs to another process", { pid: process.pid, started: "earlier-boot:1" }],
    ["that cannot be read", "garbage"],
  ])("passes over a lock %s", (_name, owner) => {
    const dir = tempDir();
    writeFiles(dir, { "lock.4": JSON.stringify(owner) });
    const release = acquireLock(dir);
    expect(readdirSync(dir)).toEqual(["lock.5"]);
    release();
  });
});
