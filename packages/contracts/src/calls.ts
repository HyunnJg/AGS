import type { SearchLocation, WorkspaceRead } from "./workspace.ts";
import { blockNames, type BlockUsage, type ContextBudget } from "./context.ts";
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

export function monthlyUsageKey(row: MonthlyUsage) {
  return JSON.stringify([row.projectId, row.provider, row.model, row.kind]);
}

function validMonthlyTokens(tokens: MonthlyTokenTotals, calls: number) {
  // Both the per-call count and the number of reports are safe integers (at most 16 digits each).
  return !!tokens && typeof tokens === "object" && !Array.isArray(tokens) &&
    Object.entries(tokens).every(([field, item]) => Object.hasOwn(usageLabels, field) &&
      typeof item?.total === "string" && /^\d{1,32}$/.test(item.total) &&
      Number.isSafeInteger(item.reports) && item.reports > 0 && item.reports <= calls);
}

export function isMonthlyUsageList(rows: unknown): rows is MonthlyUsage[] {
  if (!Array.isArray(rows)) return false;
  const seen = new Set<string>();
  const projects = new Map<string, string | null>([["", null]]);
  let calls = 0;
  for (const row of rows) {
    if (typeof row?.projectId !== "string" || (row.projectName !== null && typeof row.projectName !== "string") ||
      typeof row.provider !== "string" || row.provider === "mock" || !Object.hasOwn(providerNames, row.provider) ||
      typeof row.model !== "string" || typeof row.kind !== "string" || row.kind === "catalog" || !Object.hasOwn(callKinds, row.kind) ||
      !Number.isSafeInteger(row.calls) || row.calls <= 0 || !validMonthlyTokens(row.tokens, row.calls)) return false;
    if (projects.has(row.projectId) && projects.get(row.projectId) !== row.projectName) return false;
    projects.set(row.projectId, row.projectName);
    const key = monthlyUsageKey(row);
    calls += row.calls;
    if (seen.has(key) || !Number.isSafeInteger(calls)) return false;
    seen.add(key);
  }
  return true;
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

export type CallSource = CallSummary |
  {id: string; kind: "chat"; session: string; failedTurnId: string} |
  {id: string; kind: "workspace" | "workflow"; session: null};

export function matchesCallSource(log: CallSummary, source: CallSource) {
  if (log.id !== source.id || log.kind !== source.kind || log.session !== source.session) return false;
  if ("started" in source) {
    return log.started === source.started && log.durationMs === source.durationMs &&
      log.model === source.model && log.provider === source.provider && log.status === source.status &&
      log.httpStatus === source.httpStatus && log.failedTurnId === source.failedTurnId &&
      (Object.keys(usageLabels) as (keyof ReportedUsage)[]).every(key => log.usage?.[key] === source.usage?.[key]);
  }
  return source.kind !== "chat" ||
    (log.failedTurnId === source.failedTurnId && (log.status === "failed" || log.status === "timeout"));
}

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validBlock(row: BlockUsage) {
  return typeof row?.block === "string" &&
    (row.block === "system" || row.block === "tool" || Object.hasOwn(blockNames, row.block)) &&
    count(row.estimatedTokens) && count(row.includedMessages) && count(row.omittedMessages);
}

function validLocation(hit: SearchLocation) {
  return typeof hit?.path === "string" && typeof hit.version === "string" && count(hit.line);
}

function validRead(read: WorkspaceRead) {
  if (typeof read?.path !== "string" || (read.failed !== undefined && typeof read.failed !== "boolean")) return false;
  if (read.tool === "read_file") return typeof read.version === "string" && count(read.start) && count(read.end);
  if (read.limited !== undefined && typeof read.limited !== "boolean") return false;
  if (read.tool === "list_entries") return read.count === undefined || count(read.count);
  return read.tool === "search_workspace" && read.path === "" && typeof read.query === "string" &&
    (read.matched === undefined || typeof read.matched === "boolean") &&
    (read.skipped === undefined || typeof read.skipped === "boolean") &&
    (read.hit === undefined || validLocation(read.hit)) &&
    (read.hits === undefined || (Array.isArray(read.hits) && read.hits.every(validLocation)));
}

export function isCallLog(value: unknown): value is CallLog {
  if (!isCallSummaryList([value])) return false;
  const log = value as Partial<CallLog>;
  const {request, contextBudget: budget, workspaceReads: reads} = log;
  return typeof log.body === "string" && typeof log.answer === "string" &&
    typeof log.bodyLimited === "boolean" && typeof log.answerLimited === "boolean" &&
    !!log.headers && typeof log.headers === "object" && !Array.isArray(log.headers) &&
    Object.values(log.headers).every(header => typeof header === "string") &&
    (request === undefined || (count(request?.messageCount) && count(request.contentBytes) &&
      (request.maxTokens === null || count(request.maxTokens)))) &&
    (budget === undefined || (count(budget?.estimatedInput) && (budget.inputCeiling === null || count(budget.inputCeiling)) &&
      Array.isArray(budget.blockUsage) && budget.blockUsage.every(validBlock))) &&
    (reads === undefined || (Array.isArray(reads) && reads.every(validRead)));
}

export function isCallLogExport(value: unknown, selection: readonly CallSummary[]): value is CallLog[] {
  return Array.isArray(value) && value.length === selection.length && selection.length > 0 &&
    isCallSummaryList(selection) && selection.every((summary, index) => {
      const log = value[index];
      return isCallLog(log) && matchesCallSource(log, summary);
    });
}
