import {useEffect, useRef, useState} from "react";
import {inMediaScope, isMediaRequest, mediaOutput, mediaPrompt, mediaTypes, type MediaJob,
  type MediaKind, type MediaRequest} from "../../../packages/contracts/src/media.ts";
import type {ConnectionView} from "../../../packages/contracts/src/providers.ts";
import type {Session} from "../../../packages/contracts/src/sessions.ts";
import type {FileReference} from "../../../packages/contracts/src/workspace.ts";
import {api} from "./api.ts";
import {readMediaDraft} from "./media-draft.ts";

export function MediaRetry({kind,token,job,current,connection,refs,disabled,prepare}:{
  kind:MediaKind; token:string; job:MediaJob; current:Session|undefined;
  connection:ConnectionView|undefined; refs:FileReference[]; disabled:boolean;
  prepare:(request:MediaRequest)=>void;
}) {
  const [error,setError] = useState("");
  const [loading,setLoading] = useState(false);
  const active = useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  if (!job.hasSettings) return <p>저장된 설정이 없어 이 작업을 재실행할 수 없습니다.</p>;
  if (job.sessionId && (!current || current.id !== job.sessionId || !inMediaScope(job,current)))
    return <p>생성 당시의 섹션과 대화에서만 재실행할 수 있습니다. 작업 목록에서 원래 작업을 여세요.</p>;
  async function review() {
    if (active.current || !connection?.hasKey || disabled) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true); setError("");
    try {
      const raw = await (await api(token,`${mediaTypes[kind].path}/${job.id}/settings`,"GET",undefined,controller.signal)).json();
      if (controller.signal.aborted) return;
      const saved = readMediaDraft(kind,JSON.stringify({...raw,revision:null}));
      if (!saved || saved.format !== mediaOutput(kind,saved)?.format || saved.model !== job.model)
        throw new Error("기존 모델과 생성 설정을 확인할 수 없습니다.");
      const texts = saved.references.map(id=>{
        const ref = refs.find(item=>item.id === id && !item.paused);
        if (!ref) throw new Error("원래 발췌가 삭제되었거나 중지되어 재실행할 수 없습니다.");
        return ref.text;
      });
      const request = {id:crypto.randomUUID(),approvedRetryOf:job.id,session:job.sessionId ?? "",
        revision:connection.revision,model:saved.model,prompt:saved.prompt,references:saved.references,aspectRatio:saved.aspectRatio,
        options:saved.options,preview:mediaPrompt(saved.prompt,texts),...(saved.referenceImage && {approvedImage:saved.referenceImage})};
      if (!isMediaRequest(request,kind)) throw new Error("현재 모델과 입력으로 재실행할 수 없습니다.");
      prepare(request);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "생성 설정을 읽지 못했습니다.");
    } finally { active.current = null; setLoading(false); }
  }
  return <div className="media-actions">
    <small>이전 요청의 처리와 과금 여부는 공급자에서 확인하세요. 재실행하면 별도 요금이 발생할 수 있습니다.</small>
    {connection && !connection.hasKey && <p>초안에서 공급자 연결을 확인하세요.</p>}
    <button type="button" disabled={disabled || loading || !connection?.hasKey} onClick={()=>void review()}>재실행 검토</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
