import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, fsyncSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord, parseJson, type JsonValue } from "./json.js";
import { systemClock, type Clock } from "./system.js";

export interface LedgerEntry {
  readonly time: string;
  readonly step: string;
  readonly caseId: string | null;
  readonly data: JsonValue;
}

export interface LedgerOptions {
  readonly root: string;
  readonly runId: string;
  readonly clock?: Clock;
  /** Exact values that must never be written. Defaults to the secrets in process.env. */
  readonly secrets?: readonly string[];
}

export interface Ledger {
  readonly path: string;
  append(step: string, caseId: string | null, data: JsonValue): void;
  entries(): LedgerEntry[];
  once<T extends JsonValue>(key: string, lookup: () => Promise<T | undefined>, action: () => Promise<T>): Promise<T>;
}

const REDACTED = "[redacted]";
const SECRET_NAME = /(api[_-]?key|token|secret|password|authorization)$/i;
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[\w-]{16,}/g,
  /\bgh[opsur]_\w{16,}/g,
  /\bgithub_pat_\w{16,}/g,
  /\bAIza[\w-]{20,}/g,
  /\bsq[uap]_[0-9a-f]{20,}/g,
  /\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi,
];

export function secretsFromEnv(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.entries(env).flatMap(([name, value]) =>
    isSecretName(name) && value !== undefined && value.length >= 8 ? [value] : [],
  );
}

/** A SonarQube project key is a public identifier, and redacting it would break links and lookups. */
function isSecretName(name: string): boolean {
  return /TOKEN|KEY|SECRET|PASSWORD/i.test(name) && !/PROJECT_KEY$/i.test(name);
}

function redactText(text: string, secrets: readonly string[]): string {
  const withoutValues = secrets.reduce((out, secret) => out.replaceAll(secret, REDACTED), text);
  return SECRET_PATTERNS.reduce((out, pattern) => out.replace(pattern, REDACTED), withoutValues);
}

function redact(value: JsonValue, secrets: readonly string[]): JsonValue {
  if (typeof value === "string") return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redact(item, secrets));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      redactText(name, secrets),
      SECRET_NAME.test(name) && typeof item === "string" ? REDACTED : redact(item, secrets),
    ]),
  );
}

function toEntry(line: string): LedgerEntry[] {
  const parsed = parseJson(line);
  if (!isRecord(parsed) || typeof parsed["step"] !== "string") return [];
  return [parsed as unknown as LedgerEntry];
}

function readEntries(path: string): LedgerEntry[] {
  if (!existsSync(path)) return [];
  // A kill during a write can leave a partial line. It is skipped.
  return readFileSync(path, "utf8").split("\n").flatMap(toEntry);
}

function appendLine(path: string, line: string): void {
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  const separator = existing === "" || existing.endsWith("\n") ? "" : "\n";
  const handle = openSync(path, "a");
  try {
    appendFileSync(handle, `${separator}${line}\n`);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}

function unusable(key: string): Error {
  return new Error(`the result of "${key}" cannot be used: redaction would change it, so it is not returned`);
}

function recordedResult(entries: readonly LedgerEntry[], key: string): { value: JsonValue } | undefined {
  for (const entry of entries) {
    const { step, data } = entry;
    if (step === "once.result" && isRecord(data) && data["key"] === key) return { value: data["value"] as JsonValue };
  }
  return undefined;
}

export function createLedger(options: LedgerOptions): Ledger {
  const { root, runId, clock = systemClock } = options;
  if (!/^[\w-]+$/.test(runId)) throw new Error("runId may only hold letters, digits, _ and -");
  const secrets = (options.secrets ?? secretsFromEnv(process.env)).filter((secret) => secret !== "");
  const directory = join(root, "runs", runId);
  const path = join(directory, "ledger.jsonl");

  const append = (step: string, caseId: string | null, data: JsonValue): void => {
    mkdirSync(directory, { recursive: true });
    const entry = redact({ time: clock().toISOString(), step, caseId, data }, secrets);
    appendLine(path, JSON.stringify(entry));
  };

  const once = async <T extends JsonValue>(
    key: string,
    lookup: () => Promise<T | undefined>,
    action: () => Promise<T>,
  ): Promise<T> => {
    // Keys are compared after redaction, because that is how they were written.
    const stored = redactText(key, secrets);
    const done = recordedResult(readEntries(path), stored);
    if (done !== undefined) {
      // An older run may have stored a redacted value.
      if (JSON.stringify(done.value).includes(REDACTED)) throw unusable(stored);
      return done.value as T;
    }
    append("once.intent", null, { key });
    const found = await lookup();
    const value = found === undefined ? await action() : found;
    if (JSON.stringify(redact(value, secrets)) !== JSON.stringify(value)) throw unusable(stored);
    append("once.result", null, { key, value, alreadyDone: found !== undefined });
    return value;
  };

  return { path, append, entries: () => readEntries(path), once };
}
