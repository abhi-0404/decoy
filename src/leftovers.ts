import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { sweepScratch } from "./scratch.js";
import { removeWorktrees } from "./worktree.js";

async function folders(path: string): Promise<string[]> {
  const found = await readdir(path, { withFileTypes: true }).catch(() => []);
  return found.filter((entry) => entry.isDirectory()).map((entry) => join(path, entry.name));
}

/** Every worktree folder of every run under `root`. */
async function worktreeFolders(root: string): Promise<string[]> {
  const runs = await folders(join(root, "runs"));
  const issues = await Promise.all(runs.map((run) => folders(join(run, "issues"))));
  return issues.flat().map((issue) => join(issue, "worktrees")).filter((path) => existsSync(path));
}

/**
 * Removes worktrees and scratch copies that are no longer in use, also those a kill left behind. Only the holder
 * of the runs lock may call this. One at a time, since each removal also prunes the repository.
 */
export async function sweepLeftovers(root: string, repoDir: string): Promise<void> {
  for (const folder of await worktreeFolders(root)) await removeWorktrees(repoDir, folder);
  await sweepScratch();
}
