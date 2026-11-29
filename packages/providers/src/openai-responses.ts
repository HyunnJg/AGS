import type { CallCapture } from "./capture.ts";
import type { Decision } from "./folder-tools.ts";
import { ProviderError } from "./errors.ts";
import type { FolderTool } from "../../contracts/src/providers.ts";

export const minimumResponsesOutput = 16;

export function responsesPayload(model: string, input: object[], maxTokens?: number | null) {
  return { model, input, store: false, ...(maxTokens != null && { max_output_tokens: maxTokens }) };
}

function recordUsage(capture: CallCapture | undefined, usage?: {
  input_tokens?: unknown; output_tokens?: unknown; total_tokens?: unknown;
  input_tokens_details?: { cached_tokens?: unknown }; output_tokens_details?: { reasoning_tokens?: unknown };
}) {
  if (!capture || !usage) return;
  capture.recordTokens("inputTokens", usage.input_tokens);
  capture.recordTokens("outputTokens", usage.output_tokens);
  capture.recordTokens("totalTokens", usage.total_tokens);
  capture.recordTokens("cachedInputTokens", usage.input_tokens_details?.cached_tokens);
  capture.recordTokens("reasoningTokens", usage.output_tokens_details?.reasoning_tokens);
}

function inspectOutput(body: ReturnType<typeof JSON.parse>, tool?: FolderTool) {
  const completed = body.status === "completed";
  const partial = body.status === "incomplete" && ["max_output_tokens", "content_filter"].includes(body.incomplete_details?.reason);
  if (body.error || !(completed || partial) || !Array.isArray(body.output)) throw new ProviderError("provider_failed");
  let callId: string | undefined;
  let query: string | undefined;
  let replayable = true;
  const text: string[] = [];
  for (const item of body.output) {
    if (item?.type === "reasoning") {
      if (typeof item.encrypted_content !== "string" || !item.encrypted_content) replayable = false;
    } else if (item?.type === "message" && item.role === "assistant" && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part.type === "output_text" && typeof part.text === "string") text.push(part.text);
        else if (part.type === "refusal" && typeof part.refusal === "string") text.push(part.refusal);
        else throw new ProviderError("provider_failed");
      }
    } else if (tool && completed && item?.type === "function_call" && !callId && item.name === tool &&
        (item.status === undefined || item.status === "completed") &&
        typeof item.call_id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(item.call_id) &&
        typeof item.arguments === "string") {
      const args = JSON.parse(item.arguments);
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new ProviderError("provider_failed");
      if (tool === "search_workspace") {
        if (Object.keys(args).length !== 1 || typeof args.query !== "string" || !args.query.trim() ||
            args.query.length > 120 || !args.query.isWellFormed() || /[\p{Cc}]/u.test(args.query))
          throw new ProviderError("provider_failed");
        query = args.query.trim();
      } else if (Object.keys(args).length) throw new ProviderError("provider_failed");
      callId = item.call_id;
    } else throw new ProviderError("provider_failed");
  }
  if (callId && !replayable) throw new ProviderError("provider_failed");
  return { answer: text.join(""), callId, query };
}

function requireAnswer(body: ReturnType<typeof JSON.parse>, answer: string) {
  if (body.status === "incomplete" && body.incomplete_details?.reason === "max_output_tokens" && !answer.trim())
    throw new ProviderError("provider_output_budget");
  if (!answer) throw new ProviderError("provider_failed");
  return answer;
}

export function openAiDecision(body: ReturnType<typeof JSON.parse>, capture?: CallCapture, tool: FolderTool = "list_entries",
  priorItems: object[] = []): Decision {
  recordUsage(capture, body.usage);
  const { answer, callId, query } = inspectOutput(body, tool);
  if (!callId) return { answer: requireAnswer(body, answer) };
  if (priorItems.some(item => "call_id" in item && item.call_id === callId)) throw new ProviderError("provider_failed");
  const used = body.usage?.output_tokens;
  return { ...(query && { query }), used: Number.isSafeInteger(used) && used >= 0 ? used : null, followup: result => ({
    provider: "openai",
    items: [...priorItems, ...body.output, { type: "function_call_output", call_id: callId, output: result }],
  }) };
}

export async function* responsesReply(events: AsyncIterable<string>, capture?: CallCapture) {
  let visibleLength = 0;
  let hasVisibleDelta = false;
  for await (const data of events) {
    const event = JSON.parse(data);
    if (event.type === "response.completed" || event.type === "response.incomplete") {
      recordUsage(capture, event.response?.usage);
      if (event.type !== `response.${event.response?.status}`) throw new ProviderError("provider_failed");
      const { answer } = inspectOutput(event.response);
      if (visibleLength && (visibleLength !== answer.length || hasVisibleDelta !== Boolean(answer.trim())))
        throw new ProviderError("provider_failed");
      requireAnswer(event.response, answer);
      if (!visibleLength) yield answer;
      return;
    }
    if (event.type === "response.failed" || event.type === "error" ||
        event.type.startsWith("response.function_call_arguments.") ||
        (event.item && !["message", "reasoning"].includes(event.item.type)))
      throw new ProviderError("provider_failed");
    if (event.type === "response.output_text.delta" || event.type === "response.refusal.delta") {
      if (typeof event.delta !== "string") throw new ProviderError("provider_failed");
      if (event.delta) {
        visibleLength += event.delta.length;
        if (event.delta.trim()) hasVisibleDelta = true;
        yield event.delta;
      }
    }
  }
  throw new ProviderError("provider_failed");
}
