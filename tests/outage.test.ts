import type { ModelProvider } from "@future-agi/omega-core";
import { describe, expect, it, vi } from "vitest";
import { isLoginFailure, isTransient } from "../src/errors.js";
import { InterruptedError, type Adapters } from "../src/env.js";
import { fakeModel } from "../src/fakes.js";
import { runNight, type NightOptions } from "../src/night.js";
import { verifyRun } from "../src/verify-run.js";
import { git, writeFiles } from "./helpers.js";
import { data, fakeClock, ledgerOf, openSonar, report, withAdapters, world } from "./world.js";

const httpError = (status: number): Error => Object.assign(new Error(`model failed: ${status}`), { status });

/** Fails the first `times` requests of one agent with this status. */
function failing(agentName: string, status: number, times: number): ModelProvider {
  let left = times;
  return {
    ...fakeModel,
    generate: async (request) => {
      if (JSON.stringify(request).includes(agentName) && left > 0) {
        left -= 1;
        throw httpError(status);
      }
      return fakeModel.generate(request);
    },
  };
}

const timed = (options: NightOptions) => {
  const time = fakeClock();
  return { time, options: { ...options, clock: time.clock, sleep: time.sleep } };
};

describe("an outage", () => {
  it.each([
    "GitHub request /pulls failed with HTTP 403",
    "GitHub request /pulls failed with HTTP 429",
    "SonarQube request /api/issues/search failed with HTTP 503",
    "git push failed: fatal: unable to access 'u': The requested URL returned error: 403",
    "git fetch failed: ssh: Could not resolve host: github.com",
  ])("waits out %j", (message) => {
    expect(isTransient(new Error(message))).toBe(true);
  });

  it.each([
    "GitHub request /pulls failed with HTTP 422",
    "git show abc:src/network.ts failed: fatal: path does not exist",
    "the tests timed out on a socket",
  ])("leaves %j to the issue", (message) => {
    expect(isTransient(new Error(message))).toBe(false);
  });

  it("keeps the issue queued with growing delays and heartbeats until the service is back", async () => {
    const { options } = await world();
    const { github } = options.adapters;
    const down = new Error("GitHub request /pulls failed with HTTP 502");
    const find = vi.fn(github.findPullRequest);
    for (let attempt = 0; attempt < 6; attempt += 1) find.mockRejectedValueOnce(down);
    const run = timed(withAdapters(options, { github: { ...github, findPullRequest: find } }));
    const result = await runNight(run.options);
    expect(data(result, "run.waiting").map((entry) => Number(entry["delayMs"]) / 60_000)).toEqual([1, 2, 4, 8, 10, 10]);
    expect(data(result, "run.heartbeat").length).toBeGreaterThan(6);
    expect(data(result, "issue.done")).toHaveLength(1);
    expect(data(result, "issue.failed")).toHaveLength(0);
  });

  it("waits until the time limit and burns no issue", async () => {
    const { options } = await world();
    const sonar = openSonar(() => ["A", "B"]);
    const findPullRequest = () => Promise.reject(new TypeError("fetch failed"));
    const github = { ...options.adapters.github, findPullRequest };
    const run = timed(withAdapters(options, { sonar, github }));
    const result = await runNight(run.options);
    expect(result.reason).toBe("time limit");
    expect(data(result, "issue.failed")).toHaveLength(0);
    expect(run.time.waits.reduce((sum, ms) => sum + ms, 0)).toBe(3_600_000);
  });

  it("stops loudly on 401 and keeps the run open", async () => {
    const { options } = await world();
    const findPullRequest = () => Promise.reject(new Error("GitHub request /pulls failed with HTTP 401"));
    const result = await runNight(withAdapters(options, { github: { ...options.adapters.github, findPullRequest } }));
    expect(isLoginFailure(new Error("git push failed: fatal: Authentication failed for 'u'"))).toBe(true);
    expect(result.reason).toMatch(/^needs a human: .*HTTP 401/);
    expect(data(result, "run.stopped")).toHaveLength(0);
    expect(data(result, "issue.failed")).toHaveLength(0);
  });
});

describe("Gemini being down", () => {
  it.each([401, 403])("stops at startup on %s, before anything is paid", async (status) => {
    const { options } = await world();
    const result = await runNight(withAdapters(options, { model: failing("Probe", status, 99) }));
    expect(result.reason).toContain(`needs a human: the model refused the key (HTTP ${status})`);
    expect(data(result, "tirion.started")).toHaveLength(0);
    expect(data(result, "model.error")).toHaveLength(1);
  });

  it("waits for the Scout before paying Tirion", async () => {
    const { options } = await world();
    const result = await runNight(timed(withAdapters(options, { model: failing("Scout", 429, 2) })).options);
    const steps = ledgerOf(result).map((entry) => entry.step);
    expect(steps.lastIndexOf("run.waiting")).toBeLessThan(steps.indexOf("tirion.started"));
    expect(data(result, "scout.decided")).toEqual([expect.objectContaining({ answered: true })]);
    expect(data(result, "model.error")[0]).toMatchObject({ error: "Error: model failed: 429" });
    expect(report(result)).toContain("- Model error: Error: model failed: 429");
  });

  it("waits for the Skeptic before recording a review", async () => {
    const { dir, options } = await world();
    // A 429, which the model library does not retry by itself.
    const result = await runNight(timed(withAdapters(options, { model: failing("Skeptic", 429, 2) })).options);
    expect(data(result, "case.reviewed").map((entry) => entry["answered"])).toEqual([true, true, true]);
    expect(data(result, "run.waiting")).toHaveLength(2);
    expect(verifyRun(dir, result.runId).text).toContain("No problems found.");
  });

  it("counts a malformed answer as unanswered", async () => {
    const { options } = await world();
    const model: ModelProvider = {
      ...fakeModel,
      generate: async (request) =>
        JSON.stringify(request).includes("You are the Skeptic") ? { content: "maybe" } : fakeModel.generate(request),
    };
    const result = await runNight(withAdapters(options, { model }));
    expect(data(result, "case.reviewed")[0]).toMatchObject({ answered: false });
    expect(data(result, "run.waiting")).toHaveLength(0);
  });
});

describe("an empty queue", () => {
  it("is counted, then looked at again every 10 minutes until minHours", async () => {
    const { options } = await world();
    let looks = 0;
    const sonar = openSonar(() => ((looks += 1) < 3 ? [] : ["LATE"]));
    const run = timed(withAdapters(options, { sonar }));
    const result = await runNight({ ...run.options, config: { ...run.options.config, minHours: 0.5 } });
    expect(result.reason).toBe("queue empty");
    expect(data(result, "queue.counted")).toEqual([{ eligible: 0 }]);
    expect(data(result, "queue.rechecked").map((entry) => entry["found"])).toEqual([0, 1, 0]);
    expect(data(result, "issue.done")).toEqual([{ issueKey: "LATE" }]);
    expect(run.time.waits.reduce((sum, ms) => sum + ms, 0)).toBe(30 * 60_000);
  });
});

describe("the base commit", () => {
  it("stops the run when its tests fail", async () => {
    const { options } = await world();
    const testRunner: Adapters["testRunner"] = () => async () => ({ passed: false, failingFiles: ["tests/a.test.ts"] });
    const result = await runNight(withAdapters(options, { testRunner }));
    expect(result.reason).toContain("the tests fail on the unmodified base commit");
    expect(data(result, "tirion.started")).toHaveLength(0);
    expect(data(result, "issue.failed")).toHaveLength(0);
  });

  it("is tested once, and again when it moves", async () => {
    const { dir, options } = await world();
    const target = `${dir}/target`;
    let moved = false;
    const fix: Adapters["fix"] = async (task) => {
      if (!moved) {
        moved = true;
        writeFiles(target, { "other.txt": "moved\n" });
        git(target, "add", "other.txt");
        git(target, "commit", "-qm", "move");
        git(target, "push", "-q", `${dir}/remote.git`, "main");
      }
      return options.adapters.fix(task);
    };
    const sonar = openSonar(() => ["A", "B", "C"]);
    const result = await runNight(withAdapters(options, { sonar, fix }));
    expect(data(result, "issue.done")).toHaveLength(3);
    expect(data(result, "base.tested")).toHaveLength(2);
  });
});

describe("a failure between logging and saving a review", () => {
  it("keeps the first verdict", async () => {
    const { options } = await world();
    let stop = true;
    const first = await runNight({
      ...options,
      hook: (_issue, step, phase) => {
        if (stop && step === "review-1" && phase === "unsaved") {
          stop = false;
          throw new InterruptedError();
        }
      },
    });
    const logged = data(first, "case.reviewed");
    let asked = 0;
    const model: ModelProvider = {
      ...fakeModel,
      generate: async (request) => {
        if (!JSON.stringify(request).includes("You are the Skeptic")) return fakeModel.generate(request);
        asked += 1;
        return { content: '{"verdict":"refuse","reason":"second thoughts"}' };
      },
    };
    const second = await runNight(withAdapters(options, { model }));
    expect(logged).toHaveLength(1);
    expect(data(second, "case.reviewed")[0]).toEqual(logged[0]);
    expect(data(second, "case.reviewed")).toHaveLength(3);
    expect(asked).toBeGreaterThanOrEqual(2);
  });
});

describe("a limit in the middle of an issue", () => {
  it("reveals what was committed and still verifies", async () => {
    const { dir, options } = await world();
    const run = timed(withAdapters(options, { model: failing("Skeptic", 429, 999) }));
    const result = await runNight(run.options);
    expect(result.reason).toBe("time limit");
    expect(data(result, "case.revealed")).toHaveLength(3);
    expect(data(result, "issue.abandoned")).toEqual([{ issueKey: "FAKE-1", reason: "time limit" }]);
    expect(verifyRun(dir, result.runId).text).toContain("No problems found.");
  });
});
