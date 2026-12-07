import { useEffect, useRef, useState } from "react";
import type { WorkspaceField, WorkspaceModelCall, WorkspaceRecord } from "../../../packages/contracts/src/extensions.ts";
import { api } from "./api.ts";
import { WorkspaceDraftAction } from "./WorkspaceDraftAction.tsx";
import { WorkspaceModelAction } from "./WorkspaceModelAction.tsx";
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
    if (busy) return;
    const id = method === "DELETE" ? selected : draftId.current;
    const body = method === "DELETE" ? {id} : {id,values:Object.fromEntries(fields.map(f => [f.key,values[f.key] ?? ""]))};
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true); setError("");
    try {
      const response = await api(token,path,method,body,controller.signal);
      const records: WorkspaceRecord[] = await response.json();
      if (controller.signal.aborted) return;
      setRows(records); setConfirmDelete(false);
      setSelected(method === "PUT" ? id : "");
      if (method === "PUT") { setValues({}); draftId.current = crypto.randomUUID(); }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "기록을 변경하지 못했습니다.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const answer = modelCall ? (current?.values ?? values)[modelCall.outputField] ?? "" : "";
  const draftAction = canInsertDraft && modelCall && (destination
    ? <WorkspaceDraftAction key={JSON.stringify([current?.id ?? draftId.current,destination.id,answer])}
        token={token} path={path} destination={destination.title} append={append} answer={answer} />
    : <p>초안에 추가하려면 응답이 끝난 대화를 열어 주세요.</p>);

  function select(id:string) { setSelected(id); setConfirmDelete(false); setError(""); }

  return <ChatDialog title={name} close={close} className="installed-workspace">
    <div className="workspace-record-layout">
      <section aria-label="기록 목록"><button type="button" disabled={busy} onClick={() => select("")}>새 기록</button>
        <h3>저장한 기록</h3>
        {rows.length ? <ul>{rows.map(row => <li key={row.id}><button type="button" disabled={busy}
          aria-pressed={row.id === selected} onClick={() => select(row.id)}>{row.values[titleKey]}</button></li>)}</ul>
          : !busy && !error && <p>저장한 기록이 없습니다.</p>}
      </section>
      {current ? <section aria-label="기록 상세"><dl>{fields.map(field => <div key={field.key}>
        <dt>{field.label}</dt><dd>{current.values[field.key] || "—"}</dd></div>)}</dl>
        {draftAction}
        {confirmDelete ? <><button type="button" disabled={busy} onClick={() => void change("DELETE")}>기록 삭제 확인</button>
          <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>취소</button></>
          : <button type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>기록 삭제</button>}
      </section> : <form onSubmit={e => { e.preventDefault(); void change("PUT"); }}>
        {fields.map(({key,label},index) => <div key={key} className="workspace-field"><label htmlFor={"workspace-field-" + key}>{label}</label>{index === 0 ?
          <input id={"workspace-field-" + key} required maxLength={120} disabled={busy} value={values[key] ?? ""} onChange={e => setValues({...values,[key]:e.target.value})}/> :
          <textarea id={"workspace-field-" + key} maxLength={4000} rows={3} disabled={busy} value={values[key] ?? ""} onChange={e => setValues({...values,[key]:e.target.value})}/>}</div>)}
        {modelCall && modelsPath && <WorkspaceModelAction token={token} path={modelsPath} input={values[modelCall.inputField] ?? ""}
          outputLabel={fields.find(f => f.key === modelCall.outputField)?.label ?? modelCall.outputField}
          onApply={answer => setValues(prev => ({...prev,[modelCall.outputField]:answer}))} />}
        {draftAction}
        <button type="submit" className="primary" disabled={busy || !values[titleKey]?.trim()}>기록 저장</button>
      </form>}
    </div>
    {error && <p role="alert">{error}</p>}
  </ChatDialog>;
}
