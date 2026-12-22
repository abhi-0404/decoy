import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { BRANCH_PREFIX } from "./github.js";
import type { CaseKind } from "./inspector.js";
import { runProcess, scrubbedEnv, type ProcessRunner } from "./system.js";

export async function git(
  cwd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = scrubbedEnv(),
  run: ProcessRunner = runProcess,
): Promise<string> {
  const result = await run({ command: "git", args: ["-c", "core.hooksPath=/dev/null", ...args], cwd, env });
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

/**
 * A checkout of `sha` at a path never used before. A Tirion process left over from a killed run keeps writing
 * to its own old path, which nothing reads again.
 */
export async function freshWorktree(repoDir: string, folder: string, sha: string): Promise<string> {
  const dir = join(folder, `w-${randomBytes(6).toString("hex")}`);
  await resetWorktree(repoDir, dir, sha);
  return dir;
}

/** Best effort: a leftover process may still be writing into one of them. */
export async function removeWorktrees(repoDir: string, folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  await git(repoDir, ["worktree", "prune"]);
}

export function branchName(issueKey: string): string {
  return `${BRANCH_PREFIX}${issueKey.replace(/[^\w-]+/g, "-")}`;
}

export interface Author {
  readonly name: string;
  readonly email: string;
}

export interface Commit {
  readonly kind: CaseKind;
  readonly file: string;
  readonly message: string;
  readonly author: Author;
}

/** Commits the file already written in the worktree. Only a real fix may ever become a commit. */
export async function commitFix(dir: string, commit: Commit): Promise<string> {
  if (commit.kind !== "real") throw new Error(`refusing to commit a ${commit.kind} case`);
  const { name, email } = commit.author;
  // These variables win over every git setting, including author.name and committer.name.
  const env = {
    ...scrubbedEnv(),
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
  };
  await git(dir, ["add", "--", commit.file]);
  await git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", commit.message], env);
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

export async function treeOf(dir: string, commit: string): Promise<string> {
  return (await git(dir, ["rev-parse", `${commit}^{tree}`])).trim();
}
