import { describe, expect, it } from "vitest";
import { createSonarClient, type SonarOptions } from "../src/sonar.js";

interface Seen {
  url: URL;
  headers: Record<string, string>;
}

function fakeFetch(reply: (url: URL) => Response): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fake: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    return reply(url);
  };
  return { fetch: fake, seen };
}

const client = (fetchFake: typeof fetch, extra: Partial<SonarOptions> = {}) =>
  createSonarClient({ projectKey: "org_app", allowedRules: ["typescript:S1"], fetch: fetchFake, ...extra });

const issue = (n: number, extra: object = {}) => ({
  key: `K${n}`,
  rule: "typescript:S1",
  message: "Fix it",
  component: `org_app:src/f${n}.ts`,
  line: n,
  ...extra,
});

describe("listIssues", () => {
  it("asks for open maintainability issues in allowed rules, over all pages", async () => {
    const first = Array.from({ length: 100 }, (_, n) => issue(n + 1));
    const { fetch: fake, seen } = fakeFetch((url) =>
      Response.json({ issues: url.searchParams.get("p") === "1" ? first : [issue(101, { line: undefined })] }),
    );
    const issues = await client(fake, { token: "t0k3n", organization: "org" }).listIssues();
    expect(issues).toHaveLength(101);
    expect(issues[0]).toEqual({ key: "K1", rule: "typescript:S1", message: "Fix it", file: "src/f1.ts", line: 1 });
    expect(issues[100]?.line).toBeNull();
    expect(Object.fromEntries(seen[0]?.url.searchParams ?? [])).toMatchObject({
      componentKeys: "org_app",
      rules: "typescript:S1",
      impactSoftwareQualities: "MAINTAINABILITY",
      issueStatuses: "OPEN,CONFIRMED",
      organization: "org",
    });
    expect(seen[0]?.url.origin).toBe("https://sonarcloud.io");
    expect(seen[0]?.headers).toEqual({ authorization: "Bearer t0k3n" });
  });

  it("sends no authorization without a token and drops unusable rows", async () => {
    const rows = [null, issue(1, { rule: "typescript:S2" }), issue(2, { component: "other:src/a.ts" }), { key: 3 }];
    const { fetch: fake, seen } = fakeFetch(() => Response.json({ issues: rows }));
    expect(await client(fake).listIssues()).toEqual([]);
    expect(seen[0]?.headers).toEqual({});
  });

  it("asks nothing when no rule is allowed", async () => {
    const { fetch: fake, seen } = fakeFetch(() => Response.json({ issues: [] }));
    expect(await client(fake, { allowedRules: [] }).listIssues()).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("throws on an HTTP error or an unexpected body", async () => {
    await expect(client(fakeFetch(() => new Response("", { status: 401 })).fetch).listIssues()).rejects.toThrow("401");
    await expect(client(fakeFetch(() => Response.json({})).fetch).listIssues()).rejects.toThrow("no issue list");
  });
});

describe("gateStatus", () => {
  const gate = (reply: () => Response) => client(fakeFetch(reply).fetch).gateStatus(12);
  const withStatus = (status: unknown) => gate(() => Response.json({ projectStatus: { status } }));

  it.each([
    ["OK", "OK"],
    ["ERROR", "ERROR"],
    ["NONE", "NONE"],
    ["WARN", "NONE"],
    ["ok", "NONE"],
    [undefined, "NONE"],
  ])("maps %s to %s", async (status, expected) => {
    expect(await withStatus(status)).toBe(expected);
  });

  it("returns NONE when the request fails", async () => {
    expect(await gate(() => new Response("", { status: 500 }))).toBe("NONE");
    expect(await gate(() => new Response("not json"))).toBe("NONE");
    expect(await gate(() => Response.json(null))).toBe("NONE");
  });

  it("asks about the pull request", async () => {
    const { fetch: fake, seen } = fakeFetch(() => Response.json({ projectStatus: { status: "OK" } }));
    await client(fake).gateStatus(12);
    expect(seen[0]?.url.searchParams.get("pullRequest")).toBe("12");
    expect(seen[0]?.url.searchParams.get("projectKey")).toBe("org_app");
  });
});
