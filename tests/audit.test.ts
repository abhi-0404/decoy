import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { lineHash } from "../src/chain.js";
import { fakeNight, readLines, setUpFakeWorld } from "../src/fakes.js";
import { createLedger } from "../src/ledger.js";
import { runNight, type NightResult } from "../src/night.js";
import { verifyRun } from "../src/verify-run.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterAll } from "vitest";
import { tempDir } from "./helpers.js";
import { data, ledgerPath } from "./world.js";

const dir = mkdtempSync(join(tmpdir(), "decoy-audit-"));
let result: NightResult;
let sound: string[] = [];

beforeAll(async () => {
  await setUpFakeWorld(dir);
  result = await runNight(fakeNight(dir, () => undefined));
  sound = readLines(ledgerPath(result));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function verifying(lines: readonly string[], anchors?: string): { text: string; ok: boolean } {
  writeFileSync(ledgerPath(result), `${lines.join("\n")}\n`);
  return verifyRun(dir, result.runId, anchors);
}

const step = (name: string) => (line: string): boolean => line.includes(`"step":"${name}"`);

/** A ledger rebuilt with a consistent chain, as the owner of the machine could. */
function rechained(lines: readonly string[]): string[] {
  let prev = "0".repeat(64);
  return lines.map((line) => {
    const next = JSON.stringify({ ...(JSON.parse(line) as object), prev });
    prev = lineHash(next);
    return next;
  });
}

describe("verify", () => {
  it("accepts the finished run and prints the final head", () => {
    const { ok, text } = verifying(sound);
    expect(text).toContain("No problems found.");
    expect(text).toContain(`Ledger head: ${lineHash(sound.at(-1) as string)}`);
    expect(ok).toBe(true);
  });

  it("finds a flipped verdict", () => {
    const at = sound.findIndex(step("case.reviewed"));
    const flipped = sound.map((line, index) => (index === at ? line.replace('"approve"', '"refuse"') : line));
    expect(flipped).not.toEqual(sound);
    expect(verifying(flipped).text).toContain("the chain is broken");
  });

  it("finds a decoy's entries deleted", () => {
    const decoy = sound.find((line) => step("case.revealed")(line) && line.includes('"kind":"decoy"')) as string;
    const id = (JSON.parse(decoy) as { caseId: string }).caseId;
    expect(verifying(sound.filter((line) => !line.includes(`"caseId":"${id}"`))).ok).toBe(false);
  });

  it("finds run.stopped deleted, even with the chain rebuilt or the ledger cut there", () => {
    const without = sound.filter((line) => !step("run.stopped")(line));
    expect(verifying(without).text).toContain("the chain is broken");
    expect(verifying(rechained(without)).text).toContain("finished but has no run.stopped");
    expect(verifying(sound.slice(0, sound.findIndex(step("run.stopped")))).text).toContain("no run.stopped");
  });

  it("finds an inserted garbage line", () => {
    expect(verifying([...sound.slice(0, 3), "garbage", ...sound.slice(3)]).text).toContain("line 4: cannot be read");
  });

  it("finds missing and repeated reviews and reveals", () => {
    const reviews = sound.filter(step("case.reviewed"));
    const noReview = rechained(sound.filter((line) => line !== reviews[0] && !step("ledger.anchor")(line)));
    expect(verifying(noReview).text).toContain("committed but never reviewed");
    const noReveal = rechained(sound.filter((line) => !step("case.revealed")(line)));
    expect(verifying(noReveal).text).toContain("committed but never revealed");
    for (const name of ["case.reviewed", "case.revealed"]) {
      const twice = rechained([...sound, sound.find(step(name)) as string]);
      expect(verifying(twice).text).toContain(`more than one ${name}`);
    }
  });

  it("sends the head to the pull request, where a rebuilt chain cannot follow", () => {
    const hub = readFileSync(join(dir, "github.json"), "utf8");
    const [, entry, head] = /Ledger entry (\d+)\. Ledger head: ([0-9a-f]{64})/.exec(hub) ?? [];
    expect(lineHash(sound[Number(entry) - 1] as string)).toBe(head);
    expect(data(result, "ledger.anchor")).toEqual([expect.objectContaining({ entry: Number(entry), head })]);
    expect(verifying(sound, hub).ok).toBe(true);
    const forged = rechained(sound.filter((line) => !step("ledger.anchor")(line) && !step("run.heartbeat")(line)));
    expect(verifying(forged, hub).text).toContain("is not in this ledger");
    expect(verifying(sound, "nothing").text).toContain("holds no ledger head");
  });
});

describe("a torn last line", () => {
  it("is recorded by the program when it carries on, and only then accepted", () => {
    const root = tempDir();
    const open = () => createLedger({ root, runId: "r", secrets: [] });
    open().append("run.start", null, {});
    const { path } = open();
    writeFileSync(path, `${readFileSync(path, "utf8")}{"time":"x","st`);
    expect(verifyRun(root, "r").text).toContain("line 2: cannot be read");
    open().append("run.resumed", null, {});
    expect(open().entries().map((entry) => entry.step)).toEqual(["run.start", "ledger.repaired", "run.resumed"]);
    expect(verifyRun(root, "r").text).not.toContain("cannot be read");
    expect(verifyRun(root, "r").text).not.toContain("chain is broken");
  });
});
