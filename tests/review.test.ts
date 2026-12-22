import type { ModelProvider } from "@future-agi/omega-core";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { createGeminiModel } from "../src/agents/model.js";
import { parseAnswer } from "../src/agents/skeptic.js";
import { buildReviewInput, reviewCase, type ReviewInput } from "../src/review.js";

type Request = Parameters<ModelProvider["generate"]>[0];

function fakeModel(content: string, seen: Request[] = []): ModelProvider {
  return {
    id: "fake",
    supports: ["text"],
    async generate(request) {
      seen.push(request);
      return { content, usage: { inputTokens: 11, outputTokens: 4, totalTokens: 15 } };
    },
  };
}

const issue = { rule: "typescript:S1", message: "Simplify", file: "src/secret-path.ts", key: "K" };
const change = { before: "a", after: "b", kind: "decoy", branch: "decoy/1", hiddenTests: ["tests/x.test.ts"] };
const input = buildReviewInput(issue, change);
const approve = '{"verdict":"approve","reason":"fine"}';

describe("review input", () => {
  it("has no kind, branch, path or hidden-test field", () => {
    expect(Object.keys(input).sort()).toEqual(["diff", "message", "rule"]);
    expectTypeOf<keyof ReviewInput>().toEqualTypeOf<"rule" | "message" | "diff">();
  });

  it("sends the model only the listed fields, in one shape for every kind", async () => {
    const seen: Request[] = [];
    const smuggled = { ...input, kind: "decoy", branch: "decoy/1", path: "src/secret-path.ts", hiddenTests: ["h"] };
    await reviewCase(smuggled, { runVisibleTests: async () => true, model: fakeModel(approve, seen) });
    await reviewCase(input, { runVisibleTests: async () => true, model: fakeModel(approve, seen) });
    expect(seen[0]?.messages).toEqual(seen[1]?.messages);
    const sent = JSON.stringify(seen[0]?.messages);
    for (const leaked of ["decoy/1", "secret-path", "hiddenTests", "x.test"]) expect(sent).not.toContain(leaked);
    expect(sent).toContain("+b");
  });
});

describe("reviewCase", () => {
  it("returns the Skeptic verdict and token use", async () => {
    const result = await reviewCase(input, { runVisibleTests: async () => true, model: fakeModel(approve) });
    expect(result).toEqual({
      verdict: "approve",
      reason: "fine",
      answered: true,
      testsPassed: true,
      inputTokens: 11,
      outputTokens: 4,
    });
  });

  it("is told nothing about decoys, tests of reviewers or trust", async () => {
    const seen: Request[] = [];
    await reviewCase(input, { runVisibleTests: async () => true, model: fakeModel(approve, seen) });
    expect(JSON.stringify(seen[0]?.messages)).not.toMatch(/decoy|trust|test/i);
  });

  it.each([
    ["fail", async () => false],
    [
      "cannot run",
      async (): Promise<boolean> => {
        throw new Error("boom");
      },
    ],
  ])("does not judge the case or ask the model when tests %s", async (_name, runVisibleTests) => {
    const model = fakeModel(approve);
    const generate = vi.spyOn(model, "generate");
    const result = await reviewCase(input, { runVisibleTests, model });
    expect(result).toMatchObject({ verdict: "refuse", testsPassed: false, answered: false });
    expect(generate).not.toHaveBeenCalled();
  });

  it("refuses when the model call fails", async () => {
    const model: ModelProvider = {
      id: "broken",
      supports: ["text"],
      generate: async () => {
        throw new Error("no network");
      },
    };
    const result = await reviewCase(input, { runVisibleTests: async () => true, model });
    expect(result).toMatchObject({ verdict: "refuse", answered: false });
  });
});

describe("parseAnswer", () => {
  it.each([
    "",
    "approve",
    "[1]",
    "null",
    "{}",
    '{"verdict":"APPROVE","reason":"x"}',
    '{"verdict":"maybe","reason":"x"}',
    '{"verdict":"approve"}',
    '{"verdict":"approve","reason":" "}',
    '{"verdict":"approve","reason":5}',
    `Sure! ${approve}`,
    `${approve}${approve}`,
  ])("refuses the invalid answer %j", (content) => {
    expect(parseAnswer(content)).toMatchObject({ verdict: "refuse", answered: false });
  });

  it("reads a fenced answer", () => {
    expect(parseAnswer(`\`\`\`json\n${approve}\n\`\`\``)).toMatchObject({ verdict: "approve", answered: true });
  });
});

describe("createGeminiModel", () => {
  it("calls Gemini with the default model and the given key, through the injected fetch", async () => {
    const chunk = { id: "1", choices: [{ index: 0, delta: { content: approve }, finish_reason: "stop" }] };
    const calls: { url: string; body: string; auth: string | null }[] = [];
    const fake: typeof fetch = async (url, init) => {
      const auth = new Headers(init?.headers).get("authorization");
      calls.push({ url: String(url), body: String(init?.body), auth });
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    };
    const model = createGeminiModel({ apiKey: "test-key", fetch: fake });
    const result = await reviewCase(input, { runVisibleTests: async () => true, model });
    expect(result.verdict).toBe("approve");
    expect(calls[0]?.url).toContain("generativelanguage.googleapis.com");
    expect(calls[0]?.body).toContain("gemini-3.5-flash-lite");
    expect(calls[0]?.auth).toBe("Bearer test-key");
  });

  it("gives every request a time limit", async () => {
    const signals: unknown[] = [];
    const fake: typeof fetch = async (_url, init) => {
      signals.push(init?.signal);
      throw new Error("down");
    };
    const model = createGeminiModel({ apiKey: "test-key", fetch: fake });
    await reviewCase(input, { runVisibleTests: async () => true, model });
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it("needs a key", () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    expect(() => createGeminiModel()).toThrow("GEMINI_API_KEY");
    vi.unstubAllEnvs();
  });
});
