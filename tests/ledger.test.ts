import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createLedger, secretsFromEnv } from "../src/ledger.js";
import { tempDir } from "./helpers.js";

const clock = () => new Date("2026-12-18T00:00:00.000Z");
const open = (root: string, secrets: string[] = []) => createLedger({ root, runId: "run-1", clock, secrets });

describe("ledger", () => {
  it("appends JSON lines under runs/<runId>", () => {
    const root = tempDir();
    const ledger = open(root);
    expect(ledger.entries()).toEqual([]);
    ledger.append("pick", "c1", { n: 1 });
    ledger.append("fix", "c1", [true, null]);
    expect(ledger.path).toBe(join(root, "runs", "run-1", "ledger.jsonl"));
    expect(ledger.entries()).toEqual([
      { time: "2026-12-18T00:00:00.000Z", step: "pick", caseId: "c1", data: { n: 1 }, prev: "0".repeat(64) },
      { time: "2026-12-18T00:00:00.000Z", step: "fix", caseId: "c1", data: [true, null], prev: expect.any(String) },
    ]);
  });

  it("reads the file once, and again only when something else has written to it", () => {
    const root = tempDir();
    const ledger = open(root);
    ledger.append("a", null, 1);
    const first = ledger.entries();
    ledger.append("b", null, 2);
    expect(ledger.entries()[0]).toBe(first[0]);
    open(root).append("c", null, 3);
    expect(ledger.entries().map((entry) => entry.step)).toEqual(["a", "b", "c"]);
  });

  it("rejects a runId that could leave the runs folder", () => {
    expect(() => createLedger({ root: tempDir(), runId: "../x" })).toThrow();
  });

  it("never writes keys or tokens", () => {
    const secret = "plain-secret-value-123";
    const ledger = open(tempDir(), [secret]);
    const patterned = [`sk-${"a".repeat(24)}`, `ghp_${"b".repeat(24)}`, `AIza${"c".repeat(30)}`, `squ_${"d".repeat(40)}`];
    ledger.append(`step ${secret}`, secret, {
      message: `failed with ${secret} and Bearer abcdefgh12345 ${patterned.join(" ")}`,
      sonarToken: "short",
      apiKey: "tiny",
      [secret]: "v",
      inputTokens: 12,
    });
    const text = readFileSync(ledger.path, "utf8");
    for (const leaked of [secret, "abcdefgh12345", "short", "tiny", ...patterned]) expect(text).not.toContain(leaked);
    expect(text).toContain('"inputTokens":12');
  });

  it("takes secret values from environment variables by name", () => {
    const env = { SONAR_TOKEN: "12345678abc", GEMINI_API_KEY: "key-12345678", HOME: "/home/someone", X_KEY: "1" };
    expect(secretsFromEnv(env)).toEqual(["12345678abc", "key-12345678"]);
  });

  it("skips a line cut off by a kill and keeps appending", () => {
    const ledger = open(tempDir());
    ledger.append("a", null, 1);
    appendFileSync(ledger.path, '{"time":"x","st');
    ledger.append("b", null, 2);
    expect(ledger.entries().map((entry) => entry.step)).toEqual(["a", "ledger.repaired", "b"]);
  });

  it("acts once, records intent first and replays the result", async () => {
    const root = tempDir();
    const ledger = open(root);
    const action = vi.fn(async () => {
      expect(ledger.entries().map((entry) => entry.step)).toEqual(["once.intent"]);
      return { pr: 7 };
    });
    expect(await ledger.once("open-pr:c1", async () => undefined, action)).toEqual({ pr: 7 });
    const lookup = vi.fn(async () => undefined);
    expect(await open(root).once("open-pr:c1", lookup, action)).toEqual({ pr: 7 });
    expect(action).toHaveBeenCalledTimes(1);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("does not act when the lookup finds the outside action done", async () => {
    const action = vi.fn(async () => 1);
    expect(await open(tempDir()).once("k", async () => 9, action)).toBe(9);
    expect(action).not.toHaveBeenCalled();
  });

  it("asks the lookup again after a crash between intent and result", async () => {
    const root = tempDir();
    const crash = async (): Promise<number> => {
      throw new Error("killed");
    };
    await expect(open(root).once("k", async () => undefined, crash)).rejects.toThrow("killed");
    const action = vi.fn(async () => 2);
    expect(await open(root).once("k", async () => 1, action)).toBe(1);
    expect(action).not.toHaveBeenCalled();
  });

  it("still acts once when the key holds a secret", async () => {
    const ledger = open(tempDir(), ["hidden-value-9"]);
    const action = vi.fn(async () => 1);
    await ledger.once("k:hidden-value-9", async () => undefined, action);
    await ledger.once("k:hidden-value-9", async () => undefined, action);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("refuses to hand back a once result that redaction would change", async () => {
    const ledger = open(tempDir(), ["hidden-value-9"]);
    const action = async () => ({ url: "https://x/hidden-value-9" });
    await expect(ledger.once("k", async () => undefined, action)).rejects.toThrow("redact");
    expect(ledger.entries().map((entry) => entry.step)).toEqual(["once.intent"]);
    await expect(ledger.once("k", async () => ({ url: "ghp_abcdefghijklmnopqrstuvwx" }), action)).rejects.toThrow("redact");
  });

  it("does not treat a project key as a secret", () => {
    const env = { SONAR_PROJECT_KEY: "owner_repository", PROJECT_KEY: "owner_repository", SONAR_TOKEN: "12345678abc" };
    expect(secretsFromEnv(env)).toEqual(["12345678abc"]);
  });
});
