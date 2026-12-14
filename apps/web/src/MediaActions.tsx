import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { inMediaScope, mediaInputLimit, mediaTypes, type MediaJob, type MediaKind, type MediaMark, type MediaSettings,
  type ReferenceImage } from "../../../packages/contracts/src/media.ts";
import type { ReviewMedia } from "../../../packages/contracts/src/reviews.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { downloadBlob } from "./download.ts";
import { MediaAsset, type AssetFingerprint } from "./MediaAsset.tsx";
import { MediaInfo, mediaSize } from "./MediaInfo.tsx";
import { MediaReuse } from "./MediaReuse.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

function validName(name: string) {
  return !!name && !/[<>:"/\\|?*\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[.]$/u.test(name) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) && new TextEncoder().encode(name).length <= 240;
}

export function MediaMarks({job,locked,mark}: {
  job:MediaJob; locked:boolean; mark:(field:MediaMark)=>void;
}) {
  return (["favorite","adopted"] as const).map(field=>{
    const favorite = field === "favorite";
    const label = favorite ? "즐겨찾기" : "최종 채택";
    return <button key={field} type="button" disabled={locked} aria-pressed={job[field]} aria-label={label}
      className={favorite ? "media-star" : "media-pick"} title={label} onClick={()=>mark(field)}>
      <WorkspaceIcon name={favorite ? "star" : "check"} size={favorite ? 20 : 17}/>
      {!favorite && label}
    </button>;
  });
}

export function MediaActions({kind,token,job,comparison,current,saved,canReuse,pending,mark,reuse,attach,canReference,review,pager,expand,attempts}: {
  attempts: ReactNode;
  pager: ReactNode;
  expand: ReactNode;
  kind: MediaKind;
  token: string;
  job: MediaJob;
  comparison: "A" | "B" | undefined;
  current: Session | undefined;
  canReference: boolean;
  attach: (target:MediaKind,source:ReferenceImage)=>void;
  review: (media:ReviewMedia)=>void;
  saved: boolean;
  canReuse: boolean;
  pending: boolean;
  mark: (field: MediaMark) => Promise<void>;
  reuse: (settings: MediaSettings) => void;
}) {
  const url = mediaTypes[kind].path + "/" + job.id;
  const ext = kind === "image" ? ".png" : ".mp4";
  const original = "AGS-" + kind + "-" + job.id;
  const [name,setName] = useState(original);
  const [asset,setAsset] = useState<AssetFingerprint>();
  const renameId = useId();
  const rename = useRef<HTMLDialogElement>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [requested,setRequested] = useState(false);
  const active = useRef<AbortController | null>(null);
  const filename = useRef<HTMLInputElement>(null);
  useEffect(() => () => active.current?.abort(), []);
  const locked = pending || busy;
  const allowed = !!current && inMediaScope(job,current);
  const oversized = asset && asset.size > mediaInputLimit;
  const ready = asset?.id === job.id && !!asset.sha256 && !oversized;
  const canAttach = !comparison && kind === "image" && allowed;
  const base = name.trim().replace(kind === "image" ? /\.png$/i : /\.mp4$/i,"").trim();
  async function run(action: (signal: AbortSignal) => Promise<void>, failure: string) {
    if (locked || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError(""); setRequested(false);
    try { await action(controller.signal); }
    catch { if (!controller.signal.aborted) setError(failure); }
    finally { setBusy(false); active.current = null; }
  }
  function save(filename: string) {
    // Read the original again, not a resized thumbnail or an earlier preview of a missing file.
    void run(async signal => {
      const blob = await (await api(token,url+"/result","GET",undefined,signal)).blob();
      if (signal.aborted) return;
      if (blob.type !== (kind === "image" ? "image/png" : "video/mp4") || !blob.size) throw new Error();
      downloadBlob(blob,filename+ext);
      setRequested(true); rename.current?.hidePopover();
    },"저장할 원본을 읽지 못했습니다. 파일과 연결 상태를 확인하세요.");
  }
  function sendToDraft(target:MediaKind | "review") {
    if (!asset || !ready || !allowed || locked || comparison) return;
    setError(""); setRequested(false);
    const source = {id:job.id,sha256:asset.sha256};
    try {
      if (target === "review") review({kind,...source});
      else if (canAttach) attach(target,source);
    } catch (e) { setError(e instanceof Error ? e.message : "선택한 원본을 사용할 수 없습니다."); }
  }
  return <>
    <div className="media-result-heading">
      {pager}
      {comparison ? <strong>선택한 {comparison}에 적용</strong> : <h3 title={job.title}>{job.title}</h3>}
      <MediaMarks job={job} locked={locked}
        mark={field=>void run(()=>mark(field),"표시를 저장하지 못했습니다. 다시 시도하세요.")}/>
    </div>
    {!comparison && <div className="studio-canvas">
      <MediaAsset kind={kind} token={token} job={job} fingerprint={setAsset}/>
      {expand}
    </div>}
    <fieldset className="media-toolbar" aria-label="결과 작업">
      <div className="media-save">
        <button type="button" disabled={locked} aria-label="원본 저장" onClick={()=>save(original)}>
          <WorkspaceIcon name="save" size={17}/><span>원본</span>저장
        </button>
        <button type="button" disabled={locked} popoverTarget={renameId} aria-haspopup="dialog"
          aria-label="다른 이름으로 저장" title="다른 이름으로 저장">
          <WorkspaceIcon name="down" size={14}/>
        </button>
      </div>
      <MediaReuse kind={kind} token={token} job={job} locked={locked} saved={saved} canReuse={canReuse} reuse={reuse}
        same={!!current && current.id === job.sessionId} attach={canAttach ? sendToDraft : undefined}
        canAttach={ready} canReference={canReference}/>
      {!comparison && allowed && <button type="button" className="media-review-button" aria-label="원본 독립 검토"
        title="검토 모델과 원본 확인" disabled={locked || !ready} onClick={()=>sendToDraft("review")}>
        <WorkspaceIcon name="review" size={17}/>독립 검토
      </button>}
      <MediaInfo kind={kind} token={token} job={job} asset={asset} allowed={allowed} comparison={!!comparison} attempts={attempts}/>
    </fieldset>
    <dialog ref={rename} id={renameId} popover="auto" className="media-popover media-rename" aria-label="다른 이름으로 저장"
      onToggle={e=>{
        if (e.currentTarget.matches(":popover-open")) {
          setError(""); setRequested(false);
          filename.current?.focus({preventScroll:true}); filename.current?.select();
        } else setName(original);
      }}>
      <form onSubmit={event=>{
        event.preventDefault();
        if (validName(base)) save(base);
      }}>
        <label>파일 이름<input ref={filename} aria-label="파일 이름" maxLength={200} value={name} onChange={e=>setName(e.target.value)}/></label>
        <small>{validName(base) ? base+ext : "경로와 특수 문자를 빼고 짧은 이름을 입력하세요."}</small>
        <div className="media-row-actions">
          <button type="button" disabled={locked} popoverTarget={renameId} popoverTargetAction="hide">취소</button>
          <button type="submit" className="primary" disabled={locked || !validName(base)}>파일 저장</button>
        </div>
      </form>
    </dialog>
    {oversized && <small>원본 {mediaSize(asset.size)} · 12 MiB 초과로 독립 검토{kind === "image" && "와 참조"} 불가</small>}
    {requested && <output><small>다운로드를 요청했습니다. 저장 위치에서 확인하세요.</small></output>}
    {error && <p role="alert">{error}</p>}
  </>;
}
