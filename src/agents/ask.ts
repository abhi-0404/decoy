import { agent, createOmega, type ModelProvider } from "@future-agi/omega-core";
import { isRecord, parseJson, type JsonRecord } from "../json.js";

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
  } catch {
    return { content: null, inputTokens: 0, outputTokens: 0 };
  }
}

/** The JSON object an answer consists of, or null. A surrounding code fence is allowed. */
export function answerObject(content: string): JsonRecord | null {
  const text = content.trim().replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, "");
  const parsed = parseJson(text);
  return isRecord(parsed) ? parsed : null;
}

export function oneLine(text: string, max = 300): string {
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}
