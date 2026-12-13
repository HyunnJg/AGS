import { useEffect, useRef, useState, type Ref } from "react";
import type { PendingWorkflowApproval, WorkflowHistoryDetail, WorkflowRecoveryTask, WorkflowRun } from "../../../packages/contracts/src/extensions.ts";
import type { ArrivedReview } from "../../../packages/contracts/src/reviews.ts";
import { mediaTypes, type MediaTask } from "../../../packages/contracts/src/media.ts";
import { createdAt, statusText } from "./MediaHistory.tsx";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { WorkflowPanel } from "./WorkflowPanel.tsx";
import { SavedWorkflowStep, workflowStatusLabels } from "./WorkflowHistoryPanel.tsx";

type OpenReview = (item: ArrivedReview, signal: AbortSignal) => Promise<void>;
type OpenMedia = (item: MediaTask) => void;
type Selection = PendingWorkflowApproval | WorkflowRecoveryTask;

function useTaskItems(token: string, active: boolean, expanded: boolean) {
  const [rows, setRows] = useState<{approvals:PendingWorkflowApproval[]; reviews:ArrivedReview[]; recoveries:WorkflowRecoveryTask[]; media?:MediaTask[]}>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let pending = false;
    async function refresh() {
      clearTimeout(timer);
      if (document.hidden || pending) return;
      pending = true;
      try {
        const response = await api(token, expanded ? "/api/tasks?include=media" : "/api/tasks", "GET", undefined, controller.signal);
        const next = await response.json();
        if (!controller.signal.aborted) { setRows(next); setError(""); }
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "작업 목록을 읽지 못했습니다.");
      } finally {
        pending = false;
        if (!controller.signal.aborted && !document.hidden) timer = setTimeout(refresh, expanded ? 2000 : 5000);
      }
    }
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort(); clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, active, expanded]);
  return {rows,error};
}

export function WorkListButton({token, disabled, open, show, buttonRef}: {
  token:string; disabled:boolean; open:boolean; show:()=>void; buttonRef:Ref<HTMLButtonElement>;
}) {
  const {rows,error} = useTaskItems(token, !disabled && !open, false);
  const count = rows && !error ? rows.approvals.length + rows.reviews.length + rows.recoveries.length : 0;
  return <button ref={buttonRef} type="button" aria-haspopup="dialog" disabled={disabled} onClick={show}
    aria-label="작업 목록" aria-description={count ? `처리할 작업 ${count}건` : undefined}><span aria-hidden="true">📋</span>작업 목록
    {count > 0 && <span className="task-count" aria-hidden="true">{count}</span>}
  </button>;
}

function TaskItems({token, open, openReview, openMedia}: {token: string; open: (item: Selection) => void; openReview: OpenReview; openMedia:OpenMedia}) {
  const {rows,error} = useTaskItems(token, true, true);
  const [openError, setOpenError] = useState("");
  const navigation = useRef<AbortController | null>(null);
  useEffect(() => () => navigation.current?.abort(), []);
  async function selectReview(item: ArrivedReview) {
    navigation.current?.abort();
    const controller = new AbortController();
    navigation.current = controller;
    setOpenError("");
    try { await openReview(item, controller.signal); }
    catch (e) { if (!controller.signal.aborted) setOpenError(e instanceof Error ? e.message : "요청 대화를 열지 못했습니다."); }
  }
  if (error) return <p role="alert">{error}</p>;
  if (!rows) return <output>작업 목록을 불러오는 중…</output>;
  const onlyMedia = !!rows.media?.length && !rows.approvals.length && !rows.reviews.length && !rows.recoveries.length;
  return <>{!onlyMedia && <>
    <h3 ref={focusHeading} tabIndex={-1}>승인 대기</h3>
    {!rows.approvals.length ? <p>승인 대기 중인 작업이 없습니다.</p> : <ul className="approval-list">{rows.approvals.map(row =>
    <li key={row.runId + "/" + row.stepId}><button type="button" onClick={() => open(row)}>
      <strong>{row.title}</strong><span>{row.index + 1} / {row.stepCount}단계 · {row.stepId}</span>
    </button></li>
  )}</ul>}
    <h3>도착한 독립 검토</h3>
    {rows.reviews.length ? <ul className="approval-list" aria-label="도착한 독립 검토">{rows.reviews.map(item =>
      <li key={item.id}><button type="button" onClick={() => void selectReview(item)}>
        <strong>{item.title}</strong><span>{item.sessionTitle}</span>
      </button></li>
    )}</ul> : <p>새로 확인할 검토 결과가 없습니다.</p>}
    {openError && <p role="alert">{openError}</p>}
    <h3>복구할 단계</h3>
    {rows.recoveries.length ? <ul className="approval-list" aria-label="복구할 단계">{rows.recoveries.map(item =>
      <li key={item.runId}><button type="button" onClick={() => open(item)}>
        <strong>{item.title}</strong><span>{workflowStatusLabels[item.status]} · {item.index + 1} / {item.stepCount}단계 · {item.stepId}</span>
        <small>{new Date(item.updated).toLocaleString()}</small>
      </button></li>
    )}</ul> : <p>복구할 단계가 없습니다.</p>}
    </>}
    {!!rows.media?.length && <>
      <h3 ref={onlyMedia ? focusHeading : undefined} tabIndex={-1}>이미지·영상 생성</h3>
      <small>종류별 최근 5건 · 원래 작업실에서 열기</small>
      <ul className="approval-list media-tasks" aria-label="이미지·영상 생성">{rows.media.map(item=>
        <li key={item.kind+item.id}><button type="button" onClick={()=>{navigation.current?.abort(); openMedia(item);}}>
          <span data-state={item.status}>{mediaTypes[item.kind].label} · {statusText[item.status]}</span>
          <strong>{item.title}</strong><small>{createdAt(item)}</small>
        </button></li>
      )}</ul>
    </>}
  </>;
}

function RecoveryStep({token,item,onRestored}:{token:string; item:WorkflowRecoveryTask; onRestored:(id:string)=>void}) {
  const [detail,setDetail] = useState<WorkflowHistoryDetail>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await api(token,item.workflowPath + "/history/" + item.runId,"GET",undefined,controller.signal);
        const data:WorkflowHistoryDetail = await response.json();
        if (!controller.signal.aborted) setDetail(data);
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "저장된 단계를 열지 못했습니다.");
      }
    }
    void load();
    return () => controller.abort();
  },[token,item,busy]);
  async function restore() {
    setBusy(true); setError("");
    try {
      const response = await api(token,item.workflowPath + "/restore","POST",{approved:true,run:item.runId});
      const run:WorkflowRun = await response.json();
      onRestored(run.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "승인 화면을 복원하지 못했습니다.");
      setDetail(undefined);
    } finally { setBusy(false); }
  }
  return <>
    {detail ? <SavedWorkflowStep detail={detail} stepCount={item.stepCount} disabled={busy} restore={() => void restore()}>
      <p>마지막 기록 {new Date(item.updated).toLocaleString()} · {item.stepId}</p>
      {!detail.canRestore && <p>이 단계는 더 이상 복원할 수 없습니다. 작업 목록에서 현재 단계를 확인하세요.</p>}
    </SavedWorkflowStep> : !error && <output>저장된 단계를 불러오는 중…</output>}
    {error && <p role="alert">{error}</p>}
  </>;
}

function focusHeading(element: HTMLHeadingElement | null) { element?.focus(); }

export function WorkList({token, close, openReview, openMedia}: {token: string; close: () => void; openReview: OpenReview; openMedia:OpenMedia}) {
  const [selected, setSelected] = useState<Selection>();
  return <ChatDialog title="작업 목록" close={close} className="work-list">
    {selected ? <>
      <h3 key={selected.runId} ref={focusHeading} tabIndex={-1}>{selected.title}</h3>
      <button type="button" onClick={() => setSelected(undefined)}>작업 목록으로</button>
      {"status" in selected ? <RecoveryStep key={selected.runId} token={token} item={selected}
        onRestored={runId => setSelected(current => current === selected ? {
          title:selected.title,workflowPath:selected.workflowPath,stepId:selected.stepId,index:selected.index,stepCount:selected.stepCount,runId
        } : current)}/> :
        <WorkflowPanel key={selected.runId + "/" + selected.stepId} token={token} path={selected.workflowPath}
          approval={selected} onApproved={() => setSelected(current => current === selected ? undefined : current)}/>}
    </> : <TaskItems token={token} open={setSelected} openReview={openReview} openMedia={openMedia}/>}
  </ChatDialog>;
}
