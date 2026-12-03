export const embeddingProviders = ["openai", "gemini", "openrouter", "custom"] as const;
export type EmbeddingProvider = typeof embeddingProviders[number];

export function isEmbeddingProvider(id: unknown): id is EmbeddingProvider {
  return embeddingProviders.some(provider => provider === id);
}

export interface EmbeddingTarget {
  provider: EmbeddingProvider;
  model: string;
  revision: number;
  baseUrl: string;
  enabled: boolean;
}

export interface SearchComparison {
  literal: string[];
  semantic: { id: string; score: number }[];
  sources: Record<string, { project: string; rootKey: string }>;
}
