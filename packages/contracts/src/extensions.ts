import type { ModelSelection } from "./providers.ts";
export interface WorkspaceCallPreview { approval:string; target:ModelSelection; input:string; destination:string }
export type WorkspaceCallResult = ({ok:true; answer:string; limited:boolean} | {ok:false; error:string}) & {logId?:string};

export type ExtensionId = string;
export type ExtensionValues = Record<string, string | number | boolean>;
export type ExtensionArg = { key: string; label: string; description: string } & (
  | { type: "string"; default: string; maxLength: number }
  | { type: "number"; default: number; min: number; max: number }
  | { type: "boolean"; default: boolean }
  | { type: "select"; default: string; options: {value: string; label: string}[] }
);

export interface WorkspaceField { key: string; label: string }
export interface WorkspaceOutcome { target: ModelSelection; result: WorkspaceCallResult }
export interface WorkspaceComparison { outcomes: WorkspaceOutcome[]; selected: number | null }
export interface WorkspaceRecord { id: string; values: Record<string,string>; comparison?: WorkspaceComparison }

export interface WorkspaceModelCall { inputField: string; outputField: string; targetCount?: 2 }
export interface ExtensionManifest {
  modelCall?: WorkspaceModelCall;
  fields?: WorkspaceField[];
  id: ExtensionId;
  name: string;
  description: string;
  inputLabel: string;
  version: string;
  runtime: "Python" | "JavaScript" | "Browser JavaScript" | "AGS";
  slots: ("ranker" | "message-action" | "display" | "handoff" | "panel" | "workspace")[];
  permissions: ("input:read" | "selected-excerpts:read" | "selected-summaries:read" | "reply-display:read" | "selected-replies:read" | "handoff:edit" | "draft:insert" | "plugin-storage:readwrite" | "models:invoke")[];
  args: ExtensionArg[];
  compatibleSettingsDigests?: string[];
  sourceDigest: string;
}

export type WorkflowStepKind = "trim-text" | "model-call";
export interface WorkflowPreview {
  id: string;
  name: string;
  version: string;
  description: string;
  slots: ["workflow"];
  permissions: ("input:read" | "models:invoke")[];
  workflow: {
    timeoutSeconds: number;
    steps: { id: string; kind: WorkflowStepKind; input: string }[];
  };
}

export interface LocalExtension extends ExtensionManifest {
  displayFrame?: string;
  displayScript?: string;
  panelFrame?: string;
  panelScript?: string;
  workspaceRecords?: string;
  workspaceModels?: string;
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
