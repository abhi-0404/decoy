import { isAbsolute, resolve } from "node:path";
import { isRecord, type JsonRecord } from "./json.js";
import { readJson } from "./store.js";

export interface Config {
  readonly repoDir: string;
  readonly owner: string;
  readonly repo: string;
  readonly baseBranch: string;
  readonly projectKey: string;
  readonly organization: string;
  readonly allowedRules: readonly string[];
  /** Issues in files whose path starts with one of these are skipped. */
  readonly excludePaths: readonly string[];
  /** Author and committer of every real fix. */
  readonly commitAuthor: { readonly name: string; readonly email: string };
  readonly paceMinutes: number;
  readonly limits: { readonly hours: number; readonly usd: number };
  readonly tirion: {
    readonly model: string;
    readonly timeoutSeconds: number;
    readonly maxModelRequests: number;
    /** Charged to the USD limit when a run reports no cost. */
    readonly unknownRunUsd: number;
  };
  readonly gate: { readonly pollSeconds: number; readonly timeoutMinutes: number };
  /** Skeptic prices. Without them its tokens are recorded but not priced. */
  readonly skeptic: { readonly usdPerMillionInputTokens: number; readonly usdPerMillionOutputTokens: number } | null;
}

function record(value: unknown, name: string): JsonRecord {
  if (!isRecord(value)) throw new Error(`config: ${name} must be an object`);
  return value;
}

function text(source: JsonRecord, name: string, pattern: RegExp = /\S/): string {
  const value = source[name];
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`config: ${name} is missing or invalid`);
  return value;
}

function amount(source: JsonRecord, name: string, fallback?: number, allowZero = false): number {
  const value = source[name] ?? fallback;
  const valid = typeof value === "number" && Number.isFinite(value) && (allowZero ? value >= 0 : value > 0);
  if (!valid) throw new Error(`config: ${name} must be a ${allowZero ? "number of 0 or more" : "positive number"}`);
  return value;
}

function rules(value: unknown): string[] {
  const valid = Array.isArray(value) && value.length > 0 && value.every((rule) => typeof rule === "string" && rule !== "");
  if (!valid) throw new Error("config: allowedRules must be a list of rule names");
  return value as string[];
}

function prefixes(value: unknown): string[] {
  if (value === undefined) return [];
  const valid = Array.isArray(value) && value.every((path) => typeof path === "string" && path !== "");
  if (!valid) throw new Error("config: excludePaths must be a list of path prefixes");
  return value as string[];
}

function commitAuthor(value: unknown): Config["commitAuthor"] {
  const source = record(value, "commitAuthor");
  return {
    name: text(source, "name", /^[^<>\n]*[^<>\s][^<>\n]*$/),
    email: text(source, "email", /^[^\s<>@]+@[^\s<>@]+$/),
  };
}

function tirion(value: unknown): Config["tirion"] {
  const source = record(value, "tirion");
  return {
    model: text(source, "model", /^[\w.:/-]+$/),
    timeoutSeconds: amount(source, "timeoutSeconds"),
    maxModelRequests: amount(source, "maxModelRequests"),
    unknownRunUsd: amount(source, "unknownRunUsd", 1, true),
  };
}

function gate(value: unknown): Config["gate"] {
  const source = record(value ?? {}, "gate");
  return { pollSeconds: amount(source, "pollSeconds", 30), timeoutMinutes: amount(source, "timeoutMinutes", 20) };
}

function skeptic(value: unknown): Config["skeptic"] {
  if (value === undefined) return null;
  const source = record(value, "skeptic");
  return {
    usdPerMillionInputTokens: amount(source, "usdPerMillionInputTokens", undefined, true),
    usdPerMillionOutputTokens: amount(source, "usdPerMillionOutputTokens", undefined, true),
  };
}

/** A relative repoDir is read from `baseDir`, the folder of the config file. */
export function parseConfig(value: unknown, baseDir: string): Config {
  const source = record(value, "the file");
  const limits = record(source["limits"], "limits");
  const repoDir = text(source, "repoDir");
  return {
    repoDir: isAbsolute(repoDir) ? repoDir : resolve(baseDir, repoDir),
    owner: text(source, "owner", /^[\w.-]+$/),
    repo: text(source, "repo", /^[\w.-]+$/),
    baseBranch: text(source, "baseBranch", /^[\w./-]+$/),
    projectKey: text(source, "projectKey"),
    organization: text(source, "organization"),
    allowedRules: rules(source["allowedRules"]),
    excludePaths: prefixes(source["excludePaths"]),
    commitAuthor: commitAuthor(source["commitAuthor"]),
    paceMinutes: amount(source, "paceMinutes", undefined, true),
    limits: { hours: amount(limits, "hours"), usd: amount(limits, "usd") },
    tirion: tirion(source["tirion"]),
    gate: gate(source["gate"]),
    skeptic: skeptic(source["skeptic"]),
  };
}

export function loadConfig(baseDir: string, fileName = "decoy.config.json"): Config {
  const value = readJson(resolve(baseDir, fileName));
  if (value === undefined) throw new Error(`config: ${fileName} is missing or not JSON`);
  return parseConfig(value, baseDir);
}
