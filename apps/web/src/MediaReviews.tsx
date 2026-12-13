import { useEffect, useState } from "react";
import { inMediaScope, mediaInputLimit, mediaTypes, type MediaJob, type MediaKind } from "../../../packages/contracts/src/media.ts";
import type { ReviewMedia, ReviewEvidence } from "../../../packages/contracts/src/reviews.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { AssetFingerprint } from "./MediaAsset.tsx";
import { api } from "./api.ts";

export function MediaReviews({job,kind,token,current,asset,review,pending}: {
  job:MediaJob; kind:MediaKind; token:string; current:Session | undefined;
  asset:AssetFingerprint | undefined; review:(media:ReviewMedia) => void; pending:boolean;
}) {
  const [items,setItems] = useState<ReviewEvidence[]>([]);
  const [error,setError] = useState("");
  const path = mediaTypes[kind].path+"/"+job.id+"/reviews";
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    api(token,path,"GET",undefined,signal).then(r=>r.json())
      .then(rows=>{if (!signal.aborted) setItems(rows);})
      .catch(()=>{if (!signal.aborted) setError("검토 근거를 읽지 못했습니다.");});
    return () => controller.abort();
  },[token,path]);
  const allowed = current && inMediaScope(job,current);
  return <div className="media-reviews">
    {allowed ? <>
      <button type="button" disabled={pending || !asset?.sha256 || asset.size > mediaInputLimit} onClick={()=>{
        if (!asset) return;
        try { review({kind,id:job.id,sha256:asset.sha256}); }
        catch (e) { setError(e instanceof Error ? e.message : "검토 중인 요청을 확인하세요."); }
      }}>원본 독립 검토</button>
      <small>{asset && asset.size > mediaInputLimit ? "12 MiB 이하만 검토할 수 있습니다." : "검토 모델과 보낼 원본을 먼저 확인합니다."}</small>
    </> : <small>원본 독립 검토는 제작 당시의 섹션에서 여세요. 섹션 없이 만든 경우에는 원래 대화에서만 가능합니다.</small>}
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
  </div>;
}
