import { callStatus, readErrorBody, type CallCapture } from "./capture.ts";
import type { EmbeddingProvider } from "../../contracts/src/embeddings.ts";

import { boundedJson } from "./bounded-json.ts";
import { classifyResponseError, ProviderError, responseError } from "./errors.ts";

// Never copy upstream prose, unknown codes, or request fragments into embedding logs.
const reasons = new Set(["invalid_api_key", "API_KEY_INVALID", "PERMISSION_DENIED", "model_not_found",
  "insufficient_quota", "billing_hard_limit_reached", "rate_limit_exceeded", "context_length_exceeded", "RESOURCE_EXHAUSTED"]);

function knownReason(body: string): string | undefined {
  try {
    const data = JSON.parse(body);
    const error = data?.error ?? data;
    return [error?.code, error?.type, error?.status, data?.detail].find(value => reasons.has(value));
  } catch {
    return undefined;
  }
}

export async function fetchEmbeddings(provider: EmbeddingProvider, base: string, key: string | undefined,
  model: string, input: string[], signal: AbortSignal, capture?: CallCapture, inputType?: "query" | "document"): Promise<number[][]> {
  const google = provider === "gemini";
  const url = new URL(google ? `models/${encodeURIComponent(model)}:batchEmbedContents` : "embeddings", base);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) {
    if (google) headers["x-goog-api-key"] = key;
    else headers.Authorization = `Bearer ${key}`;
  }
  const body = google ? { requests: input.map(text => ({
    model: `models/${model}`, content: { parts: [{ text }] },
  })) } : provider === "voyage" ? { model, input, input_type: inputType, output_dtype: "float", truncation: false }
    : { model, input, encoding_format: "float" };
  capture?.protect(key);
  capture?.recordRequest(input.map(content => ({content})));
  let reason: string | undefined;
  try {
    if (provider === "voyage" && !inputType) throw new Error("missing_embedding_input_type");
    const response = await fetch(url, { method: "POST", redirect: "error", headers, body: JSON.stringify(body), signal });
    capture?.response(response);
    if (!response.ok) {
      if (!capture) throw await responseError(provider, response);
      // Pass no capture: the response can contain the entire question or document.
      const body = await readErrorBody(response.body);
      reason = knownReason(body);
      throw classifyResponseError(provider, response.status, body);
    }
    const data = await boundedJson(response, 4 * 1024 * 1024);
    if (!google) capture?.recordCompatibleUsage(data?.usage);
    const vectors = normalizedVectors(google ? data?.embeddings : data?.data, input.length, google);
    capture?.finish("completed");
    return vectors;
  } catch (error) {
    const status = callStatus(signal);
    if (capture && status === "failed") {
      const code = error instanceof ProviderError ? error.code : "embedding_request_failed";
      capture.bytes(Buffer.from(JSON.stringify({stage: inputType ?? "batch", code, reason})));
    }
    capture?.finish(status);
    throw error;
  }
}

function normalizedVectors(rows: unknown, count: number, google: boolean): number[][] {
  if (!Array.isArray(rows) || rows.length !== count) throw new Error("embedding_response");
  const vectors: number[][] = [];
  let dimension = 0;
  for (const [i, row] of rows.entries()) {
    const index = google ? i : row?.index;
    const v = google ? row?.values : row?.embedding;
    if (!Number.isInteger(index) || index < 0 || index >= count || vectors[index] ||
        !Array.isArray(v) || !v.length || v.length > 16384 || (dimension && dimension !== v.length) ||
        !v.every(Number.isFinite)) throw new Error("embedding_response");
    const norm = Math.hypot(...v);
    if (!Number.isFinite(norm) || !norm) throw new Error("embedding_response");
    dimension = v.length;
    vectors[index] = v.map(x => x / norm);
  }
  return vectors;
}
