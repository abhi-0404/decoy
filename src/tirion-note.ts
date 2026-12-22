/** Cutting down what Tirion said, for the ledger, the pull request and the report. */

/** At most `max` characters, the three dots of a cut included. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

const WARNING = /\b(warning|caution|breaking|changes\s+behavior|note\s+that|however|could\s+not)/i;
const SENTENCE_END = /(?<=[.!?])\s+|\n+/;
const MAX_NOTE = 200;
const LEAD = 50;

/** From the first sentence with a warning word, or null when there is none. */
export function warningNote(message: string): string | null {
  const sentences = message.split(SENTENCE_END);
  const first = sentences.findIndex((sentence) => WARNING.test(sentence));
  if (first === -1) return null;
  const rest = sentences.slice(first).join(" ").replace(/\s+/g, " ").trim();
  // A warning word late in a long sentence must not be cut off.
  const at = rest.search(WARNING);
  return clip(at < MAX_NOTE - LEAD ? rest : `...${rest.slice(at - LEAD)}`, MAX_NOTE);
}
