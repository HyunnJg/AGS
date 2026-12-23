import { WorkspaceReadDetails } from "./WorkspaceReadDetails.tsx";
import { MonthlyUsage, type MonthlyPosition } from "./MonthlyUsage.tsx";
import { downloadBlob } from "./download.ts";
import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { callKinds, callStatusLabels as statuses, isCallLog, isCallLogExport, isCallSummaryList, matchesCallSource, usageLabels,
  type CallLog, type CallSource, type CallSummary } from "../../../packages/contracts/src/calls.ts";
import { isSessionList, isWorkspaceId, type Session } from "../../../packages/contracts/src/sessions.ts";
import { providerNames, type ProviderId } from "../../../packages/contracts/src/providers.ts";
import { BlockBudgetTable } from "./BlockBudgetTable.tsx";
import { api, CallSelectionChanged, embeddingFailureMessage } from "./api.ts";
import { useRetryableRead } from "./useRetryableRead.ts";

function LogFilter({ label, options, value, change, selectRef }: {
  label: string;
  options: Record<string, string>;
  value: string;
  change: (value: string) => void;
  selectRef?: RefObject<HTMLSelectElement | null>;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <select ref={selectRef} id={id} value={value} onChange={(event) => change(event.target.value)}>
        <option value="">전체</option>
        {Object.entries(options).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
    </div>
  );
}

function download(value: unknown, filename: string) {
  downloadBlob(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }), filename);
}

export function CallDetail({ token, source, sessionTitle, showFailureBody = false }: {
  token: string; source: CallSource; sessionTitle?: string; showFailureBody?: boolean;
}) {
  const {id} = source;
  const [log, setLog] = useState<CallLog>();
  const retry = useRef<HTMLButtonElement>(null);
  const detail = useRef<HTMLElement>(null);
  const resume = useRef(false);
  const path = isWorkspaceId(id) ? `/api/call-logs/${id}` as const : null;
  const read = useRetryableRead(token, path, data => {
    if (!isCallLog(data) || !matchesCallSource(data, source)) throw new Error();
    resume.current = retry.current?.matches(":focus") ?? false;
    setLog(data);
  });
  useLayoutEffect(() => {
    if (read.state !== "ready" || !resume.current) return;
    resume.current = false;
    detail.current?.focus();
  }, [read.state]);
  if (!path) return <span role="alert">호출 ID를 확인할 수 없습니다.</span>;
  if (read.failure === "missing") return <output>이 호출 로그는 더 이상 보관되어 있지 않습니다.</output>;
  if (read.state === "loading" && !read.attempt) return <output>기록을 여는 중…</output>;
  if (read.state !== "ready" || !log || !matchesCallSource(log, source)) {
    const waiting = read.state === "loading";
    return <div className="call-read-status">
      {waiting || read.state === "slow"
        ? <output>{waiting ? "호출 상세를 다시 읽고 있습니다." : "호출 상세 확인이 늦어지고 있습니다."}</output>
        : <span role="alert">선택한 호출의 상세를 확인하지 못했습니다.</span>}
      <button type="button" ref={retry} aria-disabled={waiting} onClick={() => { if (!waiting) read.refresh(); }}>
        호출 상세 다시 불러오기
      </button>
    </div>;
  }
  const noHttp = log.provider === "mock" ? "로컬 mock 호출" : "HTTP 응답 없음";
  let diagnosis: string | undefined;
  if (log.kind === "embedding" && log.status === "failed" && log.body) {
    try {
      const {code, stage} = JSON.parse(log.body);
      diagnosis = embeddingFailureMessage(code, stage);
    } catch { /* Older logs may have no structured diagnosis. */ }
  }
  const responseBody = <details open={showFailureBody || !!diagnosis}>
    <summary>{diagnosis ? "임베딩 오류 진단" : "응답 본문"}</summary>
    {diagnosis && <p>{diagnosis}</p>}
    <pre>{log.body || (log.httpStatus ? "수신한 본문 없음" : noHttp)}</pre>
    {log.bodyLimited && <small>본문 일부만 기록했습니다.</small>}
  </details>;
  return (
    <section className="call-detail" aria-label="호출 상세" ref={detail} tabIndex={-1}>
      <p>
        <strong>{statuses[log.status]} · {log.httpStatus ? `HTTP ${log.httpStatus}` : noHttp}</strong>
        {" · "}{callKinds[log.kind]} · {providerNames[log.provider]} {log.model} · {log.durationMs}ms
      </p>
      {showFailureBody && responseBody}
      <small>{new Date(log.started).toLocaleString()} · 호출 ID {log.id}{log.session && <> · 대화 {sessionTitle && `${sessionTitle} · `}{log.session}</>}</small>
      <button type="button" onClick={() => download(log, `AGS-call-${id}.json`)}>
        이 호출 JSON 다운로드
      </button>
      <h4>요청 요약</h4>
      {log.request ? (
        <p>
          모델 {log.model} · 메시지 {log.request.messageCount}개 · 본문 합계{" "}
          {log.request.contentBytes.toLocaleString()} B (UTF-8)
          {" · 출력 한도 "}
          {log.request.maxTokens === null ? "미지정" : `${log.request.maxTokens.toLocaleString()}토큰`}
        </p>
      ) : (
        <p>
          {log.provider === "mock"
            ? noHttp
            : log.kind === "catalog"
              ? "모델 목록 조회 · 요청 본문 없음"
              : "저장된 요청 요약 없음"}
        </p>
      )}
      {log.contextBudget && (
        <>
          <h4>전송 시 입력 구성</h4>
          <p>
            AGS 추정 입력 {log.contextBudget.estimatedInput.toLocaleString()}토큰 · 입력 한도{" "}
            {log.contextBudget.inputCeiling === null
              ? "미지정"
              : `${log.contextBudget.inputCeiling.toLocaleString()}토큰`}
          </p>
          <BlockBudgetTable rows={log.contextBudget.blockUsage} />
        </>
      )}
      {log.kind !== "catalog" && log.provider !== "mock" && (
        <>
          <h4>공급자 보고 토큰</h4>
          <p>
            {log.usage
              ? (Object.keys(usageLabels) as (keyof typeof usageLabels)[])
                  .flatMap((key) => {
                    const count = log.usage?.[key];
                    return count === undefined ? [] : [`${usageLabels[key]} ${count.toLocaleString()}`];
                  })
                  .join(" · ")
              : "저장된 사용량 없음"}
          </p>
          {log.usage && log.status !== "completed" && <small>호출이 끝나기 전까지 받은 수치입니다.</small>}
        </>
      )}
      {log.workspaceReads && <WorkspaceReadDetails reads={log.workspaceReads} />}
      <details>
        <summary>응답 헤더</summary>
        <pre>{log.httpStatus ? JSON.stringify(log.headers, null, 2) : noHttp}</pre>
      </details>
      {!showFailureBody && responseBody}
      <details>
        <summary>{log.status === "completed" ? "최종 답변" : "종료 전까지 받은 답변"}</summary>
        <pre>{log.answer || (log.kind === "catalog" ? "모델 목록 조회" : "수신한 답변 없음")}</pre>
        {log.answerLimited && <small>답변 일부만 기록했습니다.</small>}
      </details>
    </section>
  );
}

function UsageTotals({ rows }: { rows: CallSummary[] }) {
  const calls = rows.filter(row => row.kind !== "catalog" && row.provider !== "mock");
  const reported = calls.filter(row => row.usage);
  const fields = (Object.keys(usageLabels) as (keyof typeof usageLabels)[]).flatMap(key => {
    let sum = 0n;
    let count = 0;
    for (const { usage } of reported) {
      const value = usage?.[key];
      if (value !== undefined) {
        sum += BigInt(value);
        count++;
      }
    }
    return count ? [{ key, sum, count }] : [];
  });
  return (
    <div className="usage-totals">
      {calls.length === 0 ? <p>이 조건에 해당하는 모델 API 호출이 없습니다.</p> : (
        <>
          <p>모델 API 호출 {calls.length}건 중 {reported.length}건에서 사용량을 보고했습니다.</p>
          {fields.length > 0 && (
            <table aria-label="필터 결과 토큰 사용량">
              <thead><tr><th scope="col">항목</th><th scope="col">토큰 합계</th><th scope="col">보고한 호출</th></tr></thead>
              <tbody>
                {fields.map(({ key, sum, count }) => (
                  <tr key={key}>
                    <th scope="row">{usageLabels[key]}</th>
                    <td>{sum.toLocaleString()}</td>
                    <td>{count} / {calls.length}건</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}

const usageListPath = "/api/call-logs?usage=1";
const recordingPath = "/api/settings/call-logs";
const noSession = "unassigned";
const emptyFilters = { session: "", provider: "", model: "", kind: "", status: "" };
export type UsagePosition = MonthlyPosition & { active?: boolean; filters?: typeof emptyFilters };

function restoredFilters(filters: typeof emptyFilters, rows: CallSummary[], currentId?: string) {
  const session = filters.session === currentId || rows.some(row => (row.session ?? noSession) === filters.session);
  const model = rows.some(row => row.model === filters.model && (!filters.provider || row.provider === filters.provider));
  return { ...filters, session: session ? filters.session : "", model: model ? filters.model : "" };
}

function useRecordingSetting(token: string, refreshButton: RefObject<HTMLButtonElement | null>) {
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const checkbox = useRef<HTMLInputElement>(null);
  const resume = useRef(false);
  const pendingWrite = useRef<AbortController>(null);
  useEffect(() => () => pendingWrite.current?.abort(), []);
  const read = useRetryableRead<{ enabled: unknown }>(token, recordingPath, data => {
    if (typeof data?.enabled !== "boolean") throw new Error();
    resume.current = retryButton.current?.matches(":focus") ?? false;
    setEnabled(data.enabled);
  });
  const state = read.state === "ready" && enabled === undefined ? "unconfirmed" : read.state;
  const confirmed = state === "ready" ? enabled : undefined;
  useLayoutEffect(() => {
    if (!resume.current) return;
    resume.current = false;
    if (state === "unconfirmed") retryButton.current?.focus();
    else (checkbox.current ?? refreshButton.current)?.focus();
  }, [state, refreshButton]);
  async function toggle() {
    if (pendingWrite.current || confirmed === undefined) return;
    const next = !confirmed;
    setSaving(true);
    const controller = new AbortController();
    pendingWrite.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await api(token, recordingPath, "PUT", {enabled: next}, controller.signal);
      if ((await response.json())?.enabled !== next) throw new Error();
      setEnabled(next);
    } catch {
      // The server may have committed the change even if its reply was lost.
      resume.current = checkbox.current?.matches(":focus") ?? false;
      setEnabled(undefined);
    } finally {
      clearTimeout(timer);
      pendingWrite.current = null;
      setSaving(false);
    }
  }
  function refresh() {
    if (!pendingWrite.current) read.refresh();
  }
  const retry = state === "unconfirmed" ? refresh : read.retry;
  return {confirmed, saving, toggle, refresh, state, retry, attempt: read.attempt, retryButton, checkbox};
}

type ExportScope = "all" | "filtered";

function useCallExport(token: string, active: boolean, rows: CallSummary[] | undefined, filters: typeof emptyFilters) {
  const request = useRef<AbortController>(null);
  const [pending, setPending] = useState<ExportScope>();
  const [error, setError] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: A download belongs to the visible list and filters at click time.
  useLayoutEffect(() => {
    setPending(undefined);
    setError("");
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [token, active, rows, filters]);

  async function start(scope: ExportScope, selection: CallSummary[]) {
    if (!active || request.current || !selection.length) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(scope);
    setError("");
    try {
      const filtered = scope === "filtered";
      const response = await api(token, "/api/call-logs/export", filtered ? "POST" : "GET",
        filtered ? {ids: selection.map(row => row.id)} : undefined, controller.signal);
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!isCallLogExport(data, selection)) {
        throw new CallSelectionChanged("내려받을 기록과 호출 목록이 일치하지 않습니다. 목록을 새로고침한 뒤 다시 내려받으세요.");
      }
      const prefix = filtered ? "AGS-calls-filtered" : "AGS-calls";
      download(data, `${prefix}-${new Date().toISOString().slice(0, 10)}.json`);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof CallSelectionChanged ? e.message : "호출 로그를 내려받지 못했습니다. 다시 시도해 주세요.");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(undefined);
      }
    }
  }
  return {pending, error, start, cancel: () => request.current?.abort()};
}

export function CallHistory({ token, currentSession, view, providerScope, position, active }: {
  token: string;
  active: boolean;
  currentSession?: Session;
  view: "logs" | "usage";
  providerScope?: ProviderId;
  position: RefObject<UsagePosition>;
}) {
  const [snapshot, setSnapshot] = useState<{rows: CallSummary[]; tag: string | null}>();
  const allRows = snapshot?.rows;
  const rows = providerScope ? allRows?.filter(row => row.provider === providerScope) : allRows;
  const [sessions, setSessions] = useState<Session[]>([]);
  const nameRetry = useRef<HTMLButtonElement>(null);
  const sessionFilter = useRef<HTMLSelectElement>(null);
  const names = useRetryableRead(token, "/api/sessions", data => {
    if (!isSessionList(data)) throw new Error();
    setSessions(data);
    if (nameRetry.current?.matches(":focus")) sessionFilter.current?.focus();
  }, currentSession?.id);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const recording = useRecordingSetting(token, refreshButton);
  const [clearing, setClearing] = useState(false);
  const clearRequest = useRef<AbortController>(null);
  useEffect(() => () => clearRequest.current?.abort(), []);
  const [id, setId] = useState("");
  const [filters, setFilters] = useState(() => providerScope ? emptyFilters : position.current.filters ?? emptyFilters);
  const [expandRecent] = useState(() => view === "usage" && Object.values(filters).some(Boolean));
  // The two pages share filters. Only retain them across dialogs after visiting usage.
  useLayoutEffect(() => {
    if (!providerScope && (view === "usage" || position.current.filters)) position.current.filters = filters;
  }, [position, providerScope, view, filters]);
  const sessionById = new Map<string, Session>();
  if (currentSession) sessionById.set(currentSession.id, currentSession);
  if (names.state === "ready") {
    for (const session of sessions) sessionById.set(session.id, session);
  }
  const sessionIds = new Set<string>();
  if (currentSession) sessionIds.add(currentSession.id);
  for (const row of rows ?? []) sessionIds.add(row.session ?? noSession);
  // A refresh may evict the last call for the selected conversation.
  if (filters.session) sessionIds.add(filters.session);
  const sessionOptions: Record<string, string> = {};
  const labelCounts = new Map<string, number>();
  for (const id of sessionIds) {
    const session = sessionById.get(id);
    const name = id === noSession ? "대화 미지정" :
      session ? [session.title, session.sectionLabel].filter(Boolean).join(" · ") : id;
    sessionOptions[id] = name;
    labelCounts.set(name, (labelCounts.get(name) ?? 0) + 1);
  }
  for (const id of sessionIds) {
    if ((labelCounts.get(sessionOptions[id]) ?? 0) > 1 && id !== noSession) sessionOptions[id] += ` · ${id}`;
    if (id === currentSession?.id) sessionOptions[id] = `현재 대화 · ${sessionOptions[id]}`;
  }
  const modelIds = new Set<string>();
  for (const row of rows ?? []) {
    if (row.model && (!filters.provider || row.provider === filters.provider)) modelIds.add(row.model);
  }
  // Keep the selected ID visible if its last retained call is evicted on refresh.
  if (filters.model) modelIds.add(filters.model);
  const modelOptions = Object.fromEntries([...modelIds].sort().map(model => [model, model]));
  const visibleRows = rows?.filter((row) =>
    (!filters.session || (row.session ?? noSession) === filters.session) &&
    (!filters.provider || row.provider === filters.provider) &&
    (!filters.model || row.model === filters.model) &&
    (!filters.kind || row.kind === filters.kind) &&
    (!filters.status || row.status === filters.status)
  ) ?? [];
  const selected = visibleRows.find((row) => row.id === id) ?? visibleRows[0];
  const selectedId = selected?.id;
  function changeFilter(key: keyof typeof filters, value: string) {
    setId(selectedId ?? "");
    setFilters(current => {
      if (key === "provider" && value && current.model &&
          !rows?.some(row => row.provider === value && row.model === current.model)) {
        return { ...current, provider: value, model: "" };
      }
      return { ...current, [key]: value };
    });
  }
  const [clearProblem, setClearProblem] = useState("");
  const [monthlyRefresh, refreshMonthly] = useState(0);
  const resumeList = useRef(false);
  const [retryingList, setRetryingList] = useState(false);
  const list = useRetryableRead(token, usageListPath, (items, _signal, headers) => {
    if (!isCallSummaryList(items)) throw new Error();
    // Validate restored filters against the first usable response, even after a failed read.
    if (!allRows) setFilters(current => restoredFilters(current, items, currentSession?.id));
    resumeList.current = retryingList && !!refreshButton.current?.matches(":focus");
    setRetryingList(false);
    const tag = headers.get("etag");
    setSnapshot({rows: items, tag: tag && /^"[a-f0-9]{64}"$/.test(tag) ? tag : null});
    setClearProblem("");
  }, currentSession?.id);
  const loading = list.state === "loading" || list.state === "slow";
  useLayoutEffect(() => {
    if (list.state !== "ready" || !resumeList.current) return;
    resumeList.current = false;
    (sessionFilter.current ?? refreshButton.current)?.focus();
  }, [list.state]);
  function reload(keepId = selectedId ?? "") {
    setId(keepId);
    setRetryingList(false);
    list.refresh();
    names.refresh();
    recording.refresh();
    refreshMonthly(previous => previous + 1);
  }
  const file = useCallExport(token, active && view === "logs" && list.state === "ready", allRows, filters);
  const busy = clearing || !!file.pending;
  function exportButton(scope: ExportScope, selection: CallSummary[]) {
    const pending = file.pending === scope;
    const label = scope === "filtered" ? "필터 결과" : "전체";
    return <button type="button" disabled={!pending && (busy || list.state !== "ready" || !selection.length)}
      onClick={() => {
        if (pending) return file.cancel();
        void file.start(scope, selection);
      }}>{label} {pending ? "다운로드 취소" : "JSON 다운로드"}</button>;
  }
  async function clearLogs() {
    if (!snapshot?.tag || busy || clearRequest.current || list.state !== "ready") return;
    const count = snapshot.rows.length;
    if (!window.confirm(`필터와 관계없이 호출 로그 전체 ${count}건과 모든 월의 사용량 집계를 삭제할까요? 대화와 새 호출 기록 설정은 유지됩니다.`)) return;
    const controller = new AbortController();
    clearRequest.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    setClearing(true);
    try {
      const response = await api(token, usageListPath, "DELETE", undefined, controller.signal, snapshot.tag);
      if ((await response.json())?.deleted !== count || controller.signal.aborted) throw new Error();
      position.current.monthly = undefined;
      setFilters(emptyFilters);
      setSnapshot(undefined);
      reload("");
    } catch (e) {
      // The deletion may have committed. Never reuse the previous tag or replay the DELETE.
      setSnapshot(undefined);
      setClearProblem(e instanceof CallSelectionChanged ? e.message : "삭제 결과를 확인하지 못했습니다.");
    } finally {
      clearTimeout(timer);
      clearRequest.current = null;
      setClearing(false);
    }
  }
  const listError = list.state === "failed" ? "호출 목록을 읽지 못했습니다." : list.state === "ready" ? clearProblem : "";
  const listNotice = listError || list.state === "slow" || retryingList ? (
    <div className="call-read-status">
      {listError ? <span role="alert">{listError}</span>
        : <output>{list.state === "slow" ? "호출 목록 확인이 늦어지고 있습니다." : "호출 목록을 다시 읽고 있습니다."}</output>}
      {!!rows?.length && <span>이전 목록을 표시합니다.</span>}
      <button type="button" ref={refreshButton} aria-disabled={list.state === "loading"} onClick={() => {
        if (list.state === "loading") return;
        setRetryingList(true);
        list.refresh();
      }}>{clearProblem ? "호출 목록 다시 확인" : "호출 목록만 다시 불러오기"}</button>
    </div>
  ) : null;
  const initialRead = !listNotice && !rows && <output>목록을 읽는 중…</output>;
  const needsNames = [...sessionIds].some(key => key !== noSession && !sessionById.has(key));
  const showNameRetry = names.state === "failed" || names.state === "slow" ||
    (names.state === "loading" && names.attempt > 0 && !loading);
  const filterBar = (
    <>
      {needsNames && showNameRetry && (
        <div className="call-read-status">
          {names.state === "failed"
            ? <span role="alert">이름을 확인하지 못한 대화는 ID로 표시합니다.</span>
            : <output>{names.state === "slow" ? "대화 이름을 기다리고 있습니다." : "대화 이름을 다시 읽고 있습니다."}</output>}
          <button type="button" ref={nameRetry} aria-disabled={names.state === "loading"} onClick={names.retry}>
            대화 이름 다시 불러오기
          </button>
        </div>
      )}
      <fieldset className="call-log-filters" aria-label="호출 필터">
        <LogFilter selectRef={sessionFilter} label="대화" options={sessionOptions} value={filters.session} change={v => changeFilter("session", v)} />
        {!providerScope && <LogFilter label="공급자" options={providerNames} value={filters.provider} change={(v) => changeFilter("provider", v)} />}
        <LogFilter label="모델 ID" options={modelOptions} value={filters.model} change={v => changeFilter("model", v)} />
        <LogFilter label="호출 종류" options={callKinds} value={filters.kind} change={(v) => changeFilter("kind", v)} />
        <LogFilter label="종료 상태" options={statuses} value={filters.status} change={(v) => changeFilter("status", v)} />
      </fieldset>
      {rows && Object.values(filters).some(Boolean) && (
        <div>
          <output>{rows.length}건 중 {visibleRows.length}건</output>{" "}
          {view === "logs" && exportButton("filtered", visibleRows)}{" "}
          <button type="button" onClick={() => {
            setId(selectedId ?? "");
            setFilters(emptyFilters);
          }}>필터 초기화</button>
        </div>
      )}
    </>
  );
  if (view === "usage" && (clearing || clearProblem)) return clearing ? <output>로그를 비우고 있습니다.</output> : listNotice;
  if (view === "usage") return (
    <div className="call-logs usage-totals usage-page">
      <MonthlyUsage token={token} refreshKey={monthlyRefresh} reload={() => reload()} position={position} />
      <details className="usage-breakdown" open={expandRecent}>
        <summary>최근 100건의 필터별 토큰 사용량</summary>
        <p>조회 월과 관계없이 최근에 보관된 호출 기록 최대 100건에만 필터가 적용됩니다.</p>
        {listNotice ?? initialRead}
        {rows && (rows.length > 0 || list.state === "ready") && <>{filterBar}<UsageTotals rows={visibleRows} /></>}
      </details>
    </div>
  );
  return (
    <div className="call-logs">
      {recording.confirmed === undefined ? (
        <div className="call-read-status">
          {recording.state === "unconfirmed" ? <span role="alert">기록 설정 변경을 확인하지 못했습니다.</span>
            : recording.state === "failed" ? <span role="alert">새 호출 기록 설정을 읽지 못했습니다.</span>
            : <output>{recording.state === "slow" ? "새 호출 기록 설정 확인이 늦어지고 있습니다." : "새 호출 기록 설정을 확인하는 중…"}</output>}
          {(recording.state !== "loading" || recording.attempt > 0) && (
            <button type="button" ref={recording.retryButton} aria-disabled={recording.state === "loading"} onClick={recording.retry}>
              기록 설정 다시 확인
            </button>
          )}
        </div>
      ) : !providerScope && (
        <div className="call-read-status">
          <label className="match-case">
            <input type="checkbox" ref={recording.checkbox} checked={recording.confirmed} aria-disabled={recording.saving}
              onChange={() => void recording.toggle()} />
            새 호출 기록
          </label>
          {recording.saving && <output>변경 중…</output>}
        </div>
      )}
      <small>{providerScope ? `최근 기록 100건 중 ${providerNames[providerScope]} 호출을 표시합니다.` : "최근 종료된 호출 100건을 이 PC에 보관합니다."}</small>
      {providerScope && recording.confirmed === false && <p>새 호출 기록이 꺼져 있습니다. 기록 → 호출 로그에서 켤 수 있습니다.</p>}
      <div className="call-read-status">
        {listNotice ?? <button type="button" ref={refreshButton} disabled={busy || loading} onClick={() => reload()}>
          목록 새로고침
        </button>}
        {!providerScope && <>
          {exportButton("all", allRows ?? [])}
          <button type="button" disabled={busy || list.state !== "ready" || !snapshot?.tag} onClick={() => void clearLogs()}>
            로그 전체 비우기
          </button>
          {clearing && <output>로그를 비우고 있습니다.</output>}
          {list.state === "ready" && snapshot && !snapshot.tag && <small>삭제 범위를 확인할 수 없습니다. 목록을 새로고침하세요.</small>}
        </>}
      </div>
      {file.error && <p role="alert">{file.error}</p>}
      {initialRead}
      {rows && rows.length > 0 && (
        <>
          {filterBar}
          {selectedId ? (
            <label>
              호출 선택
              <select value={selectedId} onChange={(e) => setId(e.target.value)}>
                {visibleRows.map((r) => (
                  <option key={r.id} value={r.id}>
                    {new Date(r.started).toLocaleString()} · {providerNames[r.provider]} {r.model || callKinds[r.kind]} · {statuses[r.status]}
                  </option>
                ))}
              </select>
            </label>
          ) : <p>조건에 맞는 호출이 없습니다.</p>}
        </>
      )}
      {rows?.length === 0 && list.state === "ready" && <p>{providerScope ? "이 공급자의 최근 호출 기록이 없습니다." : "아직 기록된 호출이 없습니다."}</p>}
      {selected && <CallDetail key={selected.id} source={selected} token={token} sessionTitle={selected.session ? sessionById.get(selected.session)?.title : undefined} />}
    </div>
  );
}
