import { agent, createOmega, type ModelProvider } from "@future-agi/omega-core";
import { isTransient, NeedsHumanError, statusOf } from "../errors.js";
import { isRecord, parseJson, type JsonRecord } from "../json.js";
import type { Ledger } from "../ledger.js";

export interface AgentRole {
  readonly id: string;
  readonly name: string;
  readonly instructions: string;
}

export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface Reply extends Usage {
  /** Null when the agent could not be reached. */
  readonly content: string | null;
}

/** A new app per question, so no memory or history can link one question to another. */
export async function askAgent(model: ModelProvider, role: AgentRole, prompt: string): Promise<Reply> {
  const app = createOmega({ providers: [model] });
  app.registerAgent(agent({ ...role, model: model.id }));
  try {
    const output = await app.run(role.id, prompt);
    return {
      content: typeof output.content === "string" ? output.content : "",
      inputTokens: output.usage?.inputTokens ?? 0,
      outputTokens: output.usage?.outputTokens ?? 0,
    };
  } catch (error) {
    requireAnswerable(error);
    return { content: null, inputTokens: 0, outputTokens: 0 };
  }
}

/**
 * A refused key needs a human and an outage is waited out, so neither counts as an answer. Anything else does,
 * as an agent that gave no usable one.
 */
export function requireAnswerable(error: unknown): void {
  const status = statusOf(error);
  if (status === 401 || status === 403) {
    throw new NeedsHumanError(`the model refused the key (HTTP ${status}). Check GEMINI_API_KEY.`);
  }
  if (isTransient(error)) throw error;
}

/** Logs every failure of the model. The ledger redacts it. */
export function loggedModel(model: ModelProvider, ledger: Ledger): ModelProvider {
  return {
    ...model,
    generate: async (...request) => {
      try {
        return await model.generate(...request);
      } catch (error) {
        ledger.append("model.error", null, { model: model.id, error: String(error) });
        throw error;
      }
    },
  };
}

/** One tiny call, made at startup. An outage here is left to the waiting done later. */
export async function probeModel(model: ModelProvider): Promise<Usage> {
  const role = { id: "probe", name: "Probe", instructions: "Answer with the one word ok." };
  try {
    const { inputTokens, outputTokens } = await askAgent(model, role, "ok?");
    return { inputTokens, outputTokens };
  } catch (error) {
    if (error instanceof NeedsHumanError) throw error;
    return { inputTokens: 0, outputTokens: 0 };
  }
}

/** The JSON object an answer consists of, or null. A surrounding code fence is allowed. */
export function answerObject(content: string): JsonRecord | null {
  const parsed = parseJson(unfenced(content.trim()));
  return isRecord(parsed) ? parsed : null;
}

const FENCE = "```";

function unfenced(text: string): string {
  let body = text;
  if (body.startsWith(FENCE)) {
    body = body.slice(FENCE.length);
    if (body.startsWith("json")) body = body.slice("json".length);
    body = body.trimStart();
  }
  return body.endsWith(FENCE) ? body.slice(0, -FENCE.length).trimEnd() : body;
}

export function oneLine(text: string, max = 300): string {
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}
