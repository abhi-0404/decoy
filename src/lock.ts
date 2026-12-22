import { linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord, parseJson } from "./json.js";

/** `started` tells a process apart from a later one that was given the same id. */
interface Owner {
  readonly pid: number;
  readonly started: string | null;
}

const NAME = /^lock\.(\d+)$/;

/** State and start time from Linux. Null elsewhere, or when the process is gone. */
function processStat(pid: number): { state: string; started: string } | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return { state: fields[0] ?? "", started: `${boot}:${fields[19] ?? ""}` };
  } catch {
    return null;
  }
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isAlive(owner: Owner): boolean {
  if (!isRunning(owner.pid)) return false;
  const stat = processStat(owner.pid);
  if (stat === null || owner.started === null) return true;
  return stat.state !== "Z" && stat.started === owner.started;
}

function readOwner(path: string): Owner | null {
  try {
    const value = parseJson(readFileSync(path, "utf8"));
    if (!isRecord(value) || typeof value["pid"] !== "number") return null;
    const started = value["started"];
    return { pid: value["pid"], started: typeof started === "string" ? started : null };
  } catch {
    return null;
  }
}

function generations(dir: string): number[] {
  return readdirSync(dir)
    .flatMap((name) => {
      const found = NAME.exec(name);
      return found === null ? [] : [Number(found[1])];
    })
    .sort((a, b) => a - b);
}

/** A hard link appears with its content already written, and only one process can create it. */
function claim(path: string): boolean {
  const temporary = `${path}.${process.pid}.tmp`;
  const owner: Owner = { pid: process.pid, started: processStat(process.pid)?.started ?? null };
  writeFileSync(temporary, JSON.stringify(owner));
  try {
    linkSync(temporary, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * Takes the lock of `dir` and returns its release. A lock left by a dead process is passed over by taking the
 * next number, so two processes can never both remove and replace the same file.
 */
export function acquireLock(dir: string): () => void {
  mkdirSync(dir, { recursive: true });
  const file = (generation: number): string => join(dir, `lock.${generation}`);
  for (;;) {
    const taken = generations(dir);
    const top = taken.at(-1) ?? 0;
    const holder = top === 0 ? null : readOwner(file(top));
    if (holder !== null && isAlive(holder)) {
      throw new Error(`another night or once process (pid ${holder.pid}) is using ${dir}`);
    }
    if (!claim(file(top + 1))) continue;
    for (const old of taken) rmSync(file(old), { force: true });
    return () => rmSync(file(top + 1), { force: true });
  }
}
