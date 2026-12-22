import { appendFileSync, closeSync, mkdirSync, openSync, fsyncSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { headOf, lineHash, rawLines, toEntry } from "./chain.js";
import { basicCredential } from "./git-auth.js";
import { isRecord, type JsonValue } from "./json.js";
import { systemClock, type Clock } from "./system.js";

export interface LedgerEntry {
  readonly time: string;
  readonly step: string;
  readonly caseId: string | null;
  readonly data: JsonValue;
  /** SHA-256 of the raw line before this one. */
  readonly prev?: string;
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
  /** The value as it would be written. Hash this, so the hash covers exactly what is logged. */
  redacted<T extends JsonValue>(value: T): T;
  /** The number of the last line and its hash. */
  head(): { entry: number; head: string };
}

const REDACTED = "[redacted]";
const SECRET_NAME = /(api[_-]?key|token|secret|password|authorization)$/i;
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[\w-]{16,}/g,
  /\bgh[opsur]_\w{16,}/g,
  /\bgithub_pat_\w{16,}/g,
  /\bAIza[\w-]{20,}/g,
  /\bsq[uap]_[0-9a-f]{20,}/g,
];
const AUTHORIZATION = /\b(Bearer|Basic)\s+([\w.~+/=-]{8,})/gi;

export function secretsFromEnv(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.entries(env).flatMap(([name, value]) =>
    isSecretName(name) && value !== undefined && value.length >= 8 ? [value] : [],
  );
}

/** A SonarQube project key is a public identifier, and redacting it would break links and lookups. */
function isSecretName(name: string): boolean {
  return /TOKEN|KEY|SECRET|PASSWORD/i.test(name) && !/PROJECT_KEY$/i.test(name);
}

/** Plain words such as "Basic validation" are left alone, so ordinary source is not changed. */
function isCredential(scheme: string, value: string): boolean {
  if (scheme.toLowerCase() === "basic") return Buffer.from(value, "base64").toString("utf8").includes(":");
  const words = value.endsWith(".") ? value.slice(0, -1) : value;
  return /[^A-Za-z-]/.test(words);
}

function redactText(text: string, secrets: readonly string[]): string {
  const withoutValues = secrets.reduce((out, secret) => out.replaceAll(secret, REDACTED), text);
  const withoutKeys = SECRET_PATTERNS.reduce((out, pattern) => out.replace(pattern, REDACTED), withoutValues);
  return withoutKeys.replace(AUTHORIZATION, (found, scheme: string, value: string) =>
    isCredential(scheme, value) ? REDACTED : found,
  );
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

interface Cache {
  /** The size of the file the entries were read from. */
  size: number;
  /** The file ends part way through a line. */
  torn: boolean;
  /** Hashes of the unreadable lines at the end, which the next append records. */
  cut: string[];
  lines: number;
  head: string;
  entries: LedgerEntry[];
}

function fileSize(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

function load(path: string): Cache {
  const size = fileSize(path);
  const text = size === 0 ? "" : readFileSync(path, "utf8");
  const lines = rawLines(text);
  const parsed = lines.map(toEntry);
  // A kill during a write can leave a partial line. It is skipped here and recorded by the next append.
  const torn = text !== "" && !text.endsWith("\n");
  const readable = parsed.findLastIndex((entry) => entry !== null);
  const cut = torn ? lines.slice(readable + 1).map(lineHash) : [];
  const entries = parsed.filter((entry) => entry !== null);
  return { size, torn, cut, lines: lines.length, head: headOf(lines), entries };
}

function appendLine(path: string, text: string): void {
  const handle = openSync(path, "a");
  try {
    appendFileSync(handle, text);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}

/** A clock that jumped backwards gives the time of the entry before. */
function notBefore(time: string, last: string | undefined): string {
  return last !== undefined && Date.parse(last) > Date.parse(time) ? last : time;
}

/** Writes one chained line and brings the cache up to date. */
function writeEntry(path: string, known: Cache, entry: LedgerEntry): void {
  const time = notBefore(entry.time, known.entries.at(-1)?.time);
  const { step, caseId, data } = entry;
  const line = JSON.stringify({ time, step, caseId, data, prev: known.head });
  const text = `${known.torn ? "\n" : ""}${line}\n`;
  appendLine(path, text);
  known.size += Buffer.byteLength(text);
  known.torn = false;
  known.lines += 1;
  known.head = lineHash(line);
  const written = toEntry(line);
  if (written !== null) known.entries.push(written);
}

/** The file is read once, and again only if something else has changed its size. */
function cachedFile(path: string) {
  let cache: Cache | undefined;
  const current = (): Cache => {
    if (cache === undefined || cache.size !== fileSize(path)) cache = load(path);
    return cache;
  };
  const append = (entry: LedgerEntry): void => {
    const known = current();
    const { cut } = known;
    if (cut.length > 0) {
      known.cut = [];
      const repair = { time: entry.time, step: "ledger.repaired", caseId: null, data: { lineSha256: cut } };
      writeEntry(path, known, repair);
    }
    writeEntry(path, known, entry);
  };
  const head = (): { entry: number; head: string } => ({ entry: current().lines, head: current().head });
  return { entries: (): readonly LedgerEntry[] => current().entries, append, head };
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
  const given = (options.secrets ?? secretsFromEnv(process.env)).filter((secret) => secret !== "");
  const secrets = [...given, ...given.map(basicCredential)];
  const directory = join(root, "runs", runId);
  const path = join(directory, "ledger.jsonl");

  const file = cachedFile(path);

  const append = (step: string, caseId: string | null, data: JsonValue): void => {
    mkdirSync(directory, { recursive: true });
    const entry = redact({ time: clock().toISOString(), step, caseId, data }, secrets);
    file.append(entry as unknown as LedgerEntry);
  };

  const once = async <T extends JsonValue>(
    key: string,
    lookup: () => Promise<T | undefined>,
    action: () => Promise<T>,
  ): Promise<T> => {
    // Keys are compared after redaction, because that is how they were written.
    const stored = redactText(key, secrets);
    const done = recordedResult(file.entries(), stored);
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

  const redacted = <T extends JsonValue>(value: T): T => redact(value, secrets) as T;

  return { path, append, entries: () => [...file.entries()], once, redacted, head: file.head };
}
