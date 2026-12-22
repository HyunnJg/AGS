import type { WorkspaceRead } from "./workspace.ts";
import { isModelSelection, type ModelSelection } from "./providers.ts";

export const presets = { general: "일반", coding: "코딩", research: "조사", writing: "글쓰기" } as const;
export type BuiltinPreset = keyof typeof presets;
export type CustomPresetId = `custom-${string}`;
export type Preset = BuiltinPreset | CustomPresetId;
export interface ProjectChatPreset extends ModelSelection {
  id: string;
  name: string;
  preset: Preset;
}
export interface CustomPresetSummary {
  id: CustomPresetId;
  name: string;
  archived?: boolean;
}
export interface CustomPreset extends CustomPresetSummary {
  instructions: string;
}
export const maxPresetName = 80;
export const maxPresetText = 8000;
export function isCustomPresetId(value: unknown): value is CustomPresetId {
  return typeof value === "string" && /^custom-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}
export function isBuiltinPreset(value: unknown): value is BuiltinPreset {
  return typeof value === "string" && Object.hasOwn(presets, value);
}

export function isPreset(value: unknown): value is Preset {
  return isBuiltinPreset(value) || isCustomPresetId(value);
}
export function normalizePresetText(text: string) {
  return text.replace(/\r\n?/g, "\n");
}
export function isPresetDraft(value: unknown): value is Pick<CustomPreset, "name" | "instructions"> {
  if (!value || typeof value !== "object" || !("name" in value) || !("instructions" in value)) return false;
  const { name, instructions } = value;
  return typeof name === "string" && name.length <= maxPresetName && !!name.trim() &&
    name.isWellFormed() && !name.includes("\0") &&
    typeof instructions === "string" && normalizePresetText(instructions).length <= maxPresetText && !!instructions.trim() &&
    instructions.isWellFormed() && !instructions.includes("\0");
}

export const defaultSessionTitle = "새 대화";
export const maxSessionTitle = 80;
export function validSessionTitle(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.trim().length <= maxSessionTitle &&
    value.isWellFormed() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

export interface Session extends ModelSelection {
  archived?: boolean;
  sectionId?: string | null;
  sectionRevision?: number;
  sectionLabel?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  sectionName?: string | null;
  id: string;
  title: string;
  preset: Preset;
}

export interface Turn extends ModelSelection {
  failedCallId?: string;
  finishReason?: "output_limit" | null;
  workspaceReads?: WorkspaceRead[];
  workspaceSource?: { project: string; rootKey: string };
  id: string;
  message: string;
  reply: string;
  status: "streaming" | "completed" | "cancelled" | "failed" | "interrupted";
  preset: Preset;
}

export const maxSessionPresenceIds = 128;

export function isWorkspaceId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

export function isSessionList(rows: unknown): rows is Session[] {
  if (!Array.isArray(rows)) return false;
  const ids = new Set<string>();
  for (const row of rows) {
    const id = row?.id;
    if (!isWorkspaceId(id) || ids.has(id) || typeof row.title !== "string" || !isPreset(row.preset) ||
      (row.archived !== undefined && typeof row.archived !== "boolean") ||
      (row.sectionRevision !== undefined && (!Number.isSafeInteger(row.sectionRevision) || row.sectionRevision < 0)) ||
      (row.projectId != null && !isWorkspaceId(row.projectId)) || (row.sectionId != null && !isWorkspaceId(row.sectionId)) ||
      [row.projectName, row.sectionName, row.sectionLabel].some(name => name != null && typeof name !== "string") ||
      !isModelSelection(row)) {
      return false;
    }
    ids.add(id);
  }
  return true;
}

export function isSessionPresenceRequest(value: unknown): value is {ids: string[]} {
  if (!value || typeof value !== "object" || !("ids" in value) || Object.keys(value).length !== 1) return false;
  const {ids} = value;
  return Array.isArray(ids) && ids.length > 0 && ids.length <= maxSessionPresenceIds &&
    ids.every(isWorkspaceId) && new Set(ids).size === ids.length;
}

export const maxTurnSearchQuery = 160;
export const maxTurnSearchResults = 30;
export interface TurnSearchHit {
  sessionId: string;
  title: string;
  turnId: string;
  turnNumber: number;
  field: "message" | "reply";
  snippet: string;
}
export interface TurnSearchResponse {
  results: TurnSearchHit[];
  truncated: boolean;
}

export const turnStatusLabels = {
  streaming: "응답 중",
  completed: "완료",
  cancelled: "중단됨",
  failed: "응답 실패",
  interrupted: "연결 종료로 중단됨",
} satisfies Record<Turn["status"], string>;

export function turnStatusLabel(turn: Pick<Turn, "status" | "finishReason">, labels = turnStatusLabels) {
  return turn.finishReason === "output_limit" ? "부분 답변 · 출력 한도 도달" : labels[turn.status];
}
