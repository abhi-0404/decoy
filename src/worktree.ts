import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, lstat, mkdir, readdir, readFile, rm, symlink, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { BRANCH_PREFIX } from "./github.js";
import type { CaseKind } from "./inspector.js";
import { GIT_TIMEOUT_MS, runProcess, scrubbedEnv, type ProcessRunner } from "./system.js";

export const MODULES = "node_modules";

export async function git(
  cwd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = scrubbedEnv(),
  run: ProcessRunner = runProcess,
): Promise<string> {
  const full = ["-c", "core.hooksPath=/dev/null", ...args];
  const result = await run({ command: "git", args: full, cwd, env, timeoutMs: GIT_TIMEOUT_MS });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** Without a trailing slash the pattern also matches a link. It is kept in .git, so no tracked file changes. */
async function excludeModules(repoDir: string): Promise<void> {
  const listed = await git(repoDir, ["rev-parse", "--git-path", "info/exclude"]);
  const path = resolve(repoDir, listed.trim());
  const text = await readFile(path, "utf8").catch(() => "");
  const pattern = `/${MODULES}`;
  if (text.split("\n").includes(pattern)) return;
  await mkdir(dirname(path), { recursive: true });
  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  await appendFile(path, `${separator}${pattern}\n`);
}

/** Gives a worktree the installed packages of the repository, as a link. */
export async function linkModules(repoDir: string, dir: string): Promise<void> {
  const source = resolve(repoDir, MODULES);
  const target = join(dir, MODULES);
  if (!existsSync(source) || existsSync(target)) return;
  await excludeModules(repoDir);
  await symlink(source, target, "dir");
}

/** Removes the link itself, never what it points to. */
export async function unlinkModules(dir: string): Promise<void> {
  const path = join(dir, MODULES);
  const found = await lstat(path).catch(() => null);
  if (found?.isSymbolicLink() === true) await unlink(path);
}

export async function removeWorktree(repoDir: string, dir: string): Promise<void> {
  await unlinkModules(dir);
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
  const names = await readdir(folder).catch(() => []);
  await Promise.all(names.map((name) => unlinkModules(join(folder, name)).catch(() => undefined)));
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
