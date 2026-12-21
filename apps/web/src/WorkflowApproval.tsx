import { useEffect, useRef, useState } from "react";
import type { PendingWorkflowApproval, WorkflowHistoryDetail, WorkflowRun } from "../../../packages/contracts/src/extensions.ts";
import { isModelSelection, providerNames } from "../../../packages/contracts/src/providers.ts";
import { api } from "./api.ts";
import { SavedWorkflowStep, workflowStatusLabels } from "./WorkflowHistoryPanel.tsx";
import { useRetryableRead } from "./useRetryableRead.ts";
import { validTaskRecord } from "./workflowRecord.ts";

export function sameStep(saved: WorkflowRun, next: WorkflowRun) {
  return next.index === saved.index && next.text === saved.text &&
    next.destination === saved.destination && isModelSelection(next.target) &&
    next.target.provider === saved.target?.provider && next.target.model === saved.target.model;
}

async function readStep(token:string, item:PendingWorkflowApproval, expected:WorkflowRun | undefined, signal:AbortSignal) {
  const {workflowPath, runId, index} = item;
  async function read(path:string) {
    const response = await api(token,path,"GET",undefined,signal);
    return response.json();
  }
  // A restored step was checked against its original record. Direct entries need their own baseline.
  const saved:WorkflowRun = expected ?? (await read(workflowPath + "/history/" + runId)).run;
  const {run,models} = await read(workflowPath);
  if (run === null) return null;
  if (typeof run?.id !== "string" || !/^[a-f0-9-]{36}$/.test(run.id) || !Number.isSafeInteger(run.index) ||
    run.index < 0 || typeof run.status !== "string" || !Object.hasOwn(workflowStatusLabels,run.status))
    throw new Error();
  if (run.id !== runId || run.index !== index || run.status !== "awaiting") return null;
  if (saved?.id !== runId || saved.status !== "awaiting" || saved.index !== index ||
    typeof saved.text !== "string" || !saved.text.trim() || typeof saved.destination !== "string" ||
    !isModelSelection(saved.target) || !sameStep(saved,run) || !Array.isArray(models) ||
    !models.some(m => isModelSelection(m) && m.provider === saved.target?.provider && m.model === saved.target.model))
    throw new Error();
  return saved;
}

function focusHeading(heading: HTMLHeadingElement | null) { heading?.focus(); }

type ApprovalError = {kind:"unknown"} | {kind:"rejected"; message:string};

export function ApprovalRecord({token,item,expected,show}:{
  token:string; item:PendingWorkflowApproval; expected:WorkflowRun | "completed"; show?:()=>void;
}) {
  const open = !show;
  const [detail,setDetail] = useState<WorkflowHistoryDetail>();
  const button = useRef<HTMLButtonElement>(null);
  const [focus,setFocus] = useState(false);
  const {state,refresh} = useRetryableRead<WorkflowHistoryDetail>(
    token, open ? `${item.workflowPath}/history/${item.runId}` : null, data => {
      const run = data.run;
      if (!validTaskRecord(item,data) || !data.trace || typeof run.status !== "string" || !Object.hasOwn(workflowStatusLabels,run.status)) throw new Error();
      if (expected === "completed") {
        if (run.status !== "completed" || data.canRestore || data.trace.calls.at(-1)?.index !== item.index) throw new Error();
      } else {
        // A later step has different text, but must still belong to this attempt and target.
        if (run.target?.provider !== expected.target?.provider || run.target?.model !== expected.target?.model ||
          run.destination !== expected.destination || (run.index === item.index && run.text !== expected.text)) throw new Error();
        // A running receipt is only issued after the server saves the approval.
        if (expected.status === "running" && !data.trace.calls.some(call => call.index === item.index)) throw new Error();
      }
      setFocus(button.current?.matches(":focus") ?? false);
      setDetail(data);
    });
  return <>
    <div className="task-read-status">
      {open && (state === "failed" ? <span role="alert">실행 기록을 확인하지 못했습니다.</span> :
        state !== "ready" && <output>{state === "slow" ? "실행 기록 조회가 늦어지고 있습니다." : "실행 기록을 읽는 중…"}</output>)}
      <button type="button" ref={button} aria-disabled={open && state === "loading"}
        onClick={() => { if (show) show(); else if (state !== "loading") refresh(); }}>
        {open ? "실행 기록 다시 읽기" : "이 실행 기록 확인"}
      </button>
    </div>
    {state === "ready" && detail && <SavedWorkflowStep token={token} detail={detail} stepCount={item.stepCount}
      headingRef={focus ? focusHeading : null}>
      {detail.run.index > item.index && detail.run.status !== "completed" &&
        <p>확인하던 {item.index + 1}단계는 완료됐습니다. 아래는 {detail.run.index + 1}단계의 기록입니다.</p>}
      {!detail.trace?.calls.some(call => call.index === item.index) && <p>이 단계의 승인 기록이 없습니다. 작업 목록에서 현재 단계를 확인하세요.</p>}
      <p>승인 기록만으로 공급자 접수나 과금 여부를 확인할 수 없습니다.</p>
    </SavedWorkflowStep>}
  </>;
}

export function WorkflowApproval({token,item,restored,onApproved}:{
  token:string; item:PendingWorkflowApproval; restored?:WorkflowRun; onApproved:(receipt:WorkflowRun)=>void;
}) {
  const [run,setRun] = useState<WorkflowRun | null>();
  const [issue,setIssue] = useState<"failed" | "slow" | "retrying">();
  const [error,setError] = useState<ApprovalError>();
  const [busy,setBusy] = useState(false);
  const [focus,setFocus] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const expected = useRef(restored);
  const restart = useRef<() => void>(null);
  const [recordSource,setRecordSource] = useState<WorkflowRun>();
  const [showRecord,setShowRecord] = useState(false);
  useEffect(() => {
    if (busy || showRecord) return;
    let timer:number;
    let active:AbortController;
    function cancel() {
      clearTimeout(timer);
      active.abort();
    }
    async function refresh() {
      const controller = new AbortController();
      active = controller;
      timer = window.setTimeout(() => setIssue("slow"), 10_000);
      let delay = 3000;
      try {
        const next = await readStep(token,item,expected.current,controller.signal);
        if (controller.signal.aborted) return;
        if (next) expected.current = next;
        else setRecordSource(expected.current);
        setFocus(button.current?.matches(":focus") ?? false);
        setRun(next);
        setIssue(undefined);
        delay = next ? 600 : 0;
      } catch {
        if (!controller.signal.aborted) setIssue("failed");
      } finally {
        if (!controller.signal.aborted) {
          clearTimeout(timer);
          if (delay) timer = window.setTimeout(refresh,delay);
        }
      }
    }
    restart.current = () => {
      cancel();
      setIssue("retrying");
      void refresh();
    };
    void refresh();
    return () => { cancel(); restart.current = null; };
  }, [token,item,busy,showRecord]);

  async function approve() {
    if (!run || issue || busy || error?.kind === "unknown") return;
    setBusy(true); setError(undefined); setRecordSource(undefined);
    try {
      const response = await api(token,item.workflowPath + "/invoke","POST",{approved:true,run:item.runId,step:item.stepId});
      const receipt:WorkflowRun = await response.json();
      if (receipt?.id === run.id && receipt.status === "running" && sameStep(run,receipt)) {
        onApproved(receipt);
        return;
      }
      setError({kind:"unknown"});
    } catch (e) {
      setError(e instanceof Error && !(e instanceof SyntaxError || e instanceof TypeError)
        ? {kind:"rejected", message:e.message} : {kind:"unknown"});
    }
    setRecordSource(run);
    setRun(undefined);
    setBusy(false);
  }
  return <>
    {showRecord ? null : issue ? <div className="task-read-status">
      {issue === "failed" ? <span role="alert">승인할 문구와 전송 대상을 확인하지 못했습니다.</span> :
        <output>{issue === "slow" ? "승인 단계 확인이 늦어지고 있습니다." : "승인 단계를 확인하는 중…"}</output>}
      <button type="button" ref={button} aria-disabled={issue === "retrying"}
        onClick={() => { if (issue !== "retrying") restart.current?.(); }}>승인 단계 다시 확인</button>
    </div> : run === undefined ? <output>승인 단계를 확인하는 중…</output> :
      run === null ? <output>이 단계는 더 이상 승인 대기 중이 아닙니다.</output> :
      error?.kind === "unknown" ? null : <section aria-label="실행 상태">
        <output>{workflowStatusLabels.awaiting} · {item.index + 1} / {item.stepCount}단계</output>
        {run.target && <p>전송 대상 · {providerNames[run.target.provider]} {run.target.model} {run.destination}</p>}
        <h4 ref={focus ? focusHeading : null} tabIndex={-1}>이번에 보낼 문구</h4><pre>{run.text}</pre>
        <button type="button" disabled={busy} onClick={() => void approve()}>이 문구로 한 번 호출</button>
      </section>}
    {error?.kind === "rejected" && <p role="alert">{error.message}</p>}
    {!showRecord && error?.kind === "unknown" && <p role="alert">호출 결과를 확인하지 못했습니다. 다시 보내기 전에 이 실행 기록을 확인하세요.</p>}
    {recordSource && <ApprovalRecord token={token} item={item} expected={recordSource}
      show={showRecord ? undefined : () => setShowRecord(true)}/>}
  </>;
}
