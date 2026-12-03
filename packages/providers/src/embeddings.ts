import { callStatus, type CallCapture } from "./capture.ts";
import type { EmbeddingProvider } from "../../contracts/src/embeddings.ts";

// A comparison contains at most nine vectors (one question plus eight excerpts).
async function boundedJson(response: Response) {
  if (!response.body) throw new Error("embedding_response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4 * 1024 * 1024) throw new Error("embedding_response");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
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
  try {
    if (provider === "voyage" && !inputType) throw new Error("missing_embedding_input_type");
    const response = await fetch(url, { method: "POST", redirect: "error", headers, body: JSON.stringify(body), signal });
    capture?.response(response);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("embedding_provider_failed");
    }
    const data = await boundedJson(response);
    if (!google) capture?.recordCompatibleUsage(data?.usage);
    const vectors = normalizedVectors(google ? data?.embeddings : data?.data, input.length, google);
    capture?.finish("completed");
    return vectors;
  } catch (error) {
    capture?.finish(callStatus(signal));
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
