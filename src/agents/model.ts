import { createProviderFromModel, type ModelProvider } from "@future-agi/omega-core";

export interface GeminiOptions {
  readonly apiKey?: string;
  readonly model?: string;
  readonly fetch?: typeof fetch;
}

export const DEFAULT_SKEPTIC_MODEL = "gemini-3.5-flash-lite";

/** The one model all three agents share. */
export function createGeminiModel(options: GeminiOptions = {}): ModelProvider {
  const apiKey = options.apiKey ?? process.env["GEMINI_API_KEY"] ?? "";
  if (apiKey === "") throw new Error("GEMINI_API_KEY is not set");
  const model = options.model || process.env["DECOY_SKEPTIC_MODEL"] || DEFAULT_SKEPTIC_MODEL;
  return createProviderFromModel(`gemini:${model}`, {
    apiKey,
    oneKey: false,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}
