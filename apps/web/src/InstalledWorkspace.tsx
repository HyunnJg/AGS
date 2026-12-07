import { useEffect, useRef, useState } from "react";
import type { WorkspaceField, WorkspaceModelCall, WorkspaceRecord, WorkspaceComparison } from "../../../packages/contracts/src/extensions.ts";
import { api } from "./api.ts";
import { WorkspaceDraftAction } from "./WorkspaceDraftAction.tsx";
import { WorkspaceModelAction, WorkspaceResults } from "./WorkspaceModelAction.tsx";
import { ChatDialog } from "./ChatDialog.tsx";

export function InstalledWorkspace({name, fields, path, token, modelCall, modelsPath, canInsertDraft, destination, append, close}: {
  modelCall?: WorkspaceModelCall; modelsPath?: string;
  canInsertDraft:boolean; destination:{id:string; title:string} | undefined; append:(text:string)=>void;
  name:string; fields:WorkspaceField[]; path:string; token:string; close:()=>void;
}) {
  const [rows,setRows] = useState<WorkspaceRecord[]>([]);
  const [selected,setSelected] = useState("");
  const [values,setValues] = useState<Record<string,string>>({});
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState("");
  const pair = modelCall?.targetCount === 2;
  const [comparison,setComparison] = useState<WorkspaceComparison>();
  const [calling,setCalling] = useState(false);
  const [draftChoice,setDraftChoice] = useState<number>();
  const [confirmDelete,setConfirmDelete] = useState(false);
  const draftId = useRef(crypto.randomUUID());
  const pending = useRef<AbortController | null>(null);
  const current = rows.find(row => row.id === selected);
  const titleKey = fields[0]?.key ?? "";

  useEffect(() => {
    const controller = new AbortController();
    pending.current = controller;
    api(token,path,"GET",undefined,controller.signal).then(r => r.json()).then(records => {
      if (!controller.signal.aborted) setRows(records);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => pending.current?.abort();
  }, [token,path]);

  async function change(method:"PUT" | "DELETE") {
    if (busy || calling || (method === "PUT" && pair && !comparison)) return;
    const id = method === "DELETE" ? selected : draftId.current;
    const body = method === "DELETE" ? {id} : {id,...(comparison && {comparison}),values:Object.fromEntries(fields.map(f => [f.key,values[f.key] ?? ""]))};
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true); setError("");
    try {
      const response = await api(token,path,method,body,controller.signal);
      const records: WorkspaceRecord[] = await response.json();
      if (controller.signal.aborted) return;
      setRows(records); setConfirmDelete(false);
      setSelected(method === "PUT" ? id : "");
      if (method === "PUT") { setValues({}); setComparison(undefined); setDraftChoice(undefined); draftId.current = crypto.randomUUID(); }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "기록을 변경하지 못했습니다.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const chosenResult = draftChoice === undefined ? undefined : current?.comparison?.outcomes[draftChoice]?.result;
  const answer = chosenResult?.ok ? chosenResult.answer : modelCall ? (current?.values ?? values)[modelCall.outputField] ?? "" : "";
  const draftAction = canInsertDraft && modelCall && (destination
    ? <WorkspaceDraftAction key={JSON.stringify([current?.id ?? draftId.current,destination.id,answer])}
        token={token} path={path} destination={destination.title} append={append} answer={answer} />
    : <p>초안에 추가하려면 응답이 끝난 대화를 열어 주세요.</p>);

  function select(id:string) { setDraftChoice(undefined); setSelected(id); setConfirmDelete(false); setError(""); }

  const modelAction = modelCall && modelsPath && <WorkspaceModelAction token={token} path={modelsPath} input={values[modelCall.inputField] ?? ""}
    locked={busy} pair={pair} comparison={comparison} onBusy={pair ? setCalling : undefined}
    outputLabel={fields.find(f => f.key === modelCall.outputField)?.label ?? modelCall.outputField}
    onResults={outcomes => { setComparison({outcomes,selected:null}); setValues(prev => ({...prev,[modelCall.outputField]:""})); }}
    onApply={(answer,index) => {
      setValues(prev => ({...prev,[modelCall.outputField]:answer}));
      if (pair) setComparison(prev => prev && {...prev,selected:index});
    }} />;
  function editField(key:string,text:string) {
    if (pair && key === modelCall?.inputField) {
      setComparison(undefined);
      setValues(prev => ({...prev,[modelCall.outputField]:"",[key]:text}));
    } else setValues(prev => ({...prev,[key]:text}));
  }
  return <ChatDialog title={name} close={close} className={pair ? "installed-workspace multi-model-workspace" : "installed-workspace"}>
    <div className="workspace-record-layout">
      <section aria-label="기록 목록"><button type="button" disabled={busy || calling} onClick={() => select("")}>새 기록</button>
        <h3>저장한 기록</h3>
        {rows.length ? <ul>{rows.map(row => <li key={row.id}><button type="button" disabled={busy || calling}
          aria-pressed={row.id === selected} onClick={() => select(row.id)}>{row.values[titleKey]}</button></li>)}</ul>
          : !busy && !error && <p>저장한 기록이 없습니다.</p>}
      </section>
      {current ? <section aria-label="기록 상세"><dl>{fields.map(field => pair && field.key === modelCall?.outputField ? null : <div key={field.key}>
        <dt>{field.label}</dt><dd>{current.values[field.key] || "—"}</dd>
        {field.key === modelCall?.inputField && current.comparison && <dd><WorkspaceResults token={token} outcomes={current.comparison.outcomes}
          selected={current.comparison.selected} buttonLabel="초안에 사용할 답변 선택" choose={canInsertDraft && destination ? setDraftChoice : undefined} /></dd>}</div>)}</dl>
        {draftChoice !== undefined && <p>초안에 사용할 답변 · 모델 {draftChoice+1}</p>}
        {draftAction}
        {confirmDelete ? <><button type="button" disabled={busy} onClick={() => void change("DELETE")}>기록 삭제 확인</button>
          <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>취소</button></>
          : <button type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>기록 삭제</button>}
      </section> : <form onSubmit={e => { e.preventDefault(); void change("PUT"); }}>
        {fields.map(({key,label},index) => pair && key === modelCall?.outputField ? null : <div key={key} className="workspace-field"><label htmlFor={"workspace-field-" + key}>{label}</label>{index === 0 ?
          <input id={"workspace-field-" + key} required maxLength={120} disabled={busy || (calling && key === modelCall?.inputField)} value={values[key] ?? ""} onChange={e => editField(key,e.target.value)}/> :
          <textarea id={"workspace-field-" + key} maxLength={4000} rows={3} disabled={busy || (calling && key === modelCall?.inputField)} value={values[key] ?? ""} onChange={e => editField(key,e.target.value)}/>}
          {pair && key === modelCall?.inputField && modelAction}</div>)}
        {!pair && modelAction}
        {draftAction}
        <button type="submit" className="primary" disabled={busy || calling || (pair && !comparison) || !values[titleKey]?.trim()}>기록 저장</button>
      </form>}
    </div>
    {error && <p role="alert">{error}</p>}
  </ChatDialog>;
}
