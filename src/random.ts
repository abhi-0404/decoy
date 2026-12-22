import { createHash } from "node:crypto";

export type Random = () => number;

/** A repeatable stream in [0, 1) derived from the seed by hashing a counter. */
export function seededRandom(seed: string): Random {
  let counter = 0;
  return () => {
    counter += 1;
    const digest = createHash("sha256").update(`${seed}:${counter}`).digest();
    return digest.readUInt32BE(0) / 2 ** 32;
  };
}

export function shuffle<T>(items: readonly T[], random: Random): T[] {
  return items
    .map((item) => ({ item, order: random() }))
    .sort((a, b) => a.order - b.order)
    .map(({ item }) => item);
}
