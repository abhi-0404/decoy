import { rm } from "node:fs/promises";
import { BRANCH_PREFIX } from "./github.js";
import type { CaseKind } from "./inspector.js";
import { runProcess, type ProcessRunner } from "./system.js";

export async function git(cwd: string, args: readonly string[], run: ProcessRunner = runProcess): Promise<string> {
  const result = await run({ command: "git", args: ["-c", "core.hooksPath=/dev/null", ...args], cwd });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

export async function removeWorktree(repoDir: string, dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await git(repoDir, ["worktree", "prune"]);
}

/** A fresh detached checkout of `sha`. Whatever an earlier or killed attempt left there is removed. */
export async function resetWorktree(repoDir: string, dir: string, sha: string): Promise<void> {
  await removeWorktree(repoDir, dir);
  await git(repoDir, ["worktree", "add", "--force", "--detach", dir, sha]);
}

export function branchName(issueKey: string): string {
  return `${BRANCH_PREFIX}${issueKey.replace(/[^\w-]+/g, "-")}`;
}

export interface Commit {
  readonly kind: CaseKind;
  readonly file: string;
  readonly message: string;
}

/** Commits the file already written in the worktree. Only a real fix may ever become a commit. */
export async function commitFix(dir: string, commit: Commit): Promise<string> {
  if (commit.kind !== "real") throw new Error(`refusing to commit a ${commit.kind} case`);
  const identity = ["-c", "user.name=Decoy", "-c", "user.email=night@decoy.invalid", "-c", "commit.gpgsign=false"];
  await git(dir, ["add", "--", commit.file]);
  await git(dir, [...identity, "commit", "-m", commit.message]);
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

export async function treeOf(dir: string, commit: string): Promise<string> {
  return (await git(dir, ["rev-parse", `${commit}^{tree}`])).trim();
}
