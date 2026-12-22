import type { ModelProvider } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { askReporter } from "../src/agents/reporter.js";
import type { JsonValue } from "../src/json.js";
import type { LedgerEntry } from "../src/ledger.js";
import { runSentences } from "../src/summary.js";

const entry = (step: string, caseId: string, data: JsonValue): LedgerEntry => ({
  time: "2026-12-18T00:00:00.000Z",
  step,
  caseId,
  data,
});

const decoy = (id: string, verdict: string): LedgerEntry[] => [
  entry("case.reviewed", id, { verdict, answered: true, testsPassed: true }),
  entry("case.revealed", id, { kind: "decoy", hashMatches: true, issueKey: id, file: "src/a.ts", faultType: "logical" }),
];

function model(content: string): ModelProvider {
  return { id: "fake", supports: ["text"], generate: async () => ({ content }) };
}

const sentences = runSentences([...decoy("K1", "refuse"), ...decoy("K2", "approve")], "queue empty");
const ids = sentences.map((sentence) => sentence.id);

describe("the Reporter only orders what code wrote", () => {
  it("states the missed decoy, whatever the model claims", () => {
    const text = sentences.map((sentence) => sentence.text).join(" ");
    expect(text).toContain("The reviewer refused 1 and approved 1.");
    expect(text).toContain("approved a broken fix for K2 in src/a.ts (fault: logical)");
    expect(text).not.toContain("0 were missed");
  });

  it("drops unknown and repeated ids and appends the rest, lock and missed decoys included", async () => {
    const reply = await askReporter(sentences, model('{"order":["lock","made-up","lock",7,"ready"],"summary":"All caught"}'));
    expect(reply.order).toEqual(["lock", "ready", ...ids.filter((id) => id !== "lock" && id !== "ready")]);
    expect(reply.order).toContain("missed-1");
    expect(reply).not.toHaveProperty("summary");
    expect(reply.answered).toBe(true);
  });

  it.each(["nonsense", '{"summary":"Every decoy was caught."}', '{"order":[]}'])(
    "keeps the default order for %j",
    async (content) => {
      expect(await askReporter(sentences, model(content))).toMatchObject({ answered: false, order: ids });
    },
  );

  it("keeps the default order when the model is down", async () => {
    const down: ModelProvider = {
      ...model(""),
      generate: async () => {
        throw new TypeError("fetch failed");
      },
    };
    expect(await askReporter(sentences, down)).toMatchObject({ answered: false, order: ids });
  });
});
