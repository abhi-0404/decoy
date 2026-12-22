import { isRecord } from "./json.js";

export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly message: string;
  readonly file: string;
  readonly line: number | null;
}

export type GateStatus = "OK" | "ERROR" | "NONE";

export interface GateCondition {
  readonly metric: string;
  readonly comparator: string;
  readonly threshold: string;
  readonly actual: string;
}

export interface GateResult {
  readonly status: GateStatus;
  readonly failedConditions: readonly GateCondition[];
}

/** What SonarQube last analyzed for a pull request. */
export interface Analysis {
  readonly commit: string | null;
  readonly date: string | null;
}

export interface SonarOptions {
  readonly projectKey: string;
  readonly allowedRules: readonly string[];
  readonly token?: string;
  readonly organization?: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** A pull request number, or a branch name such as "main". */
export type Target = number | string;

/** Every read works without a token on a public project. */
export interface SonarClient {
  /** Open issues of the main branch, or of the given target. */
  listIssues(target?: Target): Promise<SonarIssue[]>;
  gateStatus(target: Target): Promise<GateResult>;
  analysis(target: Target): Promise<Analysis>;
}

function targetQuery(target: Target): Record<string, string> {
  return typeof target === "number" ? { pullRequest: String(target) } : { branch: target };
}

const PAGE_SIZE = 100;
const MAX_PAGES = 100;

async function getJson(options: SonarOptions, path: string, query: Record<string, string>): Promise<unknown> {
  const url = new URL(path, options.baseUrl ?? "https://sonarcloud.io");
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  const token = options.token ?? "";
  const response = await (options.fetch ?? fetch)(url, {
    headers: token === "" ? {} : { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
  });
  if (!response.ok) throw new Error(`SonarQube request ${url.pathname} failed with HTTP ${response.status}`);
  return response.json();
}

function toIssue(raw: unknown, options: SonarOptions): SonarIssue[] {
  if (!isRecord(raw)) return [];
  const { key, rule, message, component, line } = raw;
  if (typeof key !== "string" || typeof rule !== "string" || typeof message !== "string") return [];
  const prefix = `${options.projectKey}:`;
  if (typeof component !== "string" || !component.startsWith(prefix)) return [];
  if (!options.allowedRules.includes(rule)) return [];
  return [{ key, rule, message, file: component.slice(prefix.length), line: typeof line === "number" ? line : null }];
}

function issueQuery(options: SonarOptions, page: number): Record<string, string> {
  return {
    componentKeys: options.projectKey,
    rules: options.allowedRules.join(","),
    impactSoftwareQualities: "MAINTAINABILITY",
    issueStatuses: "OPEN,CONFIRMED",
    ps: String(PAGE_SIZE),
    p: String(page),
    ...(options.organization === undefined ? {} : { organization: options.organization }),
  };
}

async function listIssues(options: SonarOptions, target?: Target): Promise<SonarIssue[]> {
  // An empty rules filter would mean every rule to the server.
  if (options.allowedRules.length === 0) return [];
  const issues: SonarIssue[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const query = { ...issueQuery(options, page), ...(target === undefined ? {} : targetQuery(target)) };
    const body = await getJson(options, "/api/issues/search", query);
    if (!isRecord(body) || !Array.isArray(body["issues"])) throw new Error("SonarQube returned no issue list");
    issues.push(...body["issues"].flatMap((raw: unknown) => toIssue(raw, options)));
    if (body["issues"].length < PAGE_SIZE) break;
  }
  return issues;
}

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "unknown";
}

function failedConditions(projectStatus: Record<string, unknown>): GateCondition[] {
  const conditions: unknown[] = Array.isArray(projectStatus["conditions"]) ? projectStatus["conditions"] : [];
  return conditions.flatMap((raw) => {
    if (!isRecord(raw) || raw["status"] !== "ERROR") return [];
    const { metricKey, comparator, errorThreshold, actualValue } = raw;
    return [{ metric: text(metricKey), comparator: text(comparator), threshold: text(errorThreshold), actual: text(actualValue) }];
  });
}

const NO_RESULT: GateResult = { status: "NONE", failedConditions: [] };

/** NONE covers no analysis, unknown values and failed requests. None of them passes. */
async function gateStatus(options: SonarOptions, target: Target): Promise<GateResult> {
  try {
    const body = await getJson(options, "/api/qualitygates/project_status", {
      projectKey: options.projectKey,
      ...targetQuery(target),
    });
    const projectStatus = isRecord(body) ? body["projectStatus"] : undefined;
    if (!isRecord(projectStatus)) return NO_RESULT;
    const status = projectStatus["status"];
    if (status !== "OK" && status !== "ERROR") return NO_RESULT;
    return { status, failedConditions: failedConditions(projectStatus) };
  } catch {
    return NO_RESULT;
  }
}

async function analysis(options: SonarOptions, target: Target): Promise<Analysis> {
  const unknown: Analysis = { commit: null, date: null };
  const pull = typeof target === "number";
  const path = pull ? "/api/project_pull_requests/list" : "/api/project_branches/list";
  const field = pull ? "pullRequests" : "branches";
  const name = pull ? "key" : "name";
  try {
    const body = await getJson(options, path, { project: options.projectKey });
    const list: unknown[] = isRecord(body) && Array.isArray(body[field]) ? body[field] : [];
    const found = list.filter(isRecord).find((item) => item[name] === String(target));
    if (found === undefined) return unknown;
    const commit = isRecord(found["commit"]) ? found["commit"]["sha"] : undefined;
    const date = found["analysisDate"];
    return { commit: typeof commit === "string" ? commit : null, date: typeof date === "string" ? date : null };
  } catch {
    return unknown;
  }
}

export function createSonarClient(options: SonarOptions): SonarClient {
  return {
    listIssues: (target) => listIssues(options, target),
    gateStatus: (target) => gateStatus(options, target),
    analysis: (target) => analysis(options, target),
  };
}
