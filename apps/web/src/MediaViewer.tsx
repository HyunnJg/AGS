import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { mediaOutput, type MediaJob, type MediaKind, type MediaMark } from "../../../packages/contracts/src/media.ts";
import { MediaMarks } from "./MediaActions.tsx";
import { MediaAsset } from "./MediaAsset.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

const scales = [1,1.5,2,3,4];

export function MediaViewer({token,kind,jobs,visible,initial,pair,mark,close}: {
  token:string; kind:MediaKind; jobs:MediaJob[]; visible:{job:MediaJob}[];
  initial:MediaJob; pair:MediaJob[];
  mark:(job:MediaJob,field:MediaMark)=>Promise<void>;
  close:()=>void;
}) {
  // Navigation is local to this dialog. Only explicit marks change the studio.
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected,setSelected] = useState(initial.id);
  const [candidates,setCandidates] = useState(()=>pair.map(job=>job.id));
  const [comparing,setComparing] = useState(pair.length===2);
  const [zoom,setZoom] = useState(0);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState("");
  const active = jobs.find(job=>job.id===selected) ?? initial;
  const sequence = visible.filter(({job})=>job.status==="completed");
  const index = sequence.findIndex(({job})=>job.id===active.id);
  const other = index<0 ? undefined : sequence[index+1] ?? sequence[index-1];
  const restorePair = candidates.length===2 && candidates.includes(active.id);
  const panes = comparing ? candidates.flatMap(id=>jobs.filter(job=>job.id===id)) : [active];
  const compareLabel = comparing ? "한 장 보기" : restorePair ? "두 결과 비교" : sequence[index+1] ? "다음과 비교" : "이전과 비교";
  useLayoutEffect(()=>{
    const panel = dialog.current;
    if (!panel) return;
    const opener = document.activeElement;
    panel.showModal();
    panel.querySelector<HTMLButtonElement>(".viewer-close")?.focus({preventScroll:true});
    return ()=>{
      panel.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({preventScroll:true});
    };
  },[]);
  // A limit or an in-flight save can disable the control that held keyboard focus.
  useLayoutEffect(()=>{
    const panel = dialog.current;
    if (panel?.open && (!panel.contains(document.activeElement) || document.activeElement?.matches(":disabled"))) {
      panel.focus({preventScroll:true});
    }
  });

  function choose(id:string) {
    if (saving || id===selected) return;
    setSelected(id); setError("");
    if (!comparing) setZoom(0);
  }
  function move(direction:number) {
    if (comparing) {
      const target = candidates[direction<0 ? 0 : 1];
      if (target) choose(target);
    } else {
      const row = sequence[index+direction];
      if (index>=0 && row) choose(row.job.id);
    }
  }
  function togglePair() {
    if (!comparing && !restorePair && other) setCandidates([active.id,other.job.id]);
    setComparing(!comparing); setZoom(0);
  }
  async function save(field:MediaMark) {
    if (saving) return;
    setSaving(true); setError("");
    try { await mark(active,field); }
    catch { setError("표시를 저장하지 못했습니다. 다시 시도하세요."); }
    finally { setSaving(false); }
  }
  function keyDown(event:KeyboardEvent<HTMLDialogElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode===229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.target instanceof HTMLVideoElement) return;
    const key = event.key;
    if (!event.shiftKey && (key==="ArrowLeft" || key==="ArrowRight")) move(key==="ArrowLeft" ? -1 : 1);
    else if (kind==="image" && (key==="+" || key==="=")) setZoom(Math.min(scales.length-1,zoom+1));
    else if (kind==="image" && key==="-") setZoom(Math.max(0,zoom-1));
    else if (kind==="image" && key==="0") setZoom(0);
    else return;
    event.preventDefault();
  }
  return <dialog ref={dialog} className="media-viewer" aria-label="미디어 전체화면"
    onCancel={event=>{event.preventDefault();close();}} onKeyDown={keyDown}
    onPlayCapture={event=>{
      for (const player of event.currentTarget.querySelectorAll("video")) if (player!==event.target) player.pause();
    }}>
    <header>
      {comparing ? <strong>두 결과 비교</strong> : <div className="viewer-pages">
        <button type="button" aria-label="이전 결과" title="이전 결과 (←)" disabled={saving || index<=0}
          onClick={()=>move(-1)}><WorkspaceIcon name="left" size={20}/></button>
        <span aria-live="polite">{index<0 ? "필터 밖" : `${index+1} / ${sequence.length}`}</span>
        <button type="button" aria-label="다음 결과" title="다음 결과 (→)" disabled={saving || index<0 || index===sequence.length-1}
          onClick={()=>move(1)}><WorkspaceIcon name="right" size={20}/></button>
      </div>}
      {(comparing || restorePair || other) && <button className="viewer-compare" type="button" disabled={saving} onClick={togglePair}>
        <WorkspaceIcon name={comparing ? kind : "pair"} size={18}/>{compareLabel}
      </button>}
      <button type="button" className="viewer-close" aria-label="미디어 전체화면 닫기" title="닫기 (Esc)" onClick={close}>
        <WorkspaceIcon name="close" size={20}/><span>닫기</span>
      </button>
    </header>
    <div className="viewer-panes" data-pair={comparing}>
      {panes.map((job,i)=><ViewerPane key={String(comparing)+job.id} job={job} token={token} kind={kind}
        scale={scales[zoom] ?? 1} label={comparing ? (i===0 ? "A" : "B") : ""}
        selected={job.id===active.id} disabled={saving} choose={()=>choose(job.id)}/>)}
    </div>
    {error && <p role="alert">{error}</p>}
    <footer>
      {kind==="image" && <div className="viewer-zoom">
        <button type="button" aria-label="축소" title="축소 (−)" disabled={!zoom} onClick={()=>setZoom(zoom-1)}>−</button>
        <button type="button" aria-label="화면 맞춤" title="화면 맞춤 (0)" onClick={()=>setZoom(0)}>
          {zoom ? scales[zoom]+"×" : "맞춤"}
        </button>
        <button type="button" aria-label="확대" title="확대 (+)" disabled={zoom===scales.length-1} onClick={()=>setZoom(zoom+1)}>+</button>
      </div>}
      <div className="viewer-marks">
        {comparing && <strong aria-live="polite">{active.id===candidates[0] ? "A" : "B"}<span> 선택됨</span></strong>}
        <MediaMarks job={active} locked={saving} mark={field=>void save(field)}/>
      </div>
    </footer>
  </dialog>;
}

function ViewerPane({job,kind,token,scale,label,selected,disabled,choose}: {
  job:MediaJob; kind:MediaKind; token:string; scale:number; label:string;
  selected:boolean; disabled:boolean; choose:()=>void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const output = job.aspectRatio ? mediaOutput(kind,job) : undefined;
  const [pixels,setPixels] = useState("");
  const sameSize = output && "size" in output && output.size===pixels;
  useLayoutEffect(()=>{
    const el = area.current;
    if (!el || kind!=="image" || !pixels) return;
    el.style.setProperty("--scale",String(scale));
    el.scrollLeft = (el.scrollWidth-el.clientWidth)/2;
    el.scrollTop = (el.scrollHeight-el.clientHeight)/2;
  },[kind,scale,pixels]);
  return <figure data-active={selected}>
    <div className="viewer-stage" ref={area} data-zoomed={scale>1}
      onLoadCapture={event=>{
        const img = event.target;
        if (!(img instanceof HTMLImageElement)) return;
        img.style.setProperty("--ratio",String(img.naturalWidth/img.naturalHeight));
        setPixels(`${img.naturalWidth}x${img.naturalHeight}`);
      }}
      onLoadedMetadataCapture={event=>{
        const video = event.target;
        if (video instanceof HTMLVideoElement) setPixels(`${video.videoWidth}x${video.videoHeight}`);
      }}
      onPointerDown={event=>{
        if (event.button===0 && scale>1 && event.pointerType==="mouse" && event.target instanceof HTMLImageElement) {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }
      }}
      onPointerMove={event=>{
        const el = event.currentTarget;
        if (el.hasPointerCapture(event.pointerId) && event.pointerType==="mouse") el.scrollBy(-event.movementX,-event.movementY);
      }}>
      <MediaAsset token={token} kind={kind} job={job}/>
    </div>
    <figcaption>
      {label && <button type="button" aria-pressed={selected} disabled={disabled} onClick={choose}>{label} 선택</button>}
      <div>
        <strong title={job.title}>{job.title}</strong>
        <small>{output ? (sameSize ? "" : "요청 ")+output.summary : "규격 기록 없음"}
          {pixels && !sameSize && " · 원본 "+pixels.replace("x"," × ")}</small>
      </div>
      {label && job.favorite && <span title="즐겨찾기">★</span>}
      {label && job.adopted && <span title="최종 채택">✓</span>}
    </figcaption>
  </figure>;
}
