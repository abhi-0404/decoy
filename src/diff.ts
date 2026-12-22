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

export function changedLines(before: string, after: string): Set<number> {
  return new Set(diffLines(before, after).flatMap((entry) => (entry.tag === "+" ? [entry.line] : [])));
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
