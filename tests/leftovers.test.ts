import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeScratch, sweepScratch } from "../src/scratch.js";
import { runFacts } from "../src/summary.js";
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

describe("facts for the Reporter", () => {
  const entry = (step: string, caseId: string | null, data: JsonValue): LedgerEntry => ({
    time: "2026-12-18T00:00:00.000Z",
    step,
    caseId,
    data,
  });

  it("are labelled sentences with no list of zeros", () => {
    const facts = runFacts([], "queue empty");
    expect(facts.ready).toEqual(["No pull request is ready to merge."]);
    expect(facts.needsYou).toEqual(["Nothing needs you."]);
    expect(facts.reviewer.join(" ")).toContain("No deliberately broken fix (decoy) was judged");
    expect(JSON.stringify(facts)).not.toMatch(/\b0\b/);
    expect(facts.lock[0]).toContain("The lock is closed");
  });

  it("name what is ready, what needs the developer and why the lock is closed", () => {
    const review = { verdict: "refuse", answered: true, testsPassed: true };
    const facts = runFacts(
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
    expect(facts.ready).toEqual(["Ready to merge: 1 pull request: pull request #4 in src/a.ts."]);
    expect(facts.needsYou).toEqual(["Needs you: 1 issue: K2 (needs a choice)."]);
    expect(facts.reviewer[0]).toBe("Deliberately broken fixes (decoys) judged: 1. The reviewer refused 1 of them.");
    expect(facts.lock.join(" ")).toContain("Still needed:");
  });
});
