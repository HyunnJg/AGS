import { useEffect, useRef, useState, type Ref } from "react";
import type { PendingWorkflowApproval, WorkflowCall, WorkflowHistoryDetail, WorkflowRecoveryTask, WorkflowRun } from "../../../packages/contracts/src/extensions.ts";
import type { ArrivedReview } from "../../../packages/contracts/src/reviews.ts";
import { mediaTypes, type MediaTask } from "../../../packages/contracts/src/media.ts";
import { isModelSelection } from "../../../packages/contracts/src/providers.ts";
import { createdAt, statusText } from "./MediaHistory.tsx";
import { api } from "./api.ts";
import { useTaskItems } from "./useTaskItems.ts";
import { useRetryableRead } from "./useRetryableRead.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import { prStates, type PrTask } from "../../../packages/contracts/src/pr-review.ts";
import { PrReview } from "./PrReview.tsx";
import { WorkflowPanel } from "./WorkflowPanel.tsx";
import { SavedWorkflowStep, workflowStatusLabels } from "./WorkflowHistoryPanel.tsx";

type OpenReview = (item: ArrivedReview, signal: AbortSignal) => Promise<void>;
type OpenMedia = (item: MediaTask) => void;
type Selection = PendingWorkflowApproval | WorkflowRecoveryTask | PrTask;

export function WorkListButton({token, disabled, open, show, buttonRef}: {
  token:string; disabled:boolean; open:boolean; show:()=>void; buttonRef:Ref<HTMLButtonElement>;
}) {
  const {rows,issue} = useTaskItems(token, !disabled && !open, false);
  const count = rows && !issue ? rows.approvals.length + rows.reviews.length + rows.recoveries.length + (rows.prApprovalCount ?? 0) : 0;
  const warning = issue ? "작업 수를 확인하지 못했습니다. 작업 목록을 열어 확인하세요." : undefined;
  return <button ref={buttonRef} type="button" aria-haspopup="dialog" disabled={disabled} onClick={show}
    aria-label="작업 목록" aria-description={count ? `처리할 작업 ${count}건` : warning} title={warning}>
    <WorkspaceIcon name="tasks" size={18}/>작업 목록
    {(count > 0 || issue) && <span className="task-count" aria-hidden="true">{issue ? "!" : count}</span>}
  </button>;
}

function TaskItems({token, open, openReview, openMedia}: {token: string; open: (item: Selection) => void; openReview: OpenReview; openMedia:OpenMedia}) {
  const {rows,issue,retry} = useTaskItems(token, true, true);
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
  if (issue) return <div className="task-read-status">
    {issue === "failed" ? <span role="alert">작업 목록을 읽지 못했습니다.</span> :
      <output>{issue === "slow" ? "작업 목록 갱신이 늦어지고 있습니다." : "작업 목록을 다시 읽는 중…"}</output>}
    <button type="button" aria-disabled={issue === "retrying"} onClick={retry}>작업 목록 다시 읽기</button>
  </div>;
  if (!rows) return <output>작업 목록을 불러오는 중…</output>;
  const pendingPr=rows.prReviews?.filter(task=>task.requestCount) ?? [];
  const history=rows.prReviews?.filter(task=>!task.requestCount) ?? [];
  const onlyHistory = !!(rows.media?.length || history.length) && !pendingPr.length && !rows.approvals.length && !rows.reviews.length && !rows.recoveries.length;
  return <>{!onlyHistory && <>
    <h3 ref={focusHeading} tabIndex={-1}>승인 대기</h3>
    {!rows.approvals.length && !pendingPr.length ? <p>승인 대기 중인 작업이 없습니다.</p> : <ul className="approval-list">
      {pendingPr.map(task=><li key={task.id}><button type="button" onClick={()=>{navigation.current?.abort();open(task);}}>
        <strong>Codex 권한 요청 {task.requestCount}건 · {task.url.replace("https://github.com/","")}</strong>
        <span>{task.label} · {task.head.slice(0,10)} · {task.attemptNumber}차</span>
      </button></li>)}
      {rows.approvals.map(row =>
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
    {!!history.length && <>
      <h3 ref={onlyHistory ? focusHeading : undefined} tabIndex={-1}>Codex PR 검토</h3>
      <ul className="approval-list" aria-label="Codex PR 검토">{history.map(task=>
        <li key={task.id}><button type="button" onClick={()=>{navigation.current?.abort();open(task);}}>
          <strong>{prStates[task.status]} · {task.url.replace("https://github.com/","")} · {task.head.slice(0,10)}</strong>
          <span>{task.label} · {task.attemptNumber}차 · {new Date(task.created).toLocaleString()}</span>
          <small>기준 {task.base.slice(0,10)} · 변경분 {task.digest.slice(0,10)}</small>
        </button></li>)}</ul>
    </>}
    {!!rows.media?.length && <>
      <h3 ref={onlyHistory && !history.length ? focusHeading : undefined} tabIndex={-1}>이미지·영상 생성</h3>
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

function validCall(item: WorkflowRecoveryTask, call: WorkflowCall) {
  if (!Number.isSafeInteger(call?.index) || call.index < 0 || call.index > item.index ||
    typeof call.stepId !== "string" || !call.stepId || !Number.isSafeInteger(call.approvedAt) ||
    (call.logId !== undefined && (typeof call.logId !== "string" || !/^[a-f0-9-]{36}$/.test(call.logId)))) return false;
  if (call.index < item.index) return call.status === "completed";
  // A paused step was never approved. A provider timeout is recorded as a failed run.
  if (call.stepId !== item.stepId || item.status === "paused") return false;
  return call.status === item.status || (item.status === "failed" && call.status === "timeout");
}

function validRecovery(item: WorkflowRecoveryTask, detail: WorkflowHistoryDetail) {
  const {run, trace, canRestore} = detail;
  if (run?.id !== item.runId || run.index !== item.index || run.status !== item.status ||
    typeof canRestore !== "boolean" || typeof run.text !== "string" || !run.text.trim() ||
    !isModelSelection(run.target) || typeof run.destination !== "string" ||
    (run.error !== undefined && typeof run.error !== "string")) return false;
  // Older attempts may predate the approval journal.
  return trace === undefined || (typeof trace?.taskId === "string" && /^[a-f0-9-]{36}$/.test(trace.taskId) &&
    Array.isArray(trace.calls) && trace.calls.every(call => validCall(item, call)));
}

const unknownRestore = "복원 결과를 확인하지 못했습니다. 작업 목록에서 승인 대기를 확인하세요.";

function matchesRestoredStep(saved: WorkflowRun, next: WorkflowRun) {
  return typeof next?.id === "string" && /^[a-f0-9-]{36}$/.test(next.id) && next.id !== saved.id &&
    next.status === "awaiting" && next.index === saved.index && next.text === saved.text &&
    next.destination === saved.destination && isModelSelection(next.target) &&
    next.target.provider === saved.target?.provider && next.target.model === saved.target.model;
}

function RecoveryStep({token,item,onRestored}:{token:string; item:WorkflowRecoveryTask; onRestored:(id:string)=>void}) {
  const [detail,setDetail] = useState<WorkflowHistoryDetail>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const [focusDetail, setFocusDetail] = useState(false);
  const {state, retry, attempt, refresh} = useRetryableRead<WorkflowHistoryDetail>(
    token, `${item.workflowPath}/history/${item.runId}`, data => {
      if (!validRecovery(item, data)) throw new Error();
      setFocusDetail(button.current?.matches(":focus") ?? false);
      setDetail(data);
    });
  async function restore() {
    if (busy || !detail?.canRestore) return;
    setBusy(true); setError("");
    try {
      const response = await api(token,item.workflowPath + "/restore","POST",{approved:true,run:item.runId});
      const run:WorkflowRun = await response.json();
      if (!matchesRestoredStep(detail.run, run)) throw new Error(unknownRestore);
      onRestored(run.id);
    } catch (e) {
      setError(e instanceof Error && !(e instanceof SyntaxError || e instanceof TypeError) ? e.message : unknownRestore);
      setDetail(undefined);
      // The server may have created a new attempt. Only re-read the original record.
      refresh();
    } finally { setBusy(false); }
  }
  return <>
    {detail ? <SavedWorkflowStep token={token} detail={detail} stepCount={item.stepCount} disabled={busy}
      headingRef={focusDetail ? focusHeading : null} restore={() => void restore()}>
      <p>마지막 기록 {new Date(item.updated).toLocaleString()} · {item.stepId}</p>
      {!detail.canRestore && <p>이 단계는 더 이상 복원할 수 없습니다. 작업 목록에서 현재 단계를 확인하세요.</p>}
    </SavedWorkflowStep> : <div className="task-read-status">
      {state === "failed" ? <span role="alert">저장된 단계를 읽지 못했습니다. 계속되면 작업 목록에서 다시 선택하세요.</span> :
        <output>{state === "slow" ? "저장된 단계 조회가 늦어지고 있습니다." : "저장된 단계를 불러오는 중…"}</output>}
      {(state !== "loading" || attempt > 0) && <button type="button" ref={button} aria-disabled={state === "loading"}
        onClick={retry}>저장된 단계 다시 읽기</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </>;
}

function focusHeading(element: HTMLHeadingElement | null) { element?.focus(); }

export function WorkList({token, close, openReview, openMedia, returnToChat}: {token: string; close: () => void; openReview: OpenReview; openMedia:OpenMedia; returnToChat:(task:PrTask)=>boolean}) {
  const [selected, setSelected] = useState<Selection>();
  if(selected && "link" in selected) return <ChatDialog title="Codex PR 검토" close={close} className="web-workspace comparing">
    <PrReview token={token} url={selected.url} label={selected.label} runId={selected.id} returnToChat={returnToChat}
      path={`/api/projects/${selected.project}/sections/${selected.section}/web-links/${selected.link}/codex`}
      back={()=>setSelected(undefined)}/>
  </ChatDialog>;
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
