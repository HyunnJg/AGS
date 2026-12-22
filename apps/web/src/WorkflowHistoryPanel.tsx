import { useRef, useState, type ReactNode, type Ref } from "react";
import type { WorkflowHistoryDetail, WorkflowHistoryItem, WorkflowPath, WorkflowPreview, WorkflowRun } from "../../../packages/contracts/src/extensions.ts";
import { providerNames } from "../../../packages/contracts/src/providers.ts";
import { useRetryableRead } from "./useRetryableRead.ts";
import { validHistoryDetail, validHistoryRow } from "./workflowRecord.ts";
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
        {call.logId ? <WorkspaceLog token={token} kind="workflow" id={call.logId} label={call.stepId + " 호출 로그"}/> :
          call.status !== "running" && <small>연결된 호출 로그 없음</small>}
      </div>)}
      <details><summary>작업·시도 ID</summary>
        <small>작업 {trace.taskId}</small><small>시도 {run.id}</small>
      </details>
    </section>}
  </section>;
}

type HistoryProps = {
  token:string; path:WorkflowPath; workflow:WorkflowPreview["workflow"];
  disabled:boolean; restore:(id:string)=>Promise<void>; select:(id:string)=>void;
};

function ReadStatus({label,read,button,refresh}:{
  label:string; read:ReturnType<typeof useRetryableRead>; button:Ref<HTMLButtonElement>; refresh?:()=>void;
}) {
  const loading = read.state === "loading";
  return <div className="task-read-status">
    {read.state === "failed" ? <span role="alert">{label} 조회에 실패했습니다.</span> :
      <output>{label} {loading ? "불러오는 중…" : "조회가 늦어지고 있습니다."}</output>}
    {(!loading || read.attempt > 0) && <button type="button" ref={button} aria-disabled={loading}
      onClick={read.retry}>{label} 다시 읽기</button>}
    {read.state === "failed" && refresh && <button type="button" onClick={refresh}>목록 새로고침</button>}
  </div>;
}

function focusElement(element:HTMLElement | null) { element?.focus(); }

function HistoryDetail({token,path,workflow,disabled,restore,select,row,rows,refresh}: HistoryProps & {
  row:WorkflowHistoryItem; rows:WorkflowHistoryItem[]; refresh:()=>void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [focus,setFocus] = useState(false);
  const [detail,setDetail] = useState<WorkflowHistoryDetail>();
  const previous = rows.find(item => item.id === row.parent);
  const next = rows.find(item => item.parent === row.id);
  const read = useRetryableRead<WorkflowHistoryDetail>(token,`${path}/history/${row.id}`,data => {
    if (!validHistoryDetail(row,workflow,data) || (data.canRestore && next)) throw new Error();
    setFocus(button.current?.matches(":focus") ?? false);
    setDetail(data);
  });
  if (!detail) return <ReadStatus label="실행 상세" read={read} button={button} refresh={refresh}/>;
  return <SavedWorkflowStep token={token} detail={detail} stepCount={workflow.steps.length}
    disabled={disabled} restore={() => void restore(row.id)} headingRef={focus ? focusElement : null}>
    <p className="workflow-result-stamp">
      <span>시도 {row.id.slice(0,8)}</span>
      <time dateTime={new Date(row.started).toISOString()}>시작 {new Date(row.started).toLocaleString()}</time>
      <time dateTime={new Date(row.updated).toISOString()}>마지막 기록 {new Date(row.updated).toLocaleString()}</time>
    </p>
    {previous && <button type="button" onClick={() => select(previous.id)}>이전 시도 보기</button>}
    {next && <button type="button" onClick={() => select(next.id)}>다음 시도 보기</button>}
  </SavedWorkflowStep>;
}

function HistoryList({selected,...props}:HistoryProps & {selected:string}) {
  const {token,path,workflow,select} = props;
  const button = useRef<HTMLButtonElement>(null);
  const [focus,setFocus] = useState(false);
  const [rows,setRows] = useState<WorkflowHistoryItem[]>([]);
  const read = useRetryableRead<WorkflowHistoryItem[]>(token,`${path}/history`,list => {
    if (!Array.isArray(list) || list.length > 100 ||
      !list.every(item => validHistoryRow(item,workflow) && typeof item.status === "string" && Object.hasOwn(workflowStatusLabels,item.status)) ||
      new Set(list.map(item => item.id)).size !== list.length) throw new Error();
    setFocus(button.current?.matches(":focus") ?? false);
    setRows(list);
  });
  if (read.state !== "ready") return <ReadStatus label="실행 이력" read={read} button={button}/>;
  const row = rows.find(item => item.id === selected);
  return <>
    {selected && !row && <output>선택한 시도가 목록에 없습니다.</output>}
    {!rows.length ? <p>저장된 실행이 없습니다.</p> :
    <label>저장된 실행<select value={row?.id ?? ""} onChange={e => select(e.target.value)} ref={focus ? focusElement : undefined}>
      <option value="">실행 선택</option>
      {rows.map(item => <option key={item.id} value={item.id}>
        시도 {item.id.slice(0,8)} · {workflowStatusLabels[item.status]} · {Math.min(item.index+1,workflow.steps.length)}단계 · {new Date(item.started).toLocaleString()}
        {item.taskId && " · 작업 " + item.taskId.slice(0,8)}{item.parent && " · 재시도"}
      </option>)}
    </select></label>}
    {row && <HistoryDetail key={row.id} {...props} rows={rows} row={row} refresh={read.refresh}/>}
  </>;
}

export function WorkflowHistoryPanel({token,path,workflow,current,busy,restore}:{
  token:string; path:WorkflowPath; workflow:WorkflowPreview["workflow"]; current:WorkflowRun | null; busy:boolean;
  restore:(id:string)=>Promise<void>;
}) {
  const [open,setOpen] = useState(false);
  const [selected,setSelected] = useState("");
  const view = [current?.id,current?.status,current?.index].join("/");
  const active = current?.status === "awaiting" || current?.status === "running";
  return <section aria-label="실행 이력" className="workflow-history">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "실행 이력 닫기" : "실행 이력 열기"}</button>
    {open && <HistoryList key={view} token={token} path={path} workflow={workflow}
      selected={selected} select={setSelected} disabled={active || busy} restore={restore}/>}
  </section>;
}
