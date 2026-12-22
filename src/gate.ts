import type { Environment } from "./env.js";
import type { Analysis, GateResult } from "./sonar.js";
import type { Pushed } from "./state.js";

/** An older commit's result must not be read as this one's. */
function isFresh(analysis: Analysis, pushed: Pushed): boolean {
  if (analysis.commit !== null) return analysis.commit === pushed.head;
  return analysis.date !== null && Date.parse(analysis.date) > Date.parse(pushed.pushedAt);
}

/** NONE after the timeout or a limit. Only OK ever passes. */
export async function waitForGate(env: Environment, pr: number, pushed: Pushed): Promise<GateResult> {
  const { sonar } = env.adapters;
  const { pollSeconds, timeoutMinutes } = env.config.gate;
  const deadline = env.clock().getTime() + timeoutMinutes * 60_000;
  for (;;) {
    if (isFresh(await sonar.analysis(pr), pushed)) {
      const result = await sonar.gateStatus(pr);
      if (result.status !== "NONE") return result;
    }
    if (env.clock().getTime() >= deadline || env.limitReached() !== null) return { status: "NONE", failedConditions: [] };
    await env.sleep(pollSeconds * 1000);
  }
}
