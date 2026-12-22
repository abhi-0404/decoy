/** Escaping for text that comes from outside: issues, reviewers, errors and agents. */

function escape(text: string): string {
  // An underscore inside a word cannot start emphasis, so names like new_coverage stay readable.
  return text.replace(/[\\|<>[\]`*~&]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, String.raw`\$&`);
}

/** Keeps the text on one line and unable to break a table or add markup. */
export function cell(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "unknown";
  return escape(String(value).replace(/\s+/g, " "));
}

/** Several lines of text that cannot start a heading, list or quote. */
export function paragraph(text: string): string[] {
  return text.split("\n").map((line) =>
    escape(line.trim())
      .replace(/^[#\-+=]/, String.raw`\$&`)
      .replace(/^(\d+)([.)])/, String.raw`$1\$2`),
  );
}

/** A code block whose fence is longer than any run of backticks inside it. */
export function codeBlock(language: string, text: string): string[] {
  const runs = [...text.matchAll(/`+/g)].map((match) => match[0].length + 1);
  const fence = "`".repeat(Math.max(3, ...runs));
  return [`${fence}${language}`, text, fence];
}

/** A web address is left as a link; anything else is escaped. */
export function link(value: unknown): string {
  return typeof value === "string" && /^https?:\/\/[^\s<>|`()[\]]+$/.test(value) ? value : cell(value);
}
