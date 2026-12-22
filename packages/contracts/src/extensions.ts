import type { ModelSelection } from "./providers.ts";
export interface WorkspaceCallPreview { approval:string; target:ModelSelection; input:string; destination:string }
export type WorkspaceCallResult = ({ok:true; answer:string; limited:boolean} | {ok:false; error:string}) & {logId?:string};

export type ExtensionId = string;
const stopReasons = ["start_failed", "exit_failed", "timeout", "output_limit"] as const;
export type ExtensionStopReason = typeof stopReasons[number];

// Only these fixed labels may be used in UI messages or test diagnostics.
export function extensionStopReason(data: unknown): ExtensionStopReason | undefined {
  if (!data || typeof data !== "object" || !("error" in data) || data.error !== "extension_stopped" || !("reason" in data)) return;
  return stopReasons.find(reason => reason === data.reason);
}

export type ExtensionValues = Record<string, string | number | boolean>;
export type ExtensionArg = { key: string; label: string; description: string } & (
  | { type: "string"; default: string; maxLength: number }
  | { type: "number"; default: number; min: number; max: number }
  | { type: "boolean"; default: boolean }
  | { type: "select"; default: string; options: {value: string; label: string}[] }
);

export interface WorkspaceField { key: string; label: string }
export const shortcutPlacements = {
  hidden: "왼쪽 메뉴만", composer: "＋ 메뉴", rail: "오른쪽", both: "＋와 오른쪽",
};
export type WorkspaceShortcut = {placement: keyof typeof shortcutPlacements; label: string; order: number};

export function isWorkspaceShortcut(value: unknown): value is WorkspaceShortcut {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3) return false;
  return "placement" in value && typeof value.placement === "string" && Object.hasOwn(shortcutPlacements,value.placement)
    && "label" in value && typeof value.label === "string" && !!value.label.trim() && value.label.length <= 64
    && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.label)
    && "order" in value && typeof value.order === "number" && Number.isInteger(value.order) && value.order >= 0 && value.order <= 99;
}

export interface WorkspaceOutcome { target: ModelSelection; result: WorkspaceCallResult }
export interface WorkspaceComparison { outcomes: WorkspaceOutcome[]; selected: number | null }
export interface WorkspaceRecord { id: string; values: Record<string,string>; comparison?: WorkspaceComparison }

export interface WorkspaceModelCall { inputField: string; outputField: string; targetCount?: 2 }
export interface ExtensionManifest {
  workflow?: WorkflowPreview["workflow"];
  modelCall?: WorkspaceModelCall;
  fields?: WorkspaceField[];
  id: ExtensionId;
  name: string;
  description: string;
  inputLabel: string;
  version: string;
  runtime: "Python" | "JavaScript" | "Browser JavaScript" | "AGS" | "MCP";
  slots: ("ranker" | "message-action" | "display" | "handoff" | "panel" | "workspace" | "workflow")[];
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
    steps: { id: string; kind: WorkflowStepKind; input: string; instruction?: string }[];
  };
}

export interface WorkflowRun {
  id: string;
  status: "awaiting" | "running" | "completed" | "cancelled" | "timeout" | "failed" | "paused" | "interrupted";
  index: number;
  text: string;
  target: ModelSelection | null;
  destination: string;
  error?: string;
}

export interface WorkflowHistoryItem {
  id:string;
  taskId:string | null;
  status:WorkflowRun["status"];
  index:number;
  started:number;
  updated:number;
  parent:string | null;
}
export interface WorkflowCall {
  index:number;
  stepId:string;
  approvedAt:number;
  status:Exclude<WorkflowRun["status"],"awaiting"|"paused">;
  logId?:string;
}
export interface WorkflowTrace { taskId:string; calls:WorkflowCall[] }
export interface WorkflowHistoryDetail { run:WorkflowRun; canRestore:boolean; trace?:WorkflowTrace }

export type WorkflowPath = `/api/settings/plugins/${string}/workflow/${string}`;
export interface PendingWorkflowApproval {
  title: string;
  workflowPath: WorkflowPath;
  runId: string;
  stepId: string;
  index: number;
  stepCount: number;
}

export interface WorkflowRecoveryTask extends PendingWorkflowApproval {
  status: "failed" | "paused" | "interrupted";
  updated: number;
}

export interface WorkflowResultTask extends PendingWorkflowApproval {
  status: "completed";
  updated: number;
}

export interface LocalExtension extends ExtensionManifest {
  connection?: string;
  activation?: string;
  displayFrame?: string;
  displayScript?: string;
  panelFrame?: string;
  panelScript?: string;
  workflowPath?: WorkflowPath;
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
