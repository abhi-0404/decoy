/** HTML built from a template that escapes every value, so no text from the ledger can become markup. */

export class Markup {
  constructor(readonly text: string) {}
}

export type Part = Markup | string | number | readonly Markup[];

const ENTITIES = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

/** Characters that are invisible or reorder the text around them, which could disguise a diff. */
function isHidden(code: number): boolean {
  const reorders = (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
  return code === 0 || code === 0x200e || code === 0x200f || reorders;
}

function escapeChar(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  if (isHidden(code)) return "[U+" + code.toString(16).toUpperCase().padStart(4, "0") + "]";
  return ENTITIES.get(char) ?? char;
}

export function escapeHtml(text: string): string {
  return Array.from(text, escapeChar).join("");
}

function render(part: Part): string {
  if (part instanceof Markup) return part.text;
  if (typeof part === "string") return escapeHtml(part);
  if (typeof part === "number") return String(part);
  return part.map((item) => item.text).join("\n");
}

export function html(strings: TemplateStringsArray, ...parts: Part[]): Markup {
  const pieces = strings.map((text, index) => {
    const part = parts[index];
    return part === undefined ? text : text + render(part);
  });
  return new Markup(pieces.join(""));
}

export const NOTHING = new Markup("");

export function list(items: readonly string[]): Markup {
  const rows = items.map((item) => html`<li>${item}</li>`);
  return html`<ul>${rows}</ul>`;
}

export function section(id: string, heading: string, body: Markup | readonly Markup[]): Markup {
  return html`<section aria-labelledby="${id}">
<h2 id="${id}">${heading}</h2>
${body}
</section>`;
}

function lineClass(line: string): string {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  return line.startsWith("-") ? "del" : "same";
}

/** A diff in its own scrolling box. The leading sign tells the lines apart without color. */
export function diffBlock(diff: string, label: string): Markup {
  const lines = diff.split("\n").map((line) => html`<span class="${lineClass(line)}">${line}</span>`);
  return html`<pre tabindex="0" aria-label="${label}"><code>${lines}</code></pre>`;
}
