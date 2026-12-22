/** One changed character in the text of a string or regex literal, or undefined when none is safe to change. */

const PUNCTUATION = new Map([
  ["/", "."],
  [".", ","],
  [",", ";"],
  [";", ","],
  [":", ";"],
  ["-", "_"],
  ["_", "-"],
  [" ", "_"],
]);

function neighbour(char: string): string | undefined {
  if (!/[a-z0-9]/i.test(char)) return undefined;
  const step = /[z9]/i.test(char) ? -1 : 1;
  return String.fromCodePoint((char.codePointAt(0) ?? 0) + step);
}

function replaceAt(text: string, index: number, value: string): string {
  return `${text.slice(0, index)}${value}${text.slice(index + 1)}`;
}

/** The last position, not part of an escape, for which `change` gives a new character. */
function changeLast(body: string, change: (char: string) => string | undefined): string | undefined {
  for (let index = body.length - 1; index >= 0; index -= 1) {
    const next = body[index - 1] === "\\" ? undefined : change(body[index] as string);
    if (next !== undefined) return replaceAt(body, index, next);
  }
  return undefined;
}

/** `raw` includes the quotes. */
export function changeString(raw: string): string | undefined {
  const body = raw.slice(1, -1);
  if (/\\[ux]/.test(body)) return undefined;
  const changed = changeLast(body, neighbour) ?? changeLast(body, (char) => PUNCTUATION.get(char));
  return changed === undefined ? undefined : `${raw[0]}${changed}${raw.at(-1)}`;
}

const QUANTIFIERS = new Map([
  ["+", "*"],
  ["*", "+"],
]);

/** `raw` includes the slashes and flags. Named groups are left alone, because code reads them by name. */
export function changeRegex(raw: string): string | undefined {
  const end = raw.lastIndexOf("/");
  const body = raw.slice(1, end);
  if (body.includes("(?<") || /\\[ux]/.test(body)) return undefined;
  const changed = changeLast(body, (char) => QUANTIFIERS.get(char)) ?? changeLast(body, neighbour);
  return changed === undefined ? undefined : `/${changed}${raw.slice(end)}`;
}
