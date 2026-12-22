import type { ModelProvider } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { acceptableSummary, askReporter, templateSummary, type RunFacts } from "../src/agents/reporter.js";
import { askScout, codeAround, parseScoutAnswer } from "../src/agents/scout.js";

function model(content: string | null): ModelProvider {
  return {
    id: "fake",
    supports: ["text"],
    generate: async () => {
      if (content === null) throw new Error("outage");
      return { content, usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } };
    },
  };
}

const input = { rule: "typescript:S1", message: "m", file: "src/a.ts", line: 50, source: "" };
const unanswered = { decision: "fix", brief: "", answered: false };

describe("Scout", () => {
  it("shows about 40 lines around the issue", () => {
    const lines = codeAround(Array.from({ length: 100 }, (_, n) => `l${n + 1}`).join("\n"), 50).split("\n");
    expect(lines).toHaveLength(40);
    expect(lines[0]).toBe("30: l30");
    expect(codeAround("a\nb", null)).toBe("1: a\n2: b");
  });

  it("reads a valid answer", async () => {
    const reply = await askScout(input, model('{"decision":"human","brief":"Needs a\\nchoice.","risk":"High."}'));
    expect(reply).toMatchObject({ decision: "human", brief: "Needs a choice.", answered: true, inputTokens: 3 });
  });

  it.each([
    "no",
    "{}",
    '{"decision":"skip","brief":"b","risk":"r"}',
    '{"decision":"human","brief":" ","risk":"r"}',
    '{"decision":"fix","brief":"b"}',
    '{"decision":"fix","brief":"b","risk":"r"}',
  ])("treats %j as fix with no brief, unanswered", (content) => {
    expect(parseScoutAnswer(content)).toMatchObject(unanswered);
  });

  it("keeps the behavior a fix must not change", () => {
    const content = '{"decision":"fix","brief":"b","keep":"max == value\\nreturns value","risk":"r"}';
    expect(parseScoutAnswer(content)).toMatchObject({ keep: "max == value returns value", answered: true });
  });

  it("treats an outage the same way", async () => {
    expect(await askScout(input, model(null))).toMatchObject(unanswered);
  });
});

const facts: RunFacts = {
  stopReason: "queue empty",
  ready: ["Ready to merge: 2 pull requests."],
  needsYou: ["Needs you: 1 issue: K-77 (no accepted fix)."],
  reviewer: [
    "Of 3 deliberately broken fixes (decoys), the reviewer refused 3.",
    "With 95 percent confidence, it lets through at most 63.2 percent of broken fixes.",
  ],
  lock: ["The lock is closed."],
  names: ["K-77", "typescript:S3358", "src/v2/a1.ts"],
};

describe("Reporter", () => {
  it.each([
    "3 decoys were refused and two pull requests are ready.",
    "At most 63.2 percent of broken fixes get through.",
    "K-77 needs you: typescript:S3358 (S3358) in src/v2/a1.ts.",
  ])("accepts %j", (summary) => {
    expect(acceptableSummary(summary, facts)).toBe(true);
  });

  it.each([
    "",
    "4 issues were handled.",
    "The bound is 63 percent.",
    "Seven pull requests.",
    "Twenty decoys were caught.",
    "Half of them passed.",
    Array.from({ length: 121 }, () => "word").join(" "),
  ])("rejects %j", (summary) => {
    expect(acceptableSummary(summary, facts)).toBe(false);
  });

  it("keeps a good summary and falls back to the template otherwise", async () => {
    const good = await askReporter(facts, model('{"summary":"2 pull requests <b>await</b> you."}'));
    expect(good).toMatchObject({ answered: true, summary: "2 pull requests bawait/b you." });
    for (const content of ['{"summary":"9 pull requests."}', "nonsense", null]) {
      const reply = await askReporter(facts, model(content));
      expect(reply).toMatchObject({ answered: false, summary: templateSummary(facts) });
    }
    expect(templateSummary(facts)).toContain("Run stopped: queue empty. Ready to merge: 2 pull requests.");
  });
});
