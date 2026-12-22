export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A string or a number as text, and `fallback` for anything that would print as [object Object]. */
export function textOf(value: unknown, fallback = "unknown"): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : fallback;
}

/** Returns undefined for text that is not valid JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
