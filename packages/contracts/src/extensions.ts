export type ExtensionId = "citation" | "word-rank";

export interface LocalExtension {
  id: ExtensionId;
  title: string;
  runtime: "Python" | "JavaScript";
  digest: string;
  available: boolean;
  enabled: boolean;
}

export interface ExtensionResult {
  protocol: 1;
  // citation: zero-based line within the excerpt. word-rank: coverage from 0 to 1.
  rows: { id: string; value: number }[];
}
