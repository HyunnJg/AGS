import { useEffect, useRef, useState } from "react";
import type { PendingWorkflowApproval, WorkflowRun } from "../../../packages/contracts/src/extensions.ts";
import { isModelSelection, providerNames } from "../../../packages/contracts/src/providers.ts";
import { api } from "./api.ts";
import { workflowStatusLabels } from "./WorkflowHistoryPanel.tsx";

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

export function WorkflowApproval({token,item,restored,onApproved}:{
  token:string; item:PendingWorkflowApproval; restored?:WorkflowRun; onApproved:()=>void;
}) {
  const [run,setRun] = useState<WorkflowRun | null>();
  const [issue,setIssue] = useState<"failed" | "slow" | "retrying">();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [focus,setFocus] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const expected = useRef(restored);
  const restart = useRef<() => void>(null);
  useEffect(() => {
    if (busy) return;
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
  }, [token,item,busy]);

  async function approve() {
    if (!run || issue || busy) return;
    const unknown = "호출 결과를 확인하지 못했습니다. 다시 보내기 전에 실행 이력을 확인하세요.";
    setBusy(true); setError("");
    try {
      const response = await api(token,item.workflowPath + "/invoke","POST",{approved:true,run:item.runId,step:item.stepId});
      const receipt:WorkflowRun = await response.json();
      if (receipt?.id !== run.id || receipt.status !== "running" || !sameStep(run,receipt)) throw new Error(unknown);
      onApproved();
    } catch (e) {
      setRun(undefined);
      setError(e instanceof Error && !(e instanceof SyntaxError || e instanceof TypeError) ? e.message : unknown);
      setBusy(false);
    }
  }
  return <>
    {issue ? <div className="task-read-status">
      {issue === "failed" ? <span role="alert">승인할 문구와 전송 대상을 확인하지 못했습니다.</span> :
        <output>{issue === "slow" ? "승인 단계 확인이 늦어지고 있습니다." : "승인 단계를 확인하는 중…"}</output>}
      <button type="button" ref={button} aria-disabled={issue === "retrying"}
        onClick={() => { if (issue !== "retrying") restart.current?.(); }}>승인 단계 다시 확인</button>
    </div> : run === undefined ? <output>승인 단계를 확인하는 중…</output> :
      run === null ? <output>이 단계는 더 이상 승인 대기 중이 아닙니다.</output> :
      <section aria-label="실행 상태">
        <output>{workflowStatusLabels.awaiting} · {item.index + 1} / {item.stepCount}단계</output>
        {run.target && <p>전송 대상 · {providerNames[run.target.provider]} {run.target.model} {run.destination}</p>}
        <h4 ref={focus ? focusHeading : null} tabIndex={-1}>이번에 보낼 문구</h4><pre>{run.text}</pre>
        <button type="button" disabled={busy} onClick={() => void approve()}>이 문구로 한 번 호출</button>
      </section>}
    {error && <p role="alert">{error}</p>}
  </>;
}
