import { describe, expect, it } from "vitest";
import type { Environment } from "../src/env.js";
import { waitForGate } from "../src/gate.js";
import type { Analysis, GateResult } from "../src/sonar.js";

const pushed = { head: "new", pushedAt: "2026-12-23T00:00:00Z" };

async function wait(analyses: Analysis[], status: GateResult["status"] = "OK", limit: string | null = null) {
  let now = 0;
  let polls = 0;
  const env = {
    config: { gate: { pollSeconds: 60, timeoutMinutes: 3 } },
    clock: () => new Date(now),
    sleep: async (ms: number) => {
      now += ms;
    },
    limitReached: () => limit,
    adapters: {
      sonar: {
        analysis: async () => analyses[Math.min(polls++, analyses.length - 1)] as Analysis,
        gateStatus: async () => ({ status, failedConditions: [] }),
      },
    },
  } as unknown as Environment;
  const result = await waitForGate(env, 1, pushed);
  return { status: result.status, polls };
}

describe("waitForGate", () => {
  it("ignores the result of an older commit", async () => {
    const analyses = [{ commit: "old", date: null }, { commit: "new", date: null }];
    expect(await wait(analyses)).toEqual({ status: "OK", polls: 2 });
  });

  it("falls back to the analysis date when there is no commit", async () => {
    const analyses = [
      { commit: null, date: "2026-12-22T00:00:00Z" },
      { commit: null, date: "2026-12-23T00:00:01Z" },
    ];
    expect(await wait(analyses, "ERROR")).toEqual({ status: "ERROR", polls: 2 });
  });

  it("gives NONE at the timeout or a limit", async () => {
    expect(await wait([{ commit: null, date: null }])).toEqual({ status: "NONE", polls: 4 });
    expect(await wait([{ commit: "new", date: null }], "NONE", "time limit")).toEqual({ status: "NONE", polls: 1 });
  });
});
