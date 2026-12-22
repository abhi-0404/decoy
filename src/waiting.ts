import { InterruptedError, LimitError, throwIfStopping, type Environment } from "./env.js";
import { isLoginFailure, isTransient, NeedsHumanError } from "./errors.js";

export const HEARTBEAT_MS = 5 * 60_000;
const FIRST_DELAY_MS = 60_000;
const LONGEST_DELAY_MS = 10 * 60_000;

/** Sleeps, with a heartbeat at least every five minutes. */
export async function pause(env: Environment, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= HEARTBEAT_MS) {
    await env.sleep(Math.min(left, HEARTBEAT_MS));
    env.ledger.append("run.heartbeat", null, {});
  }
}

function stopAtLimit(env: Environment): void {
  const limit = env.limitReached();
  if (limit !== null) throw new LimitError(limit);
}

function requireWorthWaiting(env: Environment, error: unknown): void {
  if (error instanceof InterruptedError || env.signal?.aborted === true) throw error;
  if (isLoginFailure(error)) throw new NeedsHumanError(String(error));
  if (!isTransient(error)) throw error;
}

/** Repeats `work` through an outage, waiting 1 to 10 minutes between tries, until the time limit. */
export async function patiently<T>(env: Environment, work: () => Promise<T>): Promise<T> {
  for (let delay = FIRST_DELAY_MS; ; delay = Math.min(delay * 2, LONGEST_DELAY_MS)) {
    try {
      return await work();
    } catch (error) {
      requireWorthWaiting(env, error);
      stopAtLimit(env);
      const wait = Math.min(delay, env.timeLeftMs?.() ?? delay);
      env.ledger.append("run.waiting", null, { reason: String(error), delayMs: wait });
      await pause(env, wait);
      stopAtLimit(env);
      throwIfStopping(env);
    }
  }
}
