import { useEffect, useState } from "react";
import { inMediaScope, type MediaJob, type ReferenceImage } from "../../../packages/contracts/src/media.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { MediaAsset, type AssetFingerprint } from "./MediaAsset.tsx";
import { api } from "./api.ts";

export function ReferenceImagePreview({token,source,current,verified,remove}: {
  token:string;
  source:ReferenceImage;
  current:Session | undefined;
  verified:(value:string) => void;
  remove?: (()=>void) | undefined;
}) {
  const [allowed,setAllowed] = useState<boolean>();
  const [asset,setAsset] = useState<AssetFingerprint>();
  const id = current?.id;
  const sectionId = current?.sectionId;
  useEffect(()=>{
    const controller = new AbortController();
    const {signal} = controller;
    api(token,"/api/images","GET",undefined,signal).then(r=>r.json()).then((jobs:MediaJob[])=>{
      if (signal.aborted) return;
      const job = jobs.find(item=>item.id === source.id && item.status === "completed");
      setAllowed(!!job && !!id && inMediaScope(job,{id,sectionId:sectionId ?? null}));
    }).catch(()=>{ if (!signal.aborted) setAllowed(false); });
    return ()=>controller.abort();
  },[token,source.id,id,sectionId]);
  const matches = asset?.id === source.id && asset.sha256 === source.sha256;
  useEffect(()=>{
    if (allowed && matches) verified(source.id+source.sha256);
    return ()=>verified("");
  },[allowed,matches,source.id,source.sha256,verified]);
  return <div className="studio-reference">
    <strong>참조 이미지 · PNG 1장</strong>
    {allowed && <MediaAsset kind="image" token={token} job={{id:source.id,title:"참조 이미지 원본"}} fingerprint={setAsset}/>}
    {allowed === false || (asset && !matches)
      ? <p role="alert">현재 섹션에서 같은 원본을 확인할 수 없습니다. 참조 이미지를 빼거나 다시 선택하세요.</p>
      : matches && <small>원본 확인 완료</small>}
    {remove && <button type="button" onClick={remove}>참조 이미지 빼기</button>}
  </div>;
}
