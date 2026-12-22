import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRunning } from "./lock.js";

export type ScratchKind = "tests" | "tirion";

/** The owner's process id is in the name, so a later run can tell which folders a killed one left. */
const SCRATCH = /^decoy-(?:tests|tirion)-(\d+)-/;

export function makeScratch(kind: ScratchKind, root: string = tmpdir()): Promise<string> {
  return mkdtemp(join(root, `decoy-${kind}-${process.pid}-`));
}

/** Removes the scratch folders of processes that no longer run. Best effort. */
export async function sweepScratch(root: string = tmpdir()): Promise<void> {
  const names = await readdir(root).catch(() => []);
  const left = names.filter((name) => {
    const owner = SCRATCH.exec(name)?.[1];
    return owner !== undefined && !isRunning(Number(owner));
  });
  const remove = (name: string): Promise<void> =>
    rm(join(root, name), { recursive: true, force: true }).catch(() => undefined);
  await Promise.all(left.map(remove));
}
