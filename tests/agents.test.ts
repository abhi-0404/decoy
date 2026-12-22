import type { ModelProvider } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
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
