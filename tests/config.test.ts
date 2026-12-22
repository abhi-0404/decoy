import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, parseConfig } from "../src/config.js";
import { parseJson } from "../src/json.js";
import { tempDir, writeFiles } from "./helpers.js";

const example = parseJson(readFileSync("decoy.config.example.json", "utf8")) as Record<string, unknown>;

describe("config", () => {
  it("accepts the committed example and resolves repoDir from the config folder", () => {
    const config = parseConfig(example, "/work/decoy");
    expect(config.repoDir).toBe(resolve("/work/target-repo"));
    expect(config.limits).toEqual({ hours: 8, usd: 15 });
    expect(config.skeptic).toBeNull();
  });

  it("fills defaults and reads Skeptic prices", () => {
    const skeptic = { usdPerMillionInputTokens: 0, usdPerMillionOutputTokens: 1 };
    const tirion = { model: "m", timeoutSeconds: 1, maxModelRequests: 1 };
    const config = parseConfig({ ...example, repoDir: "/abs", gate: undefined, tirion, skeptic }, ".");
    expect(config).toMatchObject({ repoDir: "/abs", gate: { pollSeconds: 30, timeoutMinutes: 20 }, skeptic });
    expect(config.tirion.unknownRunUsd).toBe(1);
  });

  it.each<[string, unknown]>([
    ["repoDir", ""],
    ["owner", "a/b"],
    ["allowedRules", []],
    ["allowedRules", [1]],
    ["excludePaths", "src/"],
    ["excludePaths", [""]],
    ["commitAuthor", undefined],
    ["commitAuthor", { name: "A" }],
    ["commitAuthor", { name: " ", email: "a@b" }],
    ["commitAuthor", { name: "A <x>", email: "a@b" }],
    ["paceMinutes", -1],
    ["limits", { hours: 0, usd: 1 }],
    ["limits", { hours: 1 }],
    ["tirion", { model: "a b" }],
    ["tirion", null],
    ["skeptic", {}],
  ])("rejects a bad %s: %j", (name, value) => {
    expect(() => parseConfig({ ...example, [name]: value }, ".")).toThrow("config:");
  });

  it("loads the file or says it cannot", () => {
    const dir = tempDir();
    expect(() => loadConfig(dir)).toThrow("missing or not JSON");
    writeFiles(dir, { "decoy.config.json": JSON.stringify(example) });
    expect(loadConfig(dir).repoDir).toBe(join(dir, "..", "target-repo"));
  });
});
