import { useEffect, useState, type ReactNode, type Ref } from "react";
import type { WorkflowHistoryDetail, WorkflowHistoryItem, WorkflowPreview, WorkflowRun } from "../../../packages/contracts/src/extensions.ts";
import { providerNames } from "../../../packages/contracts/src/providers.ts";
import { api } from "./api.ts";
import { CopyText } from "./CopyText.tsx";
import { WorkspaceLog } from "./WorkspaceModelAction.tsx";

export const workflowStatusLabels:Record<WorkflowRun["status"],string> = {
  awaiting:"전송 승인 대기", running:"모델 응답 대기", completed:"완료", cancelled:"중단됨",
  timeout:"시간 초과", failed:"실패", paused:"승인 전 서버 종료", interrupted:"전송 결과 미확인",
};

export function WorkflowResult({run,saved=false}:{run:WorkflowRun; saved?:boolean}) {
  const Heading = saved ? "h5" : "h4";
  return <>
    <div className="workflow-result-heading">
      <Heading>{saved ? "저장된 결과" : "처리 결과"}</Heading>
      <CopyText key={run.id} label="결과 복사" text={run.text}/>
    </div>
    <pre className="workflow-result-text">{run.text}</pre>
  </>;
}

export function SavedWorkflowStep({token,detail,stepCount,children,disabled,restore,headingRef}:{
  token:string; detail:WorkflowHistoryDetail; stepCount:number; children?:ReactNode; disabled?:boolean; restore?:()=>void;
  headingRef?:Ref<HTMLHeadingElement>;
}) {
  const {run,trace} = detail;
  return <section aria-label="실행 상세">
    <h4 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{workflowStatusLabels[run.status]} · {Math.min(run.index+1,stepCount)} / {stepCount}단계</h4>
    {children}
    {run.target && <p>전송 대상 · {providerNames[run.target.provider]} {run.target.model} {run.destination}</p>}
    {run.error && <p>{run.error}</p>}
    {run.status === "interrupted" && <p>서버가 응답을 기록하기 전에 종료됐습니다. 공급자에서 이전 요청을 처리했을 수 있습니다.</p>}
    {run.status === "completed" ? <WorkflowResult run={run} saved/> : <><h5>단계 문구</h5><pre>{run.text}</pre></>}
    {detail.canRestore && restore && <button type="button" disabled={disabled} onClick={restore}>이 단계의 승인 화면 복원</button>}
    {trace && <section className="workflow-trace" aria-label="승인과 모델 호출">
      <h5>승인과 모델 호출 · {trace.calls.length}건</h5>
      {trace.calls.map(call => <div key={call.stepId}>
        <strong data-status={call.status}>{call.index + 1}단계 · {call.stepId} · {workflowStatusLabels[call.status]}</strong>
        <small>{new Date(call.approvedAt).toLocaleString()} 승인</small>
        {call.logId ? <WorkspaceLog token={token} id={call.logId} label={call.stepId + " 호출 로그"}/> :
          call.status !== "running" && <small>연결된 호출 로그 없음</small>}
      </div>)}
      <details><summary>작업·시도 ID</summary>
        <small>작업 {trace.taskId}</small><small>시도 {run.id}</small>
      </details>
    </section>}
  </section>;
}

export function WorkflowHistoryPanel({token,path,workflow,current,busy,restore}:{
  token:string; path:string; workflow:WorkflowPreview["workflow"]; current:WorkflowRun | null; busy:boolean;
  restore:(id:string)=>Promise<void>;
}) {
  const [open,setOpen] = useState(false);
  const [rows,setRows] = useState<WorkflowHistoryItem[]>([]);
  const [selected,setSelected] = useState("");
  const [detail,setDetail] = useState<WorkflowHistoryDetail>();
  const [error,setError] = useState("");
  const [loadedView,setLoadedView] = useState("");
  const view = [selected,current?.id,current?.status,current?.index].join("/");
  const loading = loadedView !== view;
  const active = current?.status === "awaiting" || current?.status === "running";
  const historyPath = path + "/history";
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const {signal} = controller;
    async function load() {
      setError(""); setDetail(undefined);
      try {
        const list:WorkflowHistoryItem[] = await (await api(token,historyPath,"GET",undefined,signal)).json();
        if (signal.aborted) return;
        setRows(list);
        if (selected && list.some(row => row.id === selected)) {
          const data = await (await api(token,historyPath + "/" + selected,"GET",undefined,signal)).json();
          if (!signal.aborted) setDetail(data);
        } else if (selected) setSelected("");
      } catch (e) {
        if (!signal.aborted) setError(e instanceof Error ? e.message : "실행 이력을 읽지 못했습니다.");
      } finally { if (!signal.aborted) setLoadedView(view); }
    }
    void load();
    return () => controller.abort();
  },[open,historyPath,token,selected,view]);
  const row = rows.find(item => item.id === selected);
  const previous = row?.parent && rows.find(item => item.id === row.parent);
  const next = rows.find(item => item.parent === selected);
  return <section aria-label="실행 이력">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "실행 이력 닫기" : "실행 이력 열기"}</button>
    {open && <>
      {rows.length > 0 ? <label>저장된 실행<select value={selected} onChange={e => setSelected(e.target.value)}>
        <option value="">실행 선택</option>
        {rows.map(row => <option key={row.id} value={row.id}>
          {new Date(row.started).toLocaleString()} · {workflowStatusLabels[row.status]} · {Math.min(row.index + 1,workflow.steps.length)}단계
          {row.taskId && " · 작업 " + row.taskId.slice(0,8)}{row.parent && " · 재시도"}
        </option>)}
      </select></label> : !loading && !error && <p>저장된 실행이 없습니다.</p>}
      {detail && detail.run.id === selected && <SavedWorkflowStep key={selected} token={token} detail={detail} stepCount={workflow.steps.length}
        disabled={active || busy || loading} restore={() => void restore(detail.run.id)}>
        {row && <p>시작 {new Date(row.started).toLocaleString()} · 마지막 기록 {new Date(row.updated).toLocaleString()}</p>}
        {previous && <button type="button" onClick={() => setSelected(previous.id)}>이전 시도 보기</button>}
        {next && <button type="button" onClick={() => setSelected(next.id)}>다음 시도 보기</button>}
      </SavedWorkflowStep>}
      {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}
