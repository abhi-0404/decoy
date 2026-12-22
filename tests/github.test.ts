import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { createGitHub, type GitHubOptions } from "../src/github.js";
import { runProcess, scrubbedEnv, type ProcessRequest } from "../src/system.js";
import { commitFix, resetWorktree } from "../src/worktree.js";
import { git, tempDir, writeFiles } from "./helpers.js";

interface Call {
  readonly url: string;
  readonly method: string | undefined;
  readonly auth: string | null;
  readonly body: string;
}

function client(replies: unknown[], calls: Call[] = [], extra: Partial<GitHubOptions> = {}) {
  const fake: typeof fetch = async (input, init) => {
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ url: String(input), method: init?.method, auth, body: String(init?.body ?? "") });
    const reply = replies.shift();
    return reply instanceof Response ? reply : Response.json(reply);
  };
  return createGitHub({ owner: "me", repo: "app", token: "secret-token", fetch: fake, ...extra });
}

const request = { kind: "real" as const, branch: "night-fix/K", base: "main", title: "t", body: "b" };
const pull = { number: 7, html_url: "https://example.invalid/7" };

describe("GitHub pull requests", () => {
  it("opens one for a real fix with the token in a header only", async () => {
    const calls: Call[] = [];
    expect(await client([pull], calls).openPullRequest(request)).toEqual({ number: 7, url: pull.html_url });
    expect(calls[0]).toMatchObject({
      url: "https://api.github.com/repos/me/app/pulls",
      method: "POST",
      auth: "Bearer secret-token",
    });
    expect(calls[0]?.body).not.toContain("secret-token");
  });

  it.each(["decoy", "control"] as const)("blocks a %s pull request without any request", async (kind) => {
    const calls: Call[] = [];
    await expect(client([pull], calls).openPullRequest({ ...request, kind })).rejects.toThrow("refusing");
    expect(calls).toEqual([]);
  });

  it("finds an existing one by head branch", async () => {
    const calls: Call[] = [];
    const github = client([[pull], []], calls);
    expect(await github.findPullRequest("night-fix/K")).toEqual({ number: 7, url: pull.html_url });
    expect(await github.findPullRequest("night-fix/K")).toBeNull();
    expect(calls[0]?.url).toContain("/pulls?state=all&head=me%3Anight-fix%2FK");
  });

  it("finds and writes comments", async () => {
    const github = client([[{ id: 1, body: "other" }, { id: 2, body: "x <!-- m --> y" }], [], { id: 3 }]);
    expect(await github.findComment(7, "<!-- m -->")).toBe(2);
    expect(await github.findComment(7, "<!-- m -->")).toBeNull();
    expect(await github.comment(7, "hi")).toBe(3);
  });

  it("has no way to merge", () => {
    expect(Object.keys(client([])).filter((name) => /merge/i.test(name))).toEqual([]);
  });

  it("fails on HTTP errors and unexpected bodies", async () => {
    const failed = client([new Response("", { status: 422 })]);
    await expect(failed.openPullRequest(request)).rejects.toThrow("HTTP 422");
    await expect(client([{}]).openPullRequest(request)).rejects.toThrow("no pull request");
    await expect(client([{}]).findPullRequest("b")).rejects.toThrow("no list");
    await expect(client([{}]).comment(1, "b")).rejects.toThrow("no comment");
  });

  it("needs a token", async () => {
    vi.stubEnv("GITHUB_TOKEN", "");
    const github = createGitHub({ owner: "me", repo: "app" });
    await expect(github.findPullRequest("b")).rejects.toThrow("GITHUB_TOKEN");
    vi.unstubAllEnvs();
  });
});

describe("git pushes", () => {
  it("never puts the token in an argument, and only pushes night-fix branches", async () => {
    vi.stubEnv("GITHUB_TOKEN", "env-secret-value");
    const seen: ProcessRequest[] = [];
    const run = async (asked: ProcessRequest) => {
      seen.push(asked);
      return { code: 0, stdout: "", stderr: "" };
    };
    const github = createGitHub({ owner: "me", repo: "app", run });
    await github.pushBranch("/tmp", "night-fix/K");
    await expect(github.pushBranch("/tmp", "main")).rejects.toThrow("refusing to push");
    expect(await github.fetchBranch("/tmp", "main")).toBeNull();
    expect(seen).toHaveLength(2);
    expect(seen[0]?.args).toContain("https://github.com/me/app.git");
    expect(JSON.stringify(seen.map((item) => item.args))).not.toContain("env-secret-value");
    vi.unstubAllEnvs();
  });

  it("sends the token to github.com only, as a header set in the environment", async () => {
    const seen: ProcessRequest[] = [];
    const run = async (asked: ProcessRequest) => {
      seen.push(asked);
      return { code: 0, stdout: "", stderr: "" };
    };
    await createGitHub({ owner: "me", repo: "app", token: "env-secret-value", run }).pushBranch("/tmp", "night-fix/K");
    const env = seen[0]?.env;
    const headerFor = (url: string): string =>
      execFileSync("git", ["config", "--get-urlmatch", "http.extraheader", url], {
        env: { ...env, GIT_CONFIG_NOSYSTEM: "1", HOME: tempDir() },
        cwd: tempDir(),
        encoding: "utf8",
      }).trim();
    const basic = Buffer.from("x-access-token:env-secret-value").toString("base64");
    expect(headerFor("https://github.com/me/app.git")).toBe(`AUTHORIZATION: basic ${basic}`);
    expect(() => headerFor("https://example.com/me/app.git")).toThrow();
    expect(seen[0]?.args.join(" ")).not.toContain(basic);
    expect(Object.values(env ?? {})).not.toContain("env-secret-value");
  });

  it("keeps the token and its base64 form out of error text", async () => {
    const basic = Buffer.from("x-access-token:env-secret-value").toString("base64");
    const run = async () => ({ code: 1, stdout: "", stderr: `env-secret-value ${basic}` });
    const github = createGitHub({ owner: "a", repo: "b", token: "env-secret-value", run });
    await expect(github.pushBranch(".", "night-fix/K")).rejects.toThrow("git push failed: [redacted] [redacted]");
  });

  it("reports a git failure", async () => {
    const run = async () => ({ code: 1, stdout: "", stderr: "denied" });
    await expect(createGitHub({ owner: "a", repo: "b", run }).pushBranch(".", "night-fix/K")).rejects.toThrow("denied");
  });

  it("passes a child only the five names it needs", () => {
    const kept = { PATH: "/bin", HOME: "/h", LANG: "C", TERM: "dumb", TMPDIR: "/t" };
    const keys = { GITHUB_TOKEN: "a", SONAR_TOKEN: "b", GEMINI_API_KEY: "c", ANTHROPIC_API_KEY: "d", SHELL: "sh" };
    expect(scrubbedEnv({ ...kept, ...keys })).toEqual(kept);
  });

  it("gives the token to the git calls that talk to GitHub and to no other child", async () => {
    vi.stubEnv("GITHUB_TOKEN", "env-secret-value");
    vi.stubEnv("ANTHROPIC_API_KEY", "other-secret");
    const seen: ProcessRequest[] = [];
    const run = async (asked: ProcessRequest) => {
      seen.push(asked);
      return { code: 0, stdout: "", stderr: "" };
    };
    await createGitHub({ owner: "me", repo: "app", run }).pushBranch("/tmp", "night-fix/K");
    expect(seen[0]?.env?.["GIT_CONFIG_COUNT"]).toBe("3");
    expect(seen[0]?.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    const print = "process.stdout.write(Object.keys(process.env).join())";
    const child = await runProcess({ command: process.execPath, args: ["-e", print], cwd: process.cwd() });
    expect(child.stdout).not.toMatch(/TOKEN|API_KEY/);
    vi.unstubAllEnvs();
  });
});

describe("commits", () => {
  it.each(["decoy", "control"] as const)("refuses to commit a %s", async (kind) => {
    const author = { name: "A", email: "a@example.invalid" };
    await expect(commitFix(tempDir(), { kind, file: "a.ts", message: "m", author })).rejects.toThrow(
      "refusing to commit",
    );
  });

  it("uses the configured author and committer, with no trailers", async () => {
    const repo = tempDir();
    writeFiles(repo, { "a.ts": "one\n" });
    git(repo, "init", "-q");
    git(repo, "config", "author.name", "Someone Else");
    git(repo, "config", "committer.email", "else@example.invalid");
    const author = { name: "Real Person", email: "real@example.invalid" };
    await commitFix(repo, { kind: "real", file: "a.ts", message: "Fix it", author });
    const log = await runProcess({ command: "git", args: ["log", "--format=%an <%ae>|%cn <%ce>|%B"], cwd: repo });
    const person = "Real Person <real@example.invalid>";
    expect(log.stdout.trim()).toBe(`${person}|${person}|Fix it`);
  });

  it("resets a dirty or half made worktree", async () => {
    const repo = tempDir();
    writeFiles(repo, { "a.ts": "one\n" });
    git(repo, "init", "-q");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "base");
    const sha = (await runProcess({ command: "git", args: ["rev-parse", "HEAD"], cwd: repo })).stdout.trim();
    const dir = `${tempDir()}/tree`;
    await resetWorktree(repo, dir, sha);
    writeFiles(dir, { "a.ts": "dirty\n", "extra.ts": "x" });
    await resetWorktree(repo, dir, sha);
    const status = await runProcess({ command: "git", args: ["status", "--porcelain"], cwd: dir });
    expect(status.stdout).toBe("");
    await expect(resetWorktree(repo, dir, "nope")).rejects.toThrow("git worktree add");
  });
});
