import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { isRetiredMediaModel, mediaOutput, mediaTypes, type MediaJob, type MediaKind, type MediaSettings } from "../../../packages/contracts/src/media.ts";
import { api } from "./api.ts";
import { readMediaDraft } from "./media-draft.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

export function MediaReuse({kind,token,job,same,saved,canReuse,locked,reuse,attach,canAttach,canReference}: {
  kind:MediaKind; token:string; job:MediaJob; same:boolean; saved:boolean; canReuse:boolean; locked:boolean;
  reuse:(settings:MediaSettings)=>void;
  attach:((target:MediaKind)=>void) | undefined; canAttach:boolean; canReference:boolean;
}) {
  const id = useId();
  const menu = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | null>(null);
  const [settings,setSettings] = useState<MediaSettings>();
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState("");
  useEffect(()=>()=>active.current?.abort(),[]);
  useLayoutEffect(()=>{
    if (settings) menu.current?.querySelector("strong")?.focus({preventScroll:true});
  },[settings]);

  async function prepare() {
    if (locked || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true); setError("");
    try {
      const url = mediaTypes[kind].path+"/"+job.id+"/settings";
      const raw = await (await api(token,url,"GET",undefined,controller.signal)).json();
      if (controller.signal.aborted) return;
      const parsed = readMediaDraft(kind,JSON.stringify({...raw,revision:null}));
      if (!parsed || !parsed.prompt.trim()) throw new Error();
      setSettings(parsed);
    } catch {
      if (!controller.signal.aborted) setError("생성 설정을 읽지 못했습니다. 현재 초안은 유지됩니다.");
    } finally {
      if (active.current === controller) {active.current = null; setLoading(false);}
    }
  }

  if (!job.hasSettings && !attach) return null;
  return <>
    <button type="button" disabled={locked} aria-haspopup="dialog" popoverTarget={id}>
      이어 만들기<WorkspaceIcon name="down" size={14}/>
    </button>
    <dialog id={id} ref={menu} className="media-popover media-reuse" popover="auto" aria-label="이어 만들기"
      onToggle={event=>{
        if (event.currentTarget.matches(":popover-open")) {
          event.currentTarget.querySelector<HTMLButtonElement>("button:enabled")?.focus({preventScroll:true});
        } else {
          active.current?.abort(); active.current = null;
          setSettings(undefined); setLoading(false); setError("");
        }
      }}>
      {settings ? <div className="image-preview">
        <strong tabIndex={-1}>{saved ? "작성 중인 초안을 바꿀까요?" : "이 설정을 새 초안에 넣을까요?"}</strong>
        <small>{settings.model} · {mediaOutput(kind,settings)?.summary ?? settings.format}</small>
        {isRetiredMediaModel(kind,settings.model) && <p>지원이 종료된 모델입니다. 적용 후 초안에서 새 이미지 모델을 선택하세요.</p>}
        <pre>{settings.prompt}</pre>
        {settings.referenceImage && <p>참조 이미지 1장 · 적용 후 원본과 현재 섹션을 다시 확인합니다.</p>}
        {settings.references.length > 0 && <p>{same ? "발췌 "+settings.references.length+"개를 현재 대화에서 다시 확인합니다." : "다른 대화의 발췌는 가져오지 않습니다."}</p>}
        <small>적용해도 생성 요청을 보내지 않습니다.</small>
        <div className="media-row-actions">
          <button type="button" popoverTarget={id} popoverTargetAction="hide">취소</button>
          <button type="button" className="primary" disabled={locked || !canReuse}
            onClick={()=>{
              menu.current?.hidePopover();
              reuse({...settings,references:same ? settings.references : []});
            }}>{saved ? "초안 교체" : "초안에 적용"}</button>
        </div>
      </div> : <>
        {job.hasSettings && <button type="button" disabled={locked || loading || !canReuse} onClick={()=>void prepare()}>
          <WorkspaceIcon name="adjust" size={17}/>설정 불러오기
        </button>}
        {attach && <>
          {(["image","video"] as const).map(target=>
            <button key={target} type="button" disabled={locked || loading || !canAttach || (target === "image" && !canReference)}
              onClick={()=>{menu.current?.hidePopover(); attach(target);}}>
              <WorkspaceIcon name={target} size={17}/>{target === "image" ? "참조 이미지로 사용" : "영상으로 만들기"}
            </button>)}
          <small>선택한 PNG 한 장만 초안에 추가합니다. 생성 전에 다시 확인하세요.</small>
        </>}
        {loading && <output>설정을 읽고 있습니다.</output>}
        {error && <p role="alert">{error}</p>}
      </>}
    </dialog>
  </>;
}
