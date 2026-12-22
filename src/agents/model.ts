import { createProviderFromModel, type ModelProvider } from "@future-agi/omega-core";

export interface GeminiOptions {
  readonly apiKey?: string;
  readonly model?: string;
  readonly fetch?: typeof fetch;
}

export const DEFAULT_SKEPTIC_MODEL = "gemini-3.5-flash-lite";

const REQUEST_TIMEOUT_MS = 60_000;

/** A hung request, or a hung answer body, ends after the timeout. */
function boundedFetch(base: typeof fetch): typeof fetch {
  return (input, init) => {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const given = init?.signal ?? null;
    const signal = given === null ? timeout : AbortSignal.any([given, timeout]);
    return base(input, { ...init, signal });
  };
}

/** The one model all three agents share. */
export function createGeminiModel(options: GeminiOptions = {}): ModelProvider {
  const apiKey = options.apiKey ?? process.env["GEMINI_API_KEY"] ?? "";
  if (apiKey === "") throw new Error("GEMINI_API_KEY is not set");
  const model = options.model || process.env["DECOY_SKEPTIC_MODEL"] || DEFAULT_SKEPTIC_MODEL;
  return createProviderFromModel(`gemini:${model}`, {
    apiKey,
    oneKey: false,
    fetch: boundedFetch(options.fetch ?? fetch),
  });
}
