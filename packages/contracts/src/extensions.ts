export type ExtensionId = string;
export type ExtensionValues = Record<string, string | number | boolean>;
export type ExtensionArg = { key: string; label: string; description: string } & (
  | { type: "string"; default: string; maxLength: number }
  | { type: "number"; default: number; min: number; max: number }
  | { type: "boolean"; default: boolean }
  | { type: "select"; default: string; options: {value: string; label: string}[] }
);

export interface ExtensionManifest {
  id: ExtensionId;
  name: string;
  description: string;
  inputLabel: string;
  version: string;
  runtime: "Python" | "JavaScript" | "Browser JavaScript" | "AGS";
  slots: ("ranker" | "message-action" | "display" | "handoff" | "panel")[];
  permissions: ("input:read" | "selected-excerpts:read" | "selected-summaries:read" | "reply-display:read" | "selected-replies:read" | "handoff:edit" | "draft:insert")[];
  args: ExtensionArg[];
  compatibleSettingsDigests?: string[];
  sourceDigest: string;
}

export interface LocalExtension extends ExtensionManifest {
  displayFrame?: string;
  displayScript?: string;
  panelFrame?: string;
  panelScript?: string;
  title: string;
  digest: string;
  available: boolean;
  enabled: boolean;
  values: ExtensionValues;
  revision: string;
}

export interface ExtensionResult {
  protocol: 1;
  // citation: zero-based line within the excerpt. word-rank: coverage from 0 to 1.
  rows: { id: string; value: number }[];
}

// AGS resolves the source after execution. The extension only receives opaque excerpt IDs.
export interface ExtensionRunResponse extends ExtensionResult {
  sources: Record<string, {project: string; rootKey: string}>;
}
