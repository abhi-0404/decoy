/** Something only a person can put right. The run stays open and the supervisor does not restart it. */
export class NeedsHumanError extends Error {
  override readonly name = "NeedsHumanError";
}

/** Tirion's own provider is down. It is waited out like any outage. */
export class ProviderOutageError extends Error {
  override readonly name = "ProviderOutageError";
}

/** The exit code that tells scripts/night.sh to stop. */
export const NEEDS_HUMAN_EXIT = 78;

/** The HTTP status a model provider puts on its errors. */
export function statusOf(error: unknown): number | undefined {
  if (!(error instanceof Error) || !("status" in error)) return undefined;
  return typeof error.status === "number" ? error.status : undefined;
}

const SERVICE_REQUEST = /^(GitHub|SonarQube) request /;
const REMOTE_GIT = /^git (ls-remote|fetch|push) failed:/;
const HTTP_CODE = /HTTP (\d{3})$|returned error: (\d{3})/;
const GIT_NETWORK = /Could not resolve host|unable to access|timed out|Connection (reset|refused)|early EOF|hung up/;
const GIT_LOGIN = /Authentication failed|could not read Username/;
const NETWORK = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up/;

function isRemote(message: string): boolean {
  return SERVICE_REQUEST.test(message) || REMOTE_GIT.test(message);
}

function httpCode(message: string): number | undefined {
  const found = HTTP_CODE.exec(message);
  const code = found?.[1] ?? found?.[2];
  return code === undefined ? undefined : Number(code);
}

function isBusy(code: number): boolean {
  return code === 429 || code >= 500;
}

/** GitHub answers 403 when it limits the rate, so only its 403 is worth another try. */
function transientRemote(message: string): boolean {
  const code = httpCode(message);
  if (code !== undefined) return isBusy(code) || (code === 403 && !message.startsWith("SonarQube"));
  return REMOTE_GIT.test(message) && GIT_NETWORK.test(message);
}

/** A failure of the network or a service, which passes. A failure of the issue itself is not one. */
export function isTransient(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof ProviderOutageError) return true;
  const status = statusOf(error);
  if (status !== undefined) return isBusy(status);
  if (error.name === "TimeoutError") return true;
  return isRemote(error.message) ? transientRemote(error.message) : NETWORK.test(error.message);
}

/** GitHub or SonarQube refused the login. */
export function isLoginFailure(error: unknown): boolean {
  if (!(error instanceof Error) || !isRemote(error.message)) return false;
  return httpCode(error.message) === 401 || GIT_LOGIN.test(error.message);
}
