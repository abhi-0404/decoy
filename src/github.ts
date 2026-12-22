import { isRecord, type JsonRecord } from "./json.js";
import type { CaseKind } from "./inspector.js";
import { runProcess, scrubbedEnv, type ProcessRunner } from "./system.js";

/** Every branch this tool pushes starts with this, so it can never push to a base branch. */
export const BRANCH_PREFIX = "night-fix/";

export interface PullRequest {
  readonly number: number;
  readonly url: string;
}

export interface NewPullRequest {
  readonly kind: CaseKind;
  readonly branch: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
}

export interface GitHubOptions {
  readonly owner: string;
  readonly repo: string;
  readonly token?: string;
  readonly fetch?: typeof fetch;
  readonly run?: ProcessRunner;
  readonly apiUrl?: string;
  readonly remoteUrl?: string;
}

/** There is deliberately no way to merge here. A human merges. */
export interface GitHub {
  /** Fetches a remote branch into the local repository. Null when the branch does not exist. */
  fetchBranch(cwd: string, branch: string): Promise<string | null>;
  pushBranch(cwd: string, branch: string): Promise<void>;
  findPullRequest(branch: string): Promise<PullRequest | null>;
  openPullRequest(request: NewPullRequest): Promise<PullRequest>;
  findComment(pr: number, marker: string): Promise<number | null>;
  comment(pr: number, body: string): Promise<number>;
}

/** Git runs this to get credentials. It names the variable, so the token is never an argument or a stored value. */
const HELPER = '!f() { test "$1" = get && echo username=x-access-token && echo "password=$GITHUB_TOKEN"; }; f';

const GIT_SETTINGS = ["-c", "credential.helper=", "-c", `credential.helper=${HELPER}`, "-c", "core.hooksPath=/dev/null"];

async function git(options: GitHubOptions, cwd: string, args: readonly string[]): Promise<string> {
  const run = options.run ?? runProcess;
  // Every call here talks to GitHub, so these are the only children that get the token.
  const token = options.token ?? process.env["GITHUB_TOKEN"] ?? "";
  const env = { ...scrubbedEnv(), GIT_TERMINAL_PROMPT: "0", GITHUB_TOKEN: token };
  const result = await run({ command: "git", args: [...GIT_SETTINGS, ...args], cwd, env, timeoutMs: 300_000 });
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

function remoteUrl(options: GitHubOptions): string {
  return options.remoteUrl ?? `https://github.com/${options.owner}/${options.repo}.git`;
}

async function fetchBranch(options: GitHubOptions, cwd: string, branch: string): Promise<string | null> {
  const listed = await git(options, cwd, ["ls-remote", remoteUrl(options), `refs/heads/${branch}`]);
  const sha = listed.split(/\s/)[0] ?? "";
  if (sha === "") return null;
  await git(options, cwd, ["fetch", "--no-tags", remoteUrl(options), `refs/heads/${branch}`]);
  return sha;
}

async function pushBranch(options: GitHubOptions, cwd: string, branch: string): Promise<void> {
  if (!branch.startsWith(BRANCH_PREFIX)) throw new Error(`refusing to push ${branch}: not a ${BRANCH_PREFIX} branch`);
  await git(options, cwd, ["push", remoteUrl(options), `HEAD:refs/heads/${branch}`]);
}

async function api(options: GitHubOptions, path: string, body?: JsonRecord): Promise<unknown> {
  const token = options.token ?? process.env["GITHUB_TOKEN"] ?? "";
  if (token === "") throw new Error("GITHUB_TOKEN is not set");
  const url = `${options.apiUrl ?? "https://api.github.com"}/repos/${options.owner}/${options.repo}${path}`;
  const response = await (options.fetch ?? fetch)(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "decoy",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub request ${path.split("?")[0]} failed with HTTP ${response.status}`);
  return response.json();
}

function toPullRequest(raw: unknown): PullRequest {
  if (!isRecord(raw) || typeof raw["number"] !== "number" || typeof raw["html_url"] !== "string") {
    throw new Error("GitHub returned no pull request");
  }
  return { number: raw["number"], url: raw["html_url"] };
}

async function list(options: GitHubOptions, path: string): Promise<unknown[]> {
  const body = await api(options, path);
  if (!Array.isArray(body)) throw new Error("GitHub returned no list");
  return body;
}

async function findPullRequest(options: GitHubOptions, branch: string): Promise<PullRequest | null> {
  const head = encodeURIComponent(`${options.owner}:${branch}`);
  const found = await list(options, `/pulls?state=all&head=${head}`);
  return found.length === 0 ? null : toPullRequest(found[0]);
}

async function openPullRequest(options: GitHubOptions, request: NewPullRequest): Promise<PullRequest> {
  if (request.kind !== "real") throw new Error(`refusing to open a pull request for a ${request.kind} case`);
  const { branch: head, base, title, body } = request;
  return toPullRequest(await api(options, "/pulls", { head, base, title, body }));
}

async function findComment(options: GitHubOptions, pr: number, marker: string): Promise<number | null> {
  const comments = await list(options, `/issues/${pr}/comments?per_page=100`);
  const found = comments
    .filter(isRecord)
    .find((item) => typeof item["body"] === "string" && item["body"].includes(marker));
  return typeof found?.["id"] === "number" ? found["id"] : null;
}

async function comment(options: GitHubOptions, pr: number, body: string): Promise<number> {
  const created = await api(options, `/issues/${pr}/comments`, { body });
  if (!isRecord(created) || typeof created["id"] !== "number") throw new Error("GitHub returned no comment");
  return created["id"];
}

export function createGitHub(options: GitHubOptions): GitHub {
  return {
    fetchBranch: (cwd, branch) => fetchBranch(options, cwd, branch),
    pushBranch: (cwd, branch) => pushBranch(options, cwd, branch),
    findPullRequest: (branch) => findPullRequest(options, branch),
    openPullRequest: (request) => openPullRequest(options, request),
    findComment: (pr, marker) => findComment(options, pr, marker),
    comment: (pr, body) => comment(options, pr, body),
  };
}
