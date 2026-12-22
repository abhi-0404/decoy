export interface DiffLine {
  readonly tag: " " | "+" | "-";
  readonly text: string;
  /** One-based line in the new text. For removed lines, the line they preceded. */
  readonly line: number;
}

/** table[i][j] is the length of the common subsequence of before[i..] and after[j..]. */
function commonLengths(before: readonly string[], after: readonly string[]): number[][] {
  const table = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      const row = table[i] as number[];
      const next = table[i + 1] as number[];
      row[j] = before[i] === after[j] ? (next[j + 1] ?? 0) + 1 : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  return table;
}

export function diffLines(beforeText: string, afterText: string): DiffLine[] {
  const before = beforeText.split("\n");
  const after = afterText.split("\n");
  const table = commonLengths(before, after);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      out.push({ tag: " ", text: after[j] as string, line: j + 1 });
      i += 1;
      j += 1;
    } else if (i < before.length && (j >= after.length || (table[i + 1]?.[j] ?? 0) >= (table[i]?.[j + 1] ?? 0))) {
      out.push({ tag: "-", text: before[i] as string, line: j + 1 });
      i += 1;
    } else {
      out.push({ tag: "+", text: after[j] as string, line: j + 1 });
      j += 1;
    }
  }
  return out;
}

export function lineCounts(before: string, after: string): { added: number; removed: number } {
  const lines = diffLines(before, after);
  const count = (tag: DiffLine["tag"]): number => lines.filter((entry) => entry.tag === tag).length;
  return { added: count("+"), removed: count("-") };
}

export function changedLines(before: string, after: string): Set<number> {
  return new Set(diffLines(before, after).flatMap((entry) => (entry.tag === "+" ? [entry.line] : [])));
}

interface Hunk {
  readonly oldStart: number;
  readonly newStart: number;
  readonly removed: string[];
  readonly added: string[];
}

function hunks(lines: readonly DiffLine[]): Hunk[] {
  const found: Hunk[] = [];
  let open: Hunk | null = null;
  let oldLine = 1;
  let newLine = 1;
  for (const { tag, text } of lines) {
    if (tag === " ") open = null;
    else if (open === null) {
      open = { oldStart: oldLine, newStart: newLine, removed: [], added: [] };
      found.push(open);
    }
    if (tag === "-") open?.removed.push(text);
    if (tag === "+") open?.added.push(text);
    if (tag !== "+") oldLine += 1;
    if (tag !== "-") newLine += 1;
  }
  return found;
}

/** As in a unified diff, an empty range is named by the line before it. */
function range(start: number, count: number): string {
  return `${count === 0 ? start - 1 : start},${count}`;
}

/** A unified diff with no context and no file headers. With the old text it rebuilds the new text exactly. */
export function exactDiff(before: string, after: string): string {
  return hunks(diffLines(before, after))
    .flatMap(({ oldStart, newStart, removed, added }) => [
      `@@ -${range(oldStart, removed.length)} +${range(newStart, added.length)} @@`,
      ...removed.map((text) => `-${text}`),
      ...added.map((text) => `+${text}`),
    ])
    .join("\n");
}

const HEADER = /^@@ -(\d+),(\d+) \+\d+,\d+ @@$/;

/** The new text of an `exactDiff`. Throws when the diff does not belong to `before`. */
export function applyDiff(before: string, diff: string): string {
  const old = before.split("\n");
  const out: string[] = [];
  let next = 0;
  for (const line of diff === "" ? [] : diff.split("\n")) {
    const header = HEADER.exec(line);
    if (header !== null) {
      const start = Number(header[1]) - (header[2] === "0" ? 0 : 1);
      if (start < next || start > old.length) throw new Error("the diff does not fit the file");
      out.push(...old.slice(next, start));
      next = start;
    } else if (line.startsWith("+")) out.push(line.slice(1));
    else if (line.startsWith("-") && old[next] === line.slice(1)) next += 1;
    else throw new Error("the diff does not fit the file");
  }
  return [...out, ...old.slice(next)].join("\n");
}

/** The lines of the old file that the diffs name, with a placeholder for every line neither of them touches. */
function namedBase(diffs: readonly string[]): string[] {
  const known: string[] = [];
  let next = 0;
  for (const line of diffs.flatMap((diff) => diff.split("\n"))) {
    const header = HEADER.exec(line);
    if (header !== null) next = Number(header[1]) - (header[2] === "0" ? 0 : 1);
    else if (line.startsWith("-")) {
      known[next] = line.slice(1);
      next += 1;
    }
    known.length = Math.max(known.length, next);
  }
  return Array.from({ length: known.length + 1 }, (_, index) => known[index] ?? `\0${index}`);
}

/**
 * How the result of `second` differs from the result of `first`, both exact diffs of one file, without needing
 * that file. Only changed lines are shown. Null when the two do not fit one file.
 */
export function betweenDiffs(first: string, second: string): string | null {
  const base = namedBase([first, second]).join("\n");
  try {
    return formatDiff(applyDiff(base, first), applyDiff(base, second), 0);
  } catch {
    return null;
  }
}

/** Hunks with no file headers, so a diff can never name a path or a branch. */
export function formatDiff(before: string, after: string, context = 3): string {
  const lines = diffLines(before, after);
  const shown = new Set<number>();
  lines.forEach((entry, index) => {
    if (entry.tag === " ") return;
    for (let near = index - context; near <= index + context; near += 1) shown.add(near);
  });
  const out: string[] = [];
  lines.forEach((entry, index) => {
    if (!shown.has(index)) return;
    if (index === 0 || !shown.has(index - 1)) out.push(`@@ line ${entry.line} @@`);
    out.push(`${entry.tag}${entry.text}`);
  });
  return out.join("\n");
}
