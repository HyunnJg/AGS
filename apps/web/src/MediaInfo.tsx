import { useEffect, useId, useState, type ReactNode } from "react";
import { mediaInputLimit, mediaOutput, mediaTypes, type MediaJob, type MediaKind } from "../../../packages/contracts/src/media.ts";
import type { ReviewEvidence } from "../../../packages/contracts/src/reviews.ts";
import type { AssetFingerprint } from "./MediaAsset.tsx";
import { createdAt } from "./MediaHistory.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import { api } from "./api.ts";
import { AdoptionHistory } from "./MediaAdoptions.tsx";

export function mediaSize(bytes:number) {
  const mib = bytes / (1024 * 1024);
  // Keep the first byte over the limit distinct even when rounded.
  if (bytes > mediaInputLimit && mib < 12.01) return "> 12 MiB";
  if (mib < 1) return `${Math.ceil(bytes/1024)} KiB`;
  return `${Number(mib.toFixed(2))} MiB`;
}

export function MediaInfo({job,kind,token,allowed,comparison,asset,attempts}: {
  attempts:ReactNode;
  job:MediaJob; kind:MediaKind; token:string; allowed:boolean; comparison:boolean; asset:AssetFingerprint | undefined;
}) {
  const id = useId();
  const [items,setItems] = useState<ReviewEvidence[]>([]);
  const [shown,setShown]=useState(false);
  const [error,setError] = useState("");
  const path = mediaTypes[kind].path+"/"+job.id+"/reviews";
  useEffect(() => {
    if (comparison) return;
    const controller = new AbortController();
    const {signal} = controller;
    api(token,path,"GET",undefined,signal).then(r=>r.json())
      .then(rows=>{if (!signal.aborted) setItems(rows);})
      .catch(()=>{if (!signal.aborted) setError("검토 근거를 읽지 못했습니다.");});
    return () => controller.abort();
  },[token,path,comparison]);
  const hint = ["생성 정보",attempts && "시도 이력",items.length > 0 && `검토 근거 ${items.length}건`].filter(Boolean).join(" · ");
  return <>
    <button type="button" className="media-info-button" popoverTarget={id} aria-haspopup="dialog"
      title={hint} aria-label="생성 정보" aria-description={items.length || attempts ? hint : undefined}>
      <WorkspaceIcon name="info" size={18}/><span>생성 정보</span>
      {items.length > 0 && <b aria-hidden="true">{items.length}</b>}
    </button>
    <dialog id={id} popover="auto" className="media-popover media-reviews" aria-label="생성 정보"
      onToggle={e=>{
        setShown(e.currentTarget.matches(":popover-open"));
        if (e.currentTarget.matches(":popover-open")) e.currentTarget.querySelector("button")?.focus({preventScroll:true});
      }}>
      <div className="studio-meter">
        <strong>생성 정보</strong>
        <button type="button" popoverTarget={id} popoverTargetAction="hide" aria-label="생성 정보 닫기">닫기</button>
      </div>
      <p>{job.title}</p>
      <small>{job.model} · {createdAt(job)}</small>
      <p>{job.aspectRatio ? `요청 규격 · ${mediaOutput(kind,job)?.summary}` : "규격 기록 없음"}</p>
      {asset && <small>원본 {mediaSize(asset.size)}
        {asset.size <= mediaInputLimit && allowed && " · 독립 검토 가능"}</small>}
      {comparison && <small>비교를 닫으면 선택한 원본의 크기와 검토 근거를 확인할 수 있습니다.</small>}
      {!allowed && <small>{job.sectionId ? "제작 당시의 섹션에서 독립 검토를 열 수 있습니다." :
        job.sessionId ? "제작 당시의 무소속 대화에서 독립 검토를 열 수 있습니다." : "연결된 대화가 없어 독립 검토를 사용할 수 없습니다."}</small>}
      {!job.hasSettings && <small>저장된 설정이 없습니다. 이전 기록의 제목은 그대로 유지합니다.</small>}
      {attempts}
      {shown && !comparison && <AdoptionHistory key={path} token={token} path={mediaTypes[kind].path+"/"+job.id}
        reviews={items} asset={asset}/>}
      {error && <p role="alert">{error}</p>}
      {items.length > 0 && <details>
        <summary>검토 근거 {items.length}건</summary>
        {items.map(item=><section key={item.id}>
          <strong>{item.model}{item.finishReason && " · 출력 한도 도달"}</strong>
          {asset?.sha256 !== item.sha256 && <p role="alert">현재 원본과 검토한 파일의 일치를 확인할 수 없습니다.</p>}
          <pre>{item.message}</pre>
          <p>{item.reply}</p>
        </section>)}
      </details>}
    </dialog>
  </>;
}
