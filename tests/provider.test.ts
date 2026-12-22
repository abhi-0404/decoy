import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Adapters } from "../src/env.js";
import { providerFailure } from "../src/provider-failure.js";
import { runNight, type NightOptions } from "../src/night.js";
import { runProcess, type ProcessRunner } from "../src/system.js";
import { tirionFixer } from "../src/tirion.js";
import { data, fakeClock, world } from "./world.js";

const failed = (error: string) => ({ exit_classification: "error", error });

describe("providerFailure", () => {
  it.each([
    failed("429 rate_limit_error: slow down"),
    failed("Overloaded"),
    failed("the provider did not answer"),
    failed("network error"),
    { exit_classification: "connection_lost" },
  ])("waits out %j", (report) => {
    expect(providerFailure(report, 1, "")?.kind).toBe("outage");
  });

  it.each([
    "401 authentication_error: invalid x-api-key",
    "400 invalid_request_error: Your credit balance is too low",
    "429 insufficient_quota",
  ])("asks a human about %j", (error) => {
    expect(providerFailure(failed(error), 1, "")?.kind).toBe("human");
  });

  it.each([
    { exit_classification: "incomplete", outcome: { status: "incomplete", reason: "step_limit" } },
    failed("400 invalid_request_error: prompt is too long"),
    { exit_classification: "permission_fail", error: "network access was denied" },
    { exit_classification: "error", error: { provider: "anthropic", message: "boom" } },
  ])("leaves %j to the issue", (report) => {
    expect(providerFailure(report, 1, "network")).toBeNull();
  });

  const spelled = (first: string, second: string) => ["", " ", "_", "-"].map((between) => `${first}${between}${second}`);

  it.each([
    "authentication_error",
    "permission_error",
    ...["invalid ", "invalid x-", "no ", "missing "].flatMap((start) => spelled("api", "key").map((key) => start + key)),
    "Unauthorised",
    "unauthorized",
    "HTTP 401",
    "HTTP 402",
    "HTTP 403",
    "credit balance",
    "insufficient quota",
    "insufficient_credits",
    "insufficient funds",
    "billing",
    "Payment Required",
  ])("needs a human for %j", (error) => {
    expect(providerFailure(undefined, 1, error)?.kind).toBe("human");
  });

  it.each([
    "permission_fail",
    "budget_cap",
    "structured_output_invalid",
    "invalid_request_error",
    "Prompt is too long",
    ...spelled("context", "length").slice(1),
    ...spelled("context", "window").slice(1),
    ...spelled("content", "policy"),
    ...spelled("content", "filter"),
  ])("does not wait out %j", (error) => {
    expect(providerFailure(undefined, 75, error)).toBeNull();
  });

  it.each([
    "connection_lost",
    "overloaded",
    ...spelled("rate", "limit"),
    "too many requests",
    ...spelled("service", "unavailable"),
    "temporarily unavailable",
    "internal server error",
    "Bad Gateway",
    "gateway timeout",
    "api_error",
    "provider",
    "network",
    ...["error", "lost", "refused", "reset", "closed", "timed out"].map((end) => `connection ${end}`),
    "fetch failed",
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    ...[429, 500, 502, 503, 504, 529].map((status) => `HTTP ${status}`),
  ])("takes %j for an outage", (error) => {
    expect(providerFailure(undefined, 1, error)?.kind).toBe("outage");
  });

  it("takes a status only as a whole number", () => {
    expect(providerFailure(undefined, 1, "port 4013 and 5030")).toBeNull();
  });

  it("reads standard error only without a result file", () => {
    expect(providerFailure(undefined, 1, "fetch failed")?.kind).toBe("outage");
    expect(providerFailure(undefined, 75, "")?.kind).toBe("outage");
    expect(providerFailure(undefined, 1, "timed out after 5 ms")).toBeNull();
  });
});

/** A Tirion that fails `times` times with this error, having used no token, and then works. */
function failingTirion(options: NightOptions, error: string, times: number): Adapters["fix"] {
  let left = times;
  const usage = { session: { input_tokens: 0, output_tokens: 0 } };
  const down: ProcessRunner = async (request) => {
    if (request.command === "git") return runProcess(request);
    const resultFile = request.args[request.args.indexOf("--result-file") + 1] as string;
    writeFileSync(resultFile, JSON.stringify({ exit_classification: "error", error, usage }));
    return { code: 1, stdout: "", stderr: "" };
  };
  const broken = tirionFixer(options.config.tirion, undefined, down);
  return (task) => {
    if (left === 0) return options.adapters.fix(task);
    left -= 1;
    return broken(task);
  };
}

async function night(error: string, times: number) {
  const { dir, options } = await world();
  const time = fakeClock();
  const fix = failingTirion(options, error, times);
  const adapters = { ...options.adapters, fix };
  const result = await runNight({ ...options, adapters, clock: time.clock, sleep: time.sleep });
  return { dir, result };
}

describe("an outage of Tirion's provider", () => {
  it("is waited out, without spending an attempt, a guessed cost or the issue", async () => {
    const { result } = await night("529 overloaded_error", 4);
    expect(data(result, "run.waiting")).toHaveLength(4);
    expect(data(result, "tirion.run").slice(0, 4).map((run) => run["costUsd"])).toEqual([0, 0, 0, 0]);
    expect(data(result, "case.fixed")[0]).toMatchObject({ accepted: true, attempts: 1 });
    expect(data(result, "issue.parked")).toHaveLength(0);
    expect(data(result, "issue.done")).toHaveLength(1);
  });

  it("stops for a human on a refused key", async () => {
    const { dir, result } = await night("401 authentication_error", 1);
    expect(result.reason).toContain("needs a human");
    expect(data(result, "issue.failed")).toHaveLength(0);
    expect(readFileSync(join(dir, "runs", "active-night.json"), "utf8")).toContain(result.runId);
  });
});
