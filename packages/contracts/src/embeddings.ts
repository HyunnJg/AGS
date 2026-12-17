import { isModelSelection, providerRoles, supportsRole } from "./providers.ts";

export const embeddingProviders = Object.keys(providerRoles).filter(id => supportsRole(id,"embedding"));
// Curated text models from https://docs.voyageai.com/docs/embeddings
export const voyageTextModels = ["voyage-4-large", "voyage-4", "voyage-4-lite", "voyage-code-4", "voyage-finance-2", "voyage-law-2"];
export type EmbeddingProvider = typeof embeddingProviders[number];
export type EmbeddingStage = "query" | "document" | "batch";

export function isEmbeddingProvider(id: unknown): id is EmbeddingProvider {
  return supportsRole(id,"embedding");
}

export function validEmbeddingModel(provider: EmbeddingProvider, model: string) {
  if (model === "") return true;
  return provider === "voyage" ? /^[!-~]{1,256}$/.test(model) : isModelSelection({provider, model});
}

export interface EmbeddingTarget {
  provider: EmbeddingProvider;
  model: string;
  revision: number;
  baseUrl: string;
  enabled: boolean;
  hasKey: boolean;
}

export interface SearchComparison {
  literal: string[];
  semantic: { id: string; score: number }[];
  sources: Record<string, { project: string; rootKey: string }>;
}

export interface MemoryCandidate {
  id: string;
  version: string;
  summary: string;
  savedAt: number | null;
}
export interface MemoryCandidates {
  scope: string;
  candidates: MemoryCandidate[];
}
export interface MemoryComparison {
  semantic: { id: string; score: number }[];
  recent: { id: string; score: number; bonus: number }[];
}
export const memoryRecency = { halfLifeDays: 7, maxBonus: 0.2 };
