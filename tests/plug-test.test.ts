import { describe, expect, it, vi } from "vitest";
import {
  checkKillPoint,
  formatTable,
  KILL_POINTS,
  main,
  rerunSteps,
  runChild,
  runPlugTest,
  type Launch,
} from "../src/plug-test.js";
import { STEP_NAMES } from "../src/workflow.js";

/** In this process a "kill" is only reported, so the first launch runs to the end and the second starts a new run. */
const inProcess: Launch = async (dir, killAt) => {
  let killed = false;
  await runChild(dir, killAt, () => {
    killed = true;
  });
  return killed;
};

describe("plug test", () => {
  it("cuts every step before its result is saved, and every outside action", () => {
    for (const step of STEP_NAMES) expect(KILL_POINTS).toContain(`${step}:unsaved`);
    expect(KILL_POINTS).toEqual(expect.arrayContaining(["after-push-1", "after-pr", "after-push-2", "after-comment"]));
  });

  it("counts a step that starts again after it was saved", () => {
    expect(rerunSteps(["a start", "a start", "a saved"])).toBe(0);
    expect(rerunSteps(["a start", "a saved", "a start"])).toBe(1);
  });

  it("fails a launcher that was never killed or that runs a second time", async () => {
    const outcome = await checkKillPoint("no-such-point", inProcess);
    expect(outcome).toMatchObject({ killed: false, ok: false, pulls: 1, pushes: 2, comments: 1 });
    expect(STEP_NAMES).toEqual(expect.arrayContaining(["scout", "rework", "rework-review", "gate-review"]));
    expect(formatTable([outcome])).toContain("PLUG TEST WITH FAKES");
    expect(formatTable([outcome])).toContain("FAIL");
  });

  it("collects one outcome per point, in order", async () => {
    const launch: Launch = async (dir, killAt) => {
      await runChild(dir, null, () => undefined);
      return killAt !== null;
    };
    const outcomes = await runPlugTest(["one", "two"], launch, 2);
    expect(outcomes.map((outcome) => outcome.point)).toEqual(["one", "two"]);
  });

  it("runs a child when asked to", async () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const { setUpFakeWorld } = await import("../src/fakes.js");
    const { tempDir } = await import("./helpers.js");
    const dir = tempDir();
    await setUpFakeWorld(dir);
    expect(await main(["--child", dir, "prepare:saved"])).toBe(0);
    expect(kill).toHaveBeenCalledWith(process.pid, "SIGKILL");
    kill.mockRestore();
  });
});
