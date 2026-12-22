import type { WorkspaceRead } from "./workspace.ts";
import type { ContextBudget } from "./context.ts";
import { providerNames, type ModelSelection } from "./providers.ts";
import { isWorkspaceId } from "./sessions.ts";

export const callKinds = {
  chat: "채팅",
  workflow: "순차 처리 모델 호출",
  workspace: "작업실 모델 호출",
  review: "독립 검토",
  checkpoint: "구간 요약",
  catalog: "모델 목록",
  embedding: "임베딩 검색 비교",
} as const;
export type CallKind = keyof typeof callKinds;
export const callStatusLabels = {
  completed: "완료",
  failed: "실패",
  cancelled: "중단",
  timeout: "시간 초과",
} as const;
export type CallStatus = keyof typeof callStatusLabels;
export interface CallSummary extends ModelSelection {
  failedTurnId?: string;
  id: string;
  session: string | null;
  kind: CallKind;
  started: number;
  durationMs: number;
  status: CallStatus;
  httpStatus: number | null;
  usage?: ReportedUsage;
}
export const usageLabels = {
  inputTokens: "입력",
  uncachedInputTokens: "입력 (캐시 제외)",
  cachedInputTokens: "캐시 읽기",
  cacheWriteTokens: "캐시 쓰기",
  outputTokens: "출력",
  candidateTokens: "후보 출력",
  reasoningTokens: "추론",
  toolPromptTokens: "도구 입력",
  totalTokens: "합계",
} as const;
export type ReportedUsage = Partial<Record<keyof typeof usageLabels, number>>;

export function isCallSummaryList(rows: unknown): rows is CallSummary[] {
  if (!Array.isArray(rows) || rows.length > 100) return false;
  const ids = new Set<string>();
  for (const row of rows) {
    // A historical call may be a catalog request with no model, or use an embedding-only provider.
    if (!isWorkspaceId(row?.id) || ids.has(row.id) ||
      (row.session !== null && !isWorkspaceId(row.session)) ||
      (row.failedTurnId !== undefined && typeof row.failedTurnId !== "string") ||
      typeof row.provider !== "string" || !Object.hasOwn(providerNames, row.provider) ||
      typeof row.model !== "string" || typeof row.kind !== "string" || !Object.hasOwn(callKinds, row.kind) ||
      typeof row.status !== "string" || !Object.hasOwn(callStatusLabels, row.status) ||
      !Number.isSafeInteger(row.started) || !Number.isFinite(new Date(row.started).getTime()) ||
      !Number.isSafeInteger(row.durationMs) || (row.httpStatus !== null && !Number.isSafeInteger(row.httpStatus))) {
      return false;
    }
    const usage = row.usage;
    if (usage !== undefined && (!usage || typeof usage !== "object" || Array.isArray(usage) ||
      Object.entries(usage).some(([key, count]) => !Object.hasOwn(usageLabels, key) ||
        typeof count !== "number" || !Number.isSafeInteger(count) || count < 0))) return false;
    ids.add(row.id);
  }
  return true;
}

export type MonthlyTokenTotals = Partial<Record<keyof ReportedUsage, { total: string; reports: number }>>;
export interface MonthlyUsage extends ModelSelection {
  projectId: string;
  projectName: string | null;
  kind: CallKind;
  calls: number;
  tokens: MonthlyTokenTotals;
}

export interface CallLog extends CallSummary {
  workspaceReads?: WorkspaceRead[];
  contextBudget?: ContextBudget;
  request?: { messageCount: number; contentBytes: number; maxTokens: number | null };
  headers: Record<string, string>;
  body: string;
  bodyLimited: boolean;
  answer: string;
  answerLimited: boolean;
}
