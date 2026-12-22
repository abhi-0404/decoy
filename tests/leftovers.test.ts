import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeScratch, sweepScratch } from "../src/scratch.js";
import { runSentences } from "../src/summary.js";
import type { LedgerEntry } from "../src/ledger.js";
import type { JsonValue } from "../src/json.js";
import { git, tempDir, writeFiles } from "./helpers.js";
import { linkModules, removeWorktree, removeWorktrees } from "../src/worktree.js";

function repository(): string {
  const dir = tempDir();
  writeFiles(dir, { "a.txt": "a\n", ".gitignore": "node_modules/\n" });
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  writeFiles(dir, { "node_modules/pkg/index.js": "kept\n" });
  return dir;
}

describe("installed packages in a worktree", () => {
  it.each<[string, (repo: string, folder: string) => Promise<void>]>([
    ["one worktree", (repo, folder) => removeWorktree(repo, join(folder, "w"))],
    ["every worktree", (repo, folder) => removeWorktrees(repo, folder)],
  ])("removes the link and keeps its target with %s", async (_name, remove) => {
    const repo = repository();
    const folder = tempDir();
    const dir = join(folder, "w");
    git(repo, "worktree", "add", "--detach", dir);
    await linkModules(repo, dir);
    await linkModules(repo, dir);
    expect(readFileSync(join(dir, "node_modules/pkg/index.js"), "utf8")).toBe("kept\n");
    expect(spawnSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }).stdout).toBe("");
    expect(readFileSync(join(repo, ".git/info/exclude"), "utf8").match(/^\/node_modules$/gm)).toHaveLength(1);
    await remove(repo, folder);
    expect(existsSync(dir)).toBe(false);
    expect(readFileSync(join(repo, "node_modules/pkg/index.js"), "utf8")).toBe("kept\n");
    expect(spawnSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }).stdout).toBe("");
  });
});

describe("scratch copies", () => {
  it("removes those of processes that are gone and keeps those still in use", async () => {
    const root = tempDir();
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFiles(root, { [`decoy-tests-${gone}-x/f`]: "", [`decoy-tirion-${gone}-y/f`]: "", "other/f": "" });
    const own = await makeScratch("tests", root);
    await sweepScratch(root);
    expect(readdirSync(root).sort()).toEqual([own.slice(root.length + 1), "other"].sort());
  });
});

describe("sentences for the Reporter", () => {
  const entry = (step: string, caseId: string | null, data: JsonValue): LedgerEntry => ({
    time: "2026-12-18T00:00:00.000Z",
    step,
    caseId,
    data,
  });

  const texts = (entries: readonly LedgerEntry[], reason: string): Record<string, string> =>
    Object.fromEntries(runSentences(entries, reason).map(({ id, text }) => [id, text]));

  it("are sentences with ids and no list of zeros", () => {
    const facts = texts([], "queue empty");
    expect(Object.keys(facts)).toEqual(["stop", "ready", "needs", "decoys", "lock"]);
    expect(facts["ready"]).toBe("No pull request is ready to merge.");
    expect(facts["needs"]).toBe("Nothing needs you.");
    expect(facts["decoys"]).toContain("No deliberately broken fix (decoy) was judged");
    expect(JSON.stringify(facts)).not.toMatch(/\b0\b/);
    expect(facts["lock"]).toContain("The lock is closed");
  });

  it("name what is ready, what needs the developer and why the lock is closed", () => {
    const review = { verdict: "refuse", answered: true, testsPassed: true };
    const facts = texts(
      [
        entry("case.fixed", "r", { issueKey: "K1", accepted: true }),
        entry("case.pr", "r", { number: 4 }),
        entry("case.gate", "r", { status: "OK" }),
        entry("case.revealed", "r", { kind: "real", hashMatches: true, file: "src/a.ts" }),
        entry("case.reviewed", "d", review),
        entry("case.revealed", "d", { kind: "decoy", hashMatches: true }),
        entry("issue.parked", null, { issueKey: "K2", reason: "needs a choice" }),
      ],
      "time limit",
    );
    expect(facts["ready"]).toBe("Ready to merge: 1 pull request: pull request #4 in src/a.ts.");
    expect(facts["needs"]).toBe("Needs you: 1 issue: K2 (needs a choice).");
    expect(facts["decoys"]).toBe("The reviewer refused every deliberately broken fix (decoy) it judged: 1 of 1.");
    expect(facts["lock"]).toContain("Still needed:");
  });
});
