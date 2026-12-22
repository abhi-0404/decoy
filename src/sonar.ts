import { isRecord } from "./json.js";

export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly message: string;
  readonly file: string;
  readonly line: number | null;
}

export type GateStatus = "OK" | "ERROR" | "NONE";

export interface SonarOptions {
  readonly projectKey: string;
  readonly allowedRules: readonly string[];
  readonly token?: string;
  readonly organization?: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export interface SonarClient {
  listIssues(): Promise<SonarIssue[]>;
  gateStatus(pr: number): Promise<GateStatus>;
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

async function listIssues(options: SonarOptions): Promise<SonarIssue[]> {
  // An empty rules filter would mean every rule to the server.
  if (options.allowedRules.length === 0) return [];
  const issues: SonarIssue[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = await getJson(options, "/api/issues/search", issueQuery(options, page));
    if (!isRecord(body) || !Array.isArray(body["issues"])) throw new Error("SonarQube returned no issue list");
    issues.push(...body["issues"].flatMap((raw: unknown) => toIssue(raw, options)));
    if (body["issues"].length < PAGE_SIZE) break;
  }
  return issues;
}

/** NONE covers no analysis, unknown values and failed requests. None of them passes. */
async function gateStatus(options: SonarOptions, pr: number): Promise<GateStatus> {
  try {
    const body = await getJson(options, "/api/qualitygates/project_status", {
      projectKey: options.projectKey,
      pullRequest: String(pr),
    });
    const projectStatus = isRecord(body) ? body["projectStatus"] : undefined;
    const status = isRecord(projectStatus) ? projectStatus["status"] : undefined;
    return status === "OK" || status === "ERROR" ? status : "NONE";
  } catch {
    return "NONE";
  }
}

export function createSonarClient(options: SonarOptions): SonarClient {
  return {
    listIssues: () => listIssues(options),
    gateStatus: (pr) => gateStatus(options, pr),
  };
}
