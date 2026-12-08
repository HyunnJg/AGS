import { useEffect, useRef, useState } from "react";
import type { PendingWorkflowApproval, WorkflowPreview, WorkflowRun } from "../../../packages/contracts/src/extensions.ts";
import { providerNames, type ModelSelection } from "../../../packages/contracts/src/providers.ts";
import { api } from "./api.ts";
import { WorkflowHistoryPanel, workflowStatusLabels } from "./WorkflowHistoryPanel.tsx";
import { WorkflowDetails } from "./PluginRegistration.tsx";

const modelName = (m:ModelSelection) => [providerNames[m.provider], m.model].filter(Boolean).join(" · ");

type WorkflowView =
  | { workflow: WorkflowPreview["workflow"]; approval?: never; onApproved?: never }
  | { workflow?: never; approval: PendingWorkflowApproval; onApproved: () => void };

export function WorkflowPanel({token,path,workflow,approval,onApproved}: {token:string; path:string} & WorkflowView) {
  const [input,setInput] = useState("");
  const [choice,setChoice] = useState("");
  const [models,setModels] = useState<ModelSelection[]>([]);
  const [run,setRun] = useState<WorkflowRun | null>(null);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [readError,setReadError] = useState("");
  const [ready,setReady] = useState(false);
  const generation = useRef(0);
  const pending = run?.status === "awaiting" || run?.status === "running";
  const failed = run?.status === "failed";
  const needsModel = workflow?.steps.some(step => step.kind === "model-call");

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function refresh() {
      const version = generation.current;
      let delay = pending ? 600 : failed ? 3000 : 0;
      try {
        const response = await api(token,path,"GET",undefined,controller.signal);
        const data = await response.json();
        if (!controller.signal.aborted && version === generation.current) {
          setModels(data.models); setRun(data.run); setReady(true); setReadError("");
        }
      } catch (e) {
        if (!controller.signal.aborted && version === generation.current) {
          delay = 3000; setReady(false); setReadError(e instanceof Error ? e.message : "실행 상태를 확인하지 못했습니다.");
        }
      } finally {
        if (!controller.signal.aborted && delay) timer = setTimeout(refresh, delay);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  },[token,path,pending,failed,busy]);

  async function action(name:string, body:object) {
    generation.current++;
    setBusy(true); setError("");
    try {
      const response = await api(token,path + "/" + name,"POST",body);
      setRun(await response.json());
      if (approval && name === "invoke") onApproved();
    } catch (e) { setError(e instanceof Error ? e.message : "실행 요청을 완료하지 못했습니다."); }
    finally { generation.current++; setBusy(false); }
  }

  const target = models.find(m => JSON.stringify(m) === choice);
  if (approval) {
    if (readError) return <p role="alert">{readError}</p>;
    if (!ready) return <output>승인 단계를 확인하는 중…</output>;
    if (run?.status !== "awaiting" || run.id !== approval.runId || run.index !== approval.index)
      return <output>이 단계는 더 이상 승인 대기 중이 아닙니다.</output>;
  }
  const stepId = approval?.stepId ?? (run && workflow?.steps[run.index]?.id);
  const stepCount = approval ? approval.stepCount : workflow.steps.length;
  return <section>
    {workflow && <>
      <WorkflowDetails workflow={workflow}/>
      <label>실행 입력<textarea value={input} maxLength={4000} disabled={pending || busy} onChange={e => setInput(e.target.value)}/></label>
      {needsModel && <label>실행 모델<select value={choice} disabled={pending || busy} onChange={e => setChoice(e.target.value)}>
        <option value="">등록 모델 선택</option>
        {models.map(m => <option key={JSON.stringify(m)} value={JSON.stringify(m)}>{modelName(m)}</option>)}
      </select></label>}
      {!pending && <button type="button" disabled={!ready || busy || !input.trim() || (needsModel && !target)}
        onClick={() => void action("start",{approved:true, input, target})}>{failed ? "처음부터 새로 시작" : "계획 확인하고 시작"}</button>}
    </>}
    {run && <section aria-label="실행 상태"><output>{workflowStatusLabels[run.status]} · {Math.min(run.index+1,stepCount)} / {stepCount}단계</output>
      {run.target && <p>전송 대상 · {modelName(run.target)} {run.destination}</p>}
      {(run.status === "awaiting" || failed) && stepId && <><h4>{failed ? "다시 보낼 문구" : "이번에 보낼 문구"}</h4><pre>{run.text}</pre>
        {failed && <p>실패 후 2분 안에 이 단계부터 재개할 수 있습니다. 다시 호출하면 비용이 발생할 수 있습니다.</p>}
        <button type="button" disabled={busy || !ready} onClick={() => void action(failed ? "resume" : "invoke",{approved:true,run:run.id,step:stepId})}>
          {failed ? "이 문구로 실패 단계 다시 호출" : "이 문구로 한 번 호출"}
        </button></>}
      {workflow && (pending || failed) && <button type="button" disabled={busy} onClick={() => void action("stop",{run:run.id})}>{failed ? "재개 취소" : "실행 중단"}</button>}
      {run.status === "completed" && <><h4>처리 결과</h4><pre>{run.text}</pre></>}
      {run.error && <p role="alert">{run.error}</p>}
    </section>}
    {workflow && <WorkflowHistoryPanel token={token} path={path} workflow={workflow} current={run} busy={busy}
      restore={id => action("restore",{approved:true,run:id})}/>}
    {error && <p role="alert">{error}</p>}
    {readError && <p role="alert">{readError}</p>}
  </section>;
}
