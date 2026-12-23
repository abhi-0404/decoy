import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakeNight, setUpFakeWorld } from "../src/fakes.js";
import { chooseCases } from "../src/html/choose.js";
import { headlineText } from "../src/html/headline.js";
import { escapeHtml } from "../src/html/markup.js";
import { renderHtml, writeHtmlReport } from "../src/html/page.js";
import { SCRIPT } from "../src/html/script.js";
import { flags } from "../src/html/timeline.js";
import { marks } from "../src/html/trust.js";
import type { JsonValue } from "../src/json.js";
import { createLedger, type LedgerEntry } from "../src/ledger.js";
import { runNight } from "../src/night.js";
import { collectCases } from "../src/report-cases.js";
import { renderStats } from "../src/stats.js";
import { tempDir } from "./helpers.js";

const entry = (step: string, caseId: string | null, data: JsonValue, time = "2026-12-22T23:10:00.000Z"): LedgerEntry => ({
  time,
  step,
  caseId,
  data,
});

const PROOF = { runId: "night-1", head: "a".repeat(64) };
const render = (entries: readonly LedgerEntry[]): string => renderHtml(entries, PROOF);

/** One judged case: its review and its reveal. */
function judgedCase(id: string, kind: string, verdict: string, lines = 1, faultType: string | null = null): LedgerEntry[] {
  const diff = ["@@ -1,1 +1," + lines + " @@", "-old", ...Array.from({ length: lines }, () => "+new")].join("\n");
  return [
    entry("case.reviewed", id, { verdict, reason: "because", answered: true, testsPassed: true }),
    entry("case.revealed", id, { kind, faultType, hashMatches: true, issueKey: "K-" + id, file: "src/a.ts", diff }),
  ];
}

const HOSTILE = `"'></script><script>alert(1)</script><img src=x onerror=alert(2)><!-- &`;

/** Every text field the report reads, filled with markup. */
function hostileLedger(): LedgerEntry[] {
  const text = HOSTILE;
  const base = {
    issueKey: text,
    rule: text,
    message: text,
    file: text,
    diff: "@@ -1,1 +1,1 @@\n-" + text + "\n+" + text + "2",
    hiddenTests: [text],
    hashMatches: true,
  };
  const review = (id: string, verdict: string) =>
    entry("case.reviewed", id, { verdict, reason: text, answered: true, testsPassed: true });
  const revealed = (id: string, kind: string, extra: Record<string, JsonValue> = {}) =>
    entry("case.revealed", id, { ...base, kind, faultType: text, ...extra });
  const fixed = (id: string) =>
    entry("case.fixed", id, { issueKey: text + id, rule: text, accepted: true, costUsd: text, durationMs: 1 });
  return [
    entry("run.start", null, { unknownRunUsd: text, seedSha256: text }, text),
    entry("run.start", null, {}),
    fixed("r1"),
    review("r1", "refuse"),
    entry("case.reworkReviewed", "r1", { verdict: "approve", reason: text }),
    revealed("r1", "real"),
    entry("case.pr", "r1", { url: text, number: text, added: text, removed: text, warning: text }),
    entry("case.gate", "r1", { status: "OK", failedConditions: [] }),
    fixed("r2"),
    revealed("r2", "real"),
    entry("case.pr", "r2", { url: "javascript:alert(1)", number: 2 }),
    entry("case.gate", "r2", { status: text, failedConditions: [{ metric: text, actual: text, comparator: text, threshold: text }] }),
    review("d1", "approve"),
    revealed("d1", "decoy"),
    review("c1", "refuse"),
    revealed("c1", "control"),
    entry("issue.parked", null, { issueKey: text, rule: text, file: text, reason: text }),
    entry("issue.failed", null, { issueKey: text, error: text }),
    entry("run.waiting", null, { reason: text }),
    entry("run.needs_human", null, { error: text }),
    entry("run.note", null, { note: text }),
    entry("handoff", null, { from: text, to: text, summary: text }),
    entry(text, text, { reason: text }, text),
    entry("run.stopped", null, { reason: text, seed: text }),
  ];
}

const count = (page: string, part: string): number => page.split(part).length - 1;
const between = (page: string, from: string, to: string): string => page.split(from)[1]?.split(to)[0] ?? "";

describe("renderHtml", () => {
  it("escapes every value from the ledger", () => {
    const page = renderHtml(hostileLedger(), { runId: "night-1", head: HOSTILE });
    expect(page).not.toContain(HOSTILE);
    expect(page).not.toContain("<img");
    expect(page).not.toContain("<!--");
    expect(page).not.toContain("javascript:alert(1)\"");
    expect(count(page, "<script")).toBe(1);
    expect(count(page, "</script>")).toBe(1);
    expect(page).toContain(escapeHtml("</script><script>alert(1)</script>"));
    // No tag gained an event handler or a style from the ledger.
    const bare = page.replace(/"[^"<>]*"/g, '""');
    expect(bare.match(/<[a-z][^<>]*\s(on[a-z]+|style|src)=/g)).toBeNull();
  });

  it("shows characters that would disguise a diff", () => {
    expect(escapeHtml("a\u202Eb\u0000")).toBe("a[U+202E]b[U+0000]");
  });

  it("allows only its own style and script, and loads nothing", () => {
    const page = render([]);
    const policy = between(page, 'http-equiv="Content-Security-Policy" content="', '"');
    const hash = (content: string) => "'sha256-" + createHash("sha256").update(content).digest("base64") + "'";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("style-src " + hash(between(page, "<style>", "</style>")));
    expect(policy).toContain("script-src " + hash(between(page, "<script>", "</script>")));
    expect(page).not.toMatch(/<link|<iframe|<img|url\(|@import|https?:\/\/| style=/);
    expect(page).not.toMatch(/[\u2013\u2014]/);
  });

  it("has the sections in reading order", () => {
    const page = render(hostileLedger());
    const headings = [...page.matchAll(/<h2 id="[a-z]+">([^<]*)<\/h2>/g)].map((match) => match[1]);
    expect(headings).toEqual([
      "Can you spot the decoy?",
      "How far to trust the reviewer",
      "The night",
      "Ready for you",
      "Needs a human",
      "Fooled us",
      "Wrongly refused",
      "What went wrong",
      "Check it yourself",
    ]);
    expect(page).toContain("pnpm verify --run night-1");
    expect(page).toContain('href="ledger.jsonl"');
    expect(page).toContain(PROOF.head);
  });

  it("says nobody touched it only when the run stopped and no person had to act", () => {
    const start = entry("run.start", null, {});
    const stop = entry("run.stopped", null, { reason: "done" });
    expect(render([start])).not.toContain("Nobody touched it");
    expect(render([start, stop])).toContain("Nobody touched it");
    const waited = render([start, entry("run.needs_human", null, { error: "key" }), stop]);
    expect(waited).not.toContain("Nobody touched it");
    expect(render([start, entry("run.resumed", null, {})])).toContain("<dt>Restarts</dt><dd>1</dd>");
  });

  it("shows the same numbers and times as stats, written for a reader", () => {
    const entries = [
      entry("run.start", null, {}),
      entry("tirion.started", null, {}),
      entry("tirion.run", null, { costUsd: 0.5 }, "2026-12-22T23:15:00.000Z"),
      ...judgedCase("d1", "decoy", "refuse"),
    ];
    const stats = renderStats(entries);
    const page = render(entries);
    const value = (measure: string): string => between(stats, `| ${measure} | `, " |");
    expect(value("Start")).toBe("2026-12-23 04:40 IST");
    expect(value("End")).toBe("2026-12-23 04:45 IST");
    expect(page).toContain("23 Dec 2026, 04:40 to 04:45 IST");
    expect(value("Total cost")).toBe("$0.5000");
    expect(page).toContain("<dd>$0.50</dd>");
    expect(page).toContain(value("Miss rate upper bound (95%, one-sided)"));
  });

  it("works for an empty ledger", () => {
    const page = render([]);
    expect(page).toContain("No pull request is ready. The reviewer is not trusted yet.");
    expect(page).toContain("No judged case to show.");
    expect(page).toContain("The ledger has no times.");
    expect(page).not.toContain("Nobody touched it");
  });

  it("shows the lock as open once enough was judged", () => {
    const entries = [
      ...Array.from({ length: 29 }, (_, index) => judgedCase("d" + index, "decoy", "refuse")).flat(),
      ...Array.from({ length: 10 }, (_, index) => judgedCase("c" + index, "control", "approve")).flat(),
    ];
    expect(render(entries)).toContain("Unlocked. The reviewer has passed its test on this run.");
    expect(headlineText(entries)).toContain("The reviewer has passed its test.");
  });
});

describe("headlineText", () => {
  const ready = (id: string) => [
    entry("case.fixed", id, { issueKey: id, accepted: true }),
    entry("case.pr", id, { url: "https://example.invalid/pull/1", number: 1 }),
    entry("case.gate", id, { status: "OK" }),
  ];

  it("counts what is ready and says to read it while locked", () => {
    expect(headlineText(ready("a"))).toBe("1 pull request is ready. Read it yourself: the reviewer is not trusted yet.");
    expect(headlineText([...ready("a"), ...ready("b")])).toBe(
      "2 pull requests are ready. Read them yourself: the reviewer is not trusted yet.",
    );
  });
});

describe("chooseCases", () => {
  const chosen = (entries: LedgerEntry[]): string[] => chooseCases(collectCases(entries)).map((record) => record.id);

  it("takes missed decoys, wrongly refused changes, then the smallest diffs, listed by id", () => {
    const entries = [
      ...judgedCase("missed", "decoy", "approve", 9, "a"),
      ...judgedCase("caught", "decoy", "refuse", 1, "a"),
      ...judgedCase("other", "decoy", "refuse", 8, "b"),
      ...judgedCase("refused", "control", "refuse", 9),
      ...judgedCase("small", "real", "approve", 2),
      ...judgedCase("large", "real", "approve", 20),
      ...judgedCase("tiny", "control", "approve", 1),
    ];
    // "other" comes before the smaller "caught" because its fault type is not shown yet.
    expect(chosen(entries)).toEqual(["missed", "other", "refused", "small", "tiny"]);
  });

  it("keeps room for cases that are not decoys, and shows a decoy when none was missed", () => {
    const decoys = ["d1", "d2", "d3", "d4", "d5"].flatMap((id) => judgedCase(id, "decoy", "approve"));
    const reals = ["r1", "r2"].flatMap((id) => judgedCase(id, "real", "approve", 5));
    expect(chosen([...decoys, ...reals])).toEqual(["d1", "d2", "d3", "r1", "r2"]);
    expect(chosen(decoys)).toEqual(["d1", "d2", "d3"]);
    const controls = ["c1", "c2", "c3", "c4", "c5"].flatMap((id) => judgedCase(id, "control", "refuse"));
    expect(chosen([...controls, ...judgedCase("z", "decoy", "refuse", 30)])).toContain("z");
  });

  it("shows two fault types even when more decoys of one type were missed", () => {
    const missed = ["d1", "d2", "d3"].flatMap((id) => judgedCase(id, "decoy", "approve", 1, "a"));
    const other = judgedCase("e", "decoy", "refuse", 9, "b");
    expect(chosen([...missed, ...other])).toEqual(["d1", "d2", "e"]);
  });

  it("never shows two cases of one issue", () => {
    const sameIssue = [...judgedCase("a", "decoy", "refuse"), ...judgedCase("b", "real", "approve")].map((item) =>
      item.step === "case.revealed" ? { ...item, data: { ...(item.data as object), issueKey: "K" } } : item,
    );
    expect(chosen(sameIssue)).toEqual(["a"]);
  });

  it("leaves a change that only deletes until nothing else is left", () => {
    const deletions = ["a", "b", "c", "d", "e"].flatMap((id) => judgedCase(id, "real", "approve", 0));
    const others = ["v", "w", "x", "y", "z"].flatMap((id) => judgedCase(id, "real", "approve", 9));
    expect(chosen([...deletions, ...others])).toEqual(["v", "w", "x", "y", "z"]);
    expect(chosen(deletions)).toHaveLength(5);
  });

  it("leaves out cases the reviewer did not judge", () => {
    const unanswered = entry("case.reviewed", "u", { verdict: "refuse", answered: false });
    expect(chosen([unanswered, ...judgedCase("u", "decoy", "refuse").slice(1)])).toEqual([]);
  });

  it("gives every card the same shape before its answer", () => {
    const entries = [...judgedCase("a", "decoy", "refuse"), ...judgedCase("b", "real", "approve")];
    const page = render(entries);
    const shapes = [...page.matchAll(/<article class="case"[\s\S]*?<div class="answer">/g)].map(([card]) =>
      card.replace(/data-truth="\w+" data-skeptic="\w+"/, "").replace(/[Cc]ase \d/g, "case"),
    );
    expect(shapes).toHaveLength(2);
    expect(shapes[0]).toBe(shapes[1]);
    // Answers are in the page as it is, so that they can be read without JavaScript.
    expect(page).not.toContain('class="answer" hidden');
  });
});

describe("marks and flags", () => {
  it("marks each counted decoy and control in the order of review", () => {
    const entries = [
      ...judgedCase("c", "control", "refuse"),
      ...judgedCase("d", "decoy", "refuse"),
      ...judgedCase("r", "real", "approve"),
      ...judgedCase("m", "decoy", "approve"),
    ];
    expect(marks(entries, collectCases(entries))).toEqual([
      { kind: "control", right: false },
      { kind: "decoy", right: true },
      { kind: "decoy", right: false },
    ]);
  });

  it("labels waits, restarts and gate failures", () => {
    const entries = [
      entry("run.waiting", null, { reason: "fetch failed" }),
      entry("run.resumed", null, {}),
      entry("case.gate", "r", { status: "ERROR" }),
      entry("case.regate", "r", { status: "OK" }),
      entry("run.waiting", null, { reason: "again" }),
    ];
    expect(flags(entries).map((flag) => flag.label)).toEqual(["wait 1", "restart 1", "gate failed 1", "wait 2"]);
    expect(render(entries)).toContain("gate failed 1");
  });
});

describe("the score line", () => {
  const play = (skeptics: readonly string[], answered: number): Stub => {
    const cards = skeptics.map((skeptic) => {
      const button = stub();
      button.value = "approve";
      const parts = { ".answer": stub(), ".choices": stub(), ".result": stub(), ".was": stub() };
      return { card: stub({ truth: "approve", skeptic }, parts, [button]), button };
    });
    const score = stub();
    score.hidden = true;
    const document = { getElementById: () => score, querySelectorAll: () => cards.map(({ card }) => card) };
    new Function("document", SCRIPT)(document);
    expect(score.hidden).toBe(true);
    cards.slice(0, answered).forEach(({ button }) => button.click());
    return score;
  };

  it("counts what is left, then closes with one sentence", () => {
    expect(play(["approve", "approve", "approve", "approve", "approve"], 1).textContent).toContain("4 left.");
    expect(play(["refuse", "approve"], 2).textContent).toContain("You beat the Skeptic.");
    expect(play(["approve", "approve"], 2).textContent).toContain("A tie.");
  });
});

interface Stub {
  hidden: boolean;
  textContent: string;
  value: string;
  readonly dataset: Record<string, string>;
  readonly attributes: Map<string, string>;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  querySelector(selector: string): Stub | undefined;
  querySelectorAll(selector: string): Stub[];
  click(): void;
}

/** Just enough of an element for the page's script. */
function stub(dataset: Record<string, string> = {}, parts: Record<string, Stub> = {}, buttons: Stub[] = []): Stub {
  const listeners: (() => void)[] = [];
  const attributes = new Map<string, string>();
  return {
    hidden: false,
    textContent: "",
    value: "",
    dataset,
    attributes,
    setAttribute: (name, value) => void attributes.set(name, value),
    addEventListener: (_type, listener) => void listeners.push(listener),
    querySelector: (selector) => parts[selector],
    querySelectorAll: () => buttons,
    click: () => listeners.forEach((listener) => listener()),
  };
}

describe("the page script", () => {
  it("hides the answers, then scores each first verdict and announces it", () => {
    const buttons = [stub(), stub()] as const;
    buttons[0].value = "approve";
    buttons[1].value = "refuse";
    const parts = { ".answer": stub(), ".choices": stub(), ".result": stub(), ".was": stub() };
    parts[".was"].textContent = "It was a planted bug.";
    const card = stub({ truth: "refuse", skeptic: "approve", name: "Case 1" }, parts, [...buttons]);
    const score = stub();
    const announce = stub();
    const document = {
      getElementById: (id: string) => (id === "score" ? score : announce),
      querySelectorAll: () => [card],
    };
    new Function("document", SCRIPT)(document);
    expect(parts[".answer"].hidden).toBe(true);
    expect(parts[".choices"].hidden).toBe(false);
    buttons[1].click();
    buttons[0].click();
    expect(parts[".answer"].hidden).toBe(false);
    expect(score.textContent).toBe("You 1 of 1, the Skeptic 0 of 1. You beat the Skeptic.");
    expect(announce.textContent).toBe(
      "Case 1: You were right. It was a planted bug. You 1 of 1, the Skeptic 0 of 1. You beat the Skeptic.",
    );
    expect(buttons[1].attributes.get("aria-pressed")).toBe("true");
    expect(buttons[0].attributes.get("aria-disabled")).toBe("true");
  });
});

describe("writeHtmlReport", () => {
  it("writes the page of a whole night, with the ledger head and the SonarQube message", async () => {
    const dir = tempDir();
    await setUpFakeWorld(dir);
    const { runId } = await runNight(fakeNight(dir, () => {}, { refuseFirstFix: true }));
    const ledger = createLedger({ root: dir, runId });
    const page = readFileSync(await writeHtmlReport(ledger, runId, join(dir, "runs", runId)), "utf8");
    expect(page).toContain(ledger.head().head);
    expect(page).toContain("SonarQube said: Replace this ternary with an if statement");
    expect(page).toContain("refused once, approved after a rework");
    expect(page).toContain("1 pull request is ready.");
    expect(page).toContain("<td>failed, then passed</td>");
    expect(page).not.toContain("context added");
  });

  it("shows context from the repository, and takes a missing message from queue.json", async () => {
    const dir = tempDir();
    await setUpFakeWorld(dir);
    const { runId } = await runNight(fakeNight(dir, () => {}));
    const runDir = join(dir, "runs", runId);
    const logged = createLedger({ root: dir, runId }).entries();
    const older = createLedger({ root: dir, runId: "older" });
    for (const { step, caseId, data } of logged) {
      const kept = Object.entries(data as Record<string, JsonValue>).filter(([name]) => name !== "message");
      older.append(step, caseId, step === "case.revealed" ? Object.fromEntries(kept) : data);
    }
    const path = await writeHtmlReport(older, "older", runDir, join(dir, "target"));
    const page = readFileSync(path, "utf8");
    expect(page).toContain("SonarQube said: Replace this ternary with an if statement");
    expect(page).toContain("come from queue.json in the run folder");
    expect(page).toContain("context added from commit <code>");
    expect(page).toContain('<span class="same"> export function limit');
  });
});

describe("the longer sections", () => {
  const ready = (id: string) => [
    entry("case.fixed", id, { issueKey: id, accepted: true, costUsd: 0.004, durationMs: 1 }),
    entry("case.pr", id, { url: "https://example.invalid/pull/1", number: 1, added: 1, removed: 2 }),
    entry("case.gate", id, { status: "OK" }),
  ];

  it("folds the rows after twelve, and keeps small costs readable", () => {
    const page = render(Array.from({ length: 14 }, (_, index) => ready("r" + index)).flat());
    expect(page).toContain("<summary>2 more</summary>");
    expect(page).toContain('<td class="nowrap">+1 -2</td>');
    expect(page).toContain("<td>$0.0040</td>");
  });

  it("states the two counts large and keeps notes apart from problems", () => {
    const page = render([
      ...judgedCase("d", "decoy", "refuse"),
      ...judgedCase("c", "control", "refuse"),
      entry("issue.note", null, { issueKey: "K-c", note: "no decoy: no fault on a changed line was caught by a test" }),
    ]);
    expect(page).toContain("1 of 1 decoys caught");
    expect(page).toContain("0 of 1 harmless edits approved");
    expect(page).toContain("<strong>src/a.ts</strong> <small>K-c</small>");
    expect(page).toContain("<h3>Notes</h3>");
    expect(page).toContain("No bug could be planted in 1 fix, because no test would have caught it.");
  });
});
