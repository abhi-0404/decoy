import { readdirSync, readFileSync } from "node:fs";

/** Reads a /proc file, or nothing where there is no /proc or the process is gone or not ours. */
function procText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function processIds(): number[] {
  try {
    return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(Number);
  } catch {
    return [];
  }
}

function parentOf(pid: number): number {
  const stat = procText(`/proc/${pid}/stat`);
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1] ?? 0);
}

function carries(pid: number, mark: string): boolean {
  return procText(`/proc/${pid}/environ`).split("\0").includes(`${mark}=1`);
}

/** The root, every process that inherited its mark, and every descendant of those. */
function members(root: number, mark: string): number[] {
  const all = processIds().filter((pid) => pid !== process.pid);
  const found = new Set(all.filter((pid) => pid === root || carries(pid, mark)));
  const parents = all.map((pid) => [pid, parentOf(pid)] as const);
  let size = 0;
  while (found.size > size) {
    size = found.size;
    for (const [pid, parent] of parents) if (found.has(parent)) found.add(pid);
  }
  return [...found];
}

function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // It has already exited.
  }
}

/**
 * Kills a child and everything it started, including processes that left its process group. `mark` is an
 * environment variable name given to that child alone. A second pass catches a fork made during the first.
 */
export function killTree(root: number | undefined, mark: string): void {
  if (root === undefined) return;
  for (let pass = 0; pass < 2; pass += 1) {
    const found = members(root, mark);
    kill(-root);
    found.forEach(kill);
  }
}
