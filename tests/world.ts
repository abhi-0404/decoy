import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Adapters } from "../src/env.js";
import { FAKE_ISSUE, fakeNight, readLines, setUpFakeWorld } from "../src/fakes.js";
import { isRecord, parseJson, type JsonRecord } from "../src/json.js";
import type { LedgerEntry } from "../src/ledger.js";
import type { NightOptions, NightResult } from "../src/night.js";
import type { SonarClient, SonarIssue } from "../src/sonar.js";
import { tempDir } from "./helpers.js";

export async function world(): Promise<{ dir: string; options: NightOptions }> {
  const dir = tempDir();
  await setUpFakeWorld(dir);
  return { dir, options: fakeNight(dir, () => undefined) };
}

export function withAdapters(options: NightOptions, adapters: Partial<Adapters>): NightOptions {
  return { ...options, adapters: { ...options.adapters, ...adapters } };
}

export const ledgerPath = (result: NightResult): string => join(dirname(result.reportPath), "ledger.jsonl");

export function ledgerOf(result: NightResult): LedgerEntry[] {
  return readLines(ledgerPath(result)).map((line) => parseJson(line) as LedgerEntry);
}

export function data(result: NightResult, step: string): JsonRecord[] {
  return ledgerOf(result).flatMap((entry) => (entry.step === step && isRecord(entry.data) ? [entry.data] : []));
}

export const report = (result: NightResult): string => readFileSync(result.reportPath, "utf8");

export function openSonar(keys: () => readonly string[]): SonarClient {
  const issues = (): SonarIssue[] => keys().map((key, index) => ({ ...FAKE_ISSUE, key, line: index + 1 }));
  return {
    listIssues: async () => issues(),
    analysis: async () => ({ commit: null, date: "2999-01-01T00:00:00Z" }),
    gateStatus: async () => ({ status: "OK", failedConditions: [] }),
  };
}

export function fakeClock(): Pick<NightOptions, "clock" | "sleep"> & { waits: number[] } {
  let now = Date.parse("2026-12-23T00:00:00Z");
  const waits: number[] = [];
  return {
    waits,
    clock: () => new Date(now),
    sleep: async (ms) => {
      waits.push(ms);
      now += ms;
    },
  };
}
