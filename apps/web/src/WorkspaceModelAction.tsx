import { useEffect, useId, useRef, useState } from "react";
import { providerNames, type ModelSelection } from "../../../packages/contracts/src/providers.ts";
import type { WorkspaceCallPreview, WorkspaceCallResult, WorkspaceComparison, WorkspaceOutcome } from "../../../packages/contracts/src/extensions.ts";
import { CallDetail } from "./CallHistory.tsx";
import { api } from "./api.ts";

const label = (target:ModelSelection) => [providerNames[target.provider],target.model].filter(Boolean).join(" · ");

function decision(previews:WorkspaceCallPreview[],approved:boolean) {
  return previews.length===2 ? {approved,approvals:previews.map(p=>p.approval)} : {approved,approval:previews[0]?.approval};
}

export function WorkspaceLog({token,id,kind,label="이번 호출 로그"}:{token:string; id:string; kind:"workspace" | "workflow"; label?:string}) {
  const [open,setOpen] = useState(false);
  return <details onToggle={e => setOpen(e.currentTarget.open)}><summary>{label}</summary>
    {open && <CallDetail key={id} token={token} source={{id,kind,session:null}} />}</details>;
}

export function WorkspaceResults({token,outcomes,selected,choose,buttonLabel,disabled}: {
  token:string; outcomes:WorkspaceOutcome[]; selected?:number | null; choose?:(index:number)=>void;
  buttonLabel:string; disabled?:boolean;
}) {
  return <section aria-label="모델 호출 결과" className={outcomes.length > 1 ? "workspace-result-grid" : undefined}>
    {outcomes.map(({target,result},index) => <section className="workspace-result" key={JSON.stringify(target)} aria-label={label(target)}>
      <h4>{label(target)}</h4>
      {selected === index && <strong>채택한 답변</strong>}
      {result.ok ? <><pre>{result.answer}</pre>{result.limited && <p>출력 한도에 도달했습니다.</p>}
        {choose && (outcomes.length > 1 || result.answer.length <= 4000 ?
          <button type="button" disabled={disabled} onClick={() => choose(index)}>{buttonLabel}</button> :
          <p>답변에서 보관할 부분을 복사해 결과 필드에 입력하세요.</p>)}
      </> : <p role="alert">{result.error}</p>}
      {result.logId && <WorkspaceLog key={result.logId} token={token} kind="workspace" id={result.logId} />}
    </section>)}
  </section>;
}

export function WorkspaceModelAction({token,path,input,outputLabel,onApply,locked,pair,comparison,onResults,onBusy}: {
  token:string; path:string; input:string; outputLabel:string; onApply:(text:string,index:number)=>void;
  locked:boolean; pair?:boolean; comparison?:WorkspaceComparison; onResults?:(outcomes:WorkspaceOutcome[])=>void; onBusy?:(busy:boolean)=>void;
}) {
  const selectId = useId();
  const [models,setModels] = useState<ModelSelection[]>([]);
  const [selections,setSelections] = useState(["",""]);
  const [refresh,setRefresh] = useState(0);
  const [previews,setPreviews] = useState<WorkspaceCallPreview[]>([]);
  const [single,setSingle] = useState<{input:string; outcomes:WorkspaceOutcome[]}>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const submitted = useRef("");
  const chosen = selections.slice(0,pair ? 2 : 1);
  const complete = chosen.every(Boolean) && new Set(chosen).size === chosen.length;
  const confirmed = previews.length === chosen.length && previews.every((p,i) => p.input === input && JSON.stringify(p.target) === chosen[i]);
  useEffect(()=>{
    if (!previews.length) return;
    if (!confirmed) { setPreviews([]); return; }
    return ()=>{
      if (submitted.current===previews[0]?.approval) return;
      void api(token,`${path}/invoke`,"POST",decision(previews,false))
        .then(response=>response.json())
        .catch(()=>{ /* Abandoned approvals expire on the server even if the tab disconnects. */ });
    };
  },[previews,confirmed,token,path]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh explicitly reloads registrations.
  useEffect(() => {
    const controller = new AbortController();
    setModels([]); setPreviews([]); setSelections(["",""]); setError("");
    api(token,path,"GET",undefined,controller.signal).then(r => r.json()).then(items => {
      if (!controller.signal.aborted) setModels(items);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => { controller.abort(); request.current?.abort(); };
  },[token,path,refresh]);

  async function submit(action:"preview" | "invoke") {
    if (locked || request.current || !complete || (action === "invoke" && !confirmed)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); onBusy?.(true); setError(""); setPreviews([]); setSingle(undefined);
    const post = async (body:unknown) => (await api(token,`${path}/${action}`,"POST",body,controller.signal)).json();
    try {
      if (action === "preview") {
        const targets=chosen.map(value=>JSON.parse(value));
        const data=await post(pair ? {targets,input} : {target:targets[0],input});
        if (!controller.signal.aborted) setPreviews(pair ? data : [data]);
      } else {
        submitted.current=previews[0]?.approval ?? "";
        const data = await post(decision(previews,true));
        if (controller.signal.aborted) return;
        const results:WorkspaceCallResult[] = pair ? data : [data];
        const outcomes = previews.map(({target},index) => ({target,result:results[index] as WorkspaceCallResult}));
        if (pair) onResults?.(outcomes);
        else setSingle({input,outcomes});
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "모델 요청을 완료하지 못했습니다.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) { setBusy(false); onBusy?.(false); }
    }
  }
  const outcomes = pair ? comparison?.outcomes : single?.outcomes;
  return <section className="workspace-model-action" aria-label="작업실 모델 호출"><h3>{pair ? "모델 비교" : "모델 호출"}</h3>
    <div className={pair ? "workspace-result-grid" : undefined}>{chosen.map((selection,index) => {
      const id = selectId + index;
      return <div className="workspace-field" key={id}><label htmlFor={id}>{pair ? `모델 ${index+1}` : "사용할 등록 모델"}</label>
        <select id={id} value={selection} disabled={locked || busy} onChange={e => {
          setSelections(selections.map((v,i) => i === index ? e.target.value : v)); setPreviews([]); setSingle(undefined); setError("");
        }}><option value="">모델 선택</option>{models.map(m => {
          const value = JSON.stringify(m);
          return <option key={value} value={value} disabled={pair && selections[1-index] === value}>{label(m)}</option>;
        })}</select></div>;
    })}</div>
    {pair && models.length === 1 && <p>등록 모델이 하나입니다. 설정에서 대화 모델을 하나 더 등록한 뒤 목록을 새로고침하세요.</p>}
    <button type="button" disabled={locked || busy} onClick={() => setRefresh(n => n + 1)}>모델 목록 새로고침</button>
    {confirmed ? <section aria-label="모델 호출 확인"><h4>전송할 모델과 입력</h4>
      {previews.map(p => <p key={p.approval}><strong>{label(p.target)}</strong> {p.destination}</p>)}
      <pre>{input}</pre>
      <button type="button" disabled={locked} onClick={() => void submit("invoke")}>{pair ? "확인하고 두 모델에 각각 한 번 호출" : "확인하고 한 번 호출"}</button>
      <button type="button" onClick={() => setPreviews([])}>호출 취소</button>
    </section> : <button type="button" disabled={locked || busy || !complete || !input.trim()} onClick={() => void submit("preview")}>전송 내용 확인</button>}
    {busy && <output>요청 처리 중…</output>}
    {error && <p role="alert">{error}</p>}
    {outcomes && <WorkspaceResults token={token} outcomes={outcomes} selected={comparison?.selected}
      disabled={locked || busy || (!pair && single?.input !== input)} buttonLabel={pair ? "이 답변 채택" : outputLabel+"에 결과 반영"}
      choose={index => { const result = outcomes[index]?.result; if (result?.ok) onApply(result.answer,index); }} />}
  </section>;
}
