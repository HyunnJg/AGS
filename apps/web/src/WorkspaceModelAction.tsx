import { useEffect, useId, useRef, useState } from "react";
import { providerNames, type ModelSelection } from "../../../packages/contracts/src/providers.ts";
import type { WorkspaceCallPreview, WorkspaceCallResult } from "../../../packages/contracts/src/extensions.ts";
import { CallDetail } from "./CallHistory.tsx";
import { api } from "./api.ts";

type Outcome = {request:WorkspaceCallPreview; result:WorkspaceCallResult};
const label = (target:ModelSelection) => [providerNames[target.provider],target.model].filter(Boolean).join(" · ");

export function WorkspaceModelAction({token,path,input,outputLabel,onApply}: {
  token:string; path:string; input:string; outputLabel:string; onApply:(text:string)=>void;
}) {
  const selectId = useId();
  const [models,setModels] = useState<ModelSelection[]>([]);
  const [selection,setSelection] = useState("");
  const [refresh,setRefresh] = useState(0);
  const [preview,setPreview] = useState<WorkspaceCallPreview>();
  const [outcome,setOutcome] = useState<Outcome>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const target = models.find(m => JSON.stringify(m) === selection);
  const confirmed = preview && preview.input === input && JSON.stringify(preview.target) === selection ? preview : undefined;
  // Refreshing only reads local registrations; it never queries a provider.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh is the explicit reload action.
  useEffect(() => {
    const controller = new AbortController();
    setModels([]); setPreview(undefined); setSelection(""); setError("");
    api(token,path,"GET",undefined,controller.signal).then(r => r.json()).then(items => {
      if (!controller.signal.aborted) setModels(items);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => { controller.abort(); request.current?.abort(); };
  },[token,path,refresh]);

  async function submit(action:"preview" | "invoke") {
    if (request.current || !target || (action === "invoke" && !confirmed)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError(""); setOutcome(undefined); setPreview(undefined);
    try {
      const body = action === "preview" ? {target,input} : {approved:true,approval:confirmed?.approval};
      const data = await (await api(token,`${path}/${action}`,"POST",body,controller.signal)).json();
      if (!controller.signal.aborted) {
        if (action === "preview") setPreview(data);
        else if (confirmed) setOutcome({request:confirmed,result:data});
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "모델 요청을 완료하지 못했습니다.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <section className="workspace-model-action" aria-label="작업실 모델 호출"><h3>모델 호출</h3>
    <label htmlFor={selectId}>사용할 등록 모델</label><select id={selectId} value={selection} disabled={busy} onChange={e => {
      setSelection(e.target.value); setPreview(undefined); setOutcome(undefined); setError("");
    }}><option value="">모델 선택</option>
      {models.map(m => <option key={JSON.stringify(m)} value={JSON.stringify(m)}>{label(m)}</option>)}
    </select>
    <button type="button" disabled={busy} onClick={() => setRefresh(n => n + 1)}>모델 목록 새로고침</button>
    {confirmed ? <section aria-label="모델 호출 확인"><h4>전송할 모델과 입력</h4>
      <strong>{label(confirmed.target)}</strong>{confirmed.destination && <p>{confirmed.destination}</p>}
      <pre>{confirmed.input}</pre>
      <button type="button" onClick={() => void submit("invoke")}>확인하고 한 번 호출</button>
      <button type="button" onClick={() => setPreview(undefined)}>호출 취소</button>
    </section> : <button type="button" disabled={busy || !target || !input.trim()} onClick={() => void submit("preview")}>전송 내용 확인</button>}
    {busy && <output>요청 처리 중…</output>}
    {error && <p role="alert">{error}</p>}
    {outcome && <section aria-label="모델 호출 결과"><h4>{label(outcome.request.target)}</h4>
      {outcome.result.ok ? <><pre>{outcome.result.answer}</pre>{outcome.result.limited && <p>출력 한도에 도달했습니다.</p>}
        {outcome.result.answer.length <= 4000 ? <button type="button" disabled={outcome.request.input !== input} onClick={() => {
          if (outcome.result.ok) onApply(outcome.result.answer);
        }}>{outputLabel}에 결과 반영</button> : <p>답변에서 보관할 부분을 복사해 {outputLabel}에 입력하세요.</p>}
      </> : <p role="alert">{outcome.result.error}</p>}
      {outcome.result.logId && <details><summary>이번 호출 로그</summary><CallDetail token={token} id={outcome.result.logId} /></details>}
    </section>}
  </section>;
}
