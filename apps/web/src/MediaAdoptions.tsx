import { useEffect, useState } from "react";
import { inMediaScope, mediaTypes, type AdoptionRequest, type MediaAdoption, type MediaJob, type MediaKind } from "../../../packages/contracts/src/media.ts";
import type { ReviewEvidence } from "../../../packages/contracts/src/reviews.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { MediaAsset, type AssetFingerprint } from "./MediaAsset.tsx";
import { createdAt } from "./MediaHistory.tsx";

type Candidate=MediaJob & {kind:MediaKind};
type Step=Pick<AdoptionRequest,"session"|"skillId"|"digest"|"step"> & {token:string};

export function SkillAdoption({sectionId,close,...step}:Step & {sectionId:string|null; close:()=>void}) {
  const [busy,setBusy]=useState(false);
  const [dirty,setDirty]=useState(false);
  const discard=()=>!dirty || window.confirm("저장하지 않은 채택 기록을 버릴까요?");
  const [choices,setChoices]=useState<Candidate[]>();
  const [selection,setSelection]=useState("");
  const [error,setError]=useState("");
  const {token,session}=step;
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    const list=async(kind:MediaKind)=>{
      const jobs:MediaJob[]=await (await api(token,mediaTypes[kind].path,"GET",undefined,signal)).json();
      return jobs.filter(job=>job.adopted && job.status==="completed" && inMediaScope(job,{id:session,sectionId}))
        .map(job=>({...job,kind}));
    };
    Promise.all([list("image"),list("video")]).then(rows=>{
      if (!signal.aborted) setChoices(rows.flat().sort((a,b)=>b.created-a.created));
    }).catch(()=>{ if (!signal.aborted) setError("채택작을 불러오지 못했습니다."); });
    return ()=>controller.abort();
  },[token,session,sectionId]);
  const match=choices?.find(job=>job.kind+job.id===selection);
  return <ChatDialog title="채택 기록" closeLabel="작업 절차로 돌아가기" className="skill-record-dialog"
    close={()=>{if (discard()) close();}} pending={busy}>
    <div className="skill-adoption">
      {error ? <p role="alert">{error}</p> : !choices ? <output>채택작을 찾는 중…</output> :
        !choices.length ? <p>미디어 작업실에서 이 {sectionId ? "섹션" : "대화"}의 결과를 먼저 ‘최종 채택’하세요.</p> :
        <label>채택한 결과
          <select value={selection} disabled={busy} onChange={e=>{
            if (discard()) {setDirty(false); setSelection(e.target.value);}
          }}>
            <option value="">이 {sectionId ? "섹션" : "대화"}의 채택작 선택</option>
            {choices.map(job=><option key={job.kind+job.id} value={job.kind+job.id}>
              {mediaTypes[job.kind].label} · {job.title} · {createdAt(job)}
            </option>)}
          </select>
        </label>}
      {match && <RecordDecision key={selection} {...step} job={match} busy={busy} setBusy={setBusy} setDirty={setDirty}/>}
    </div>
  </ChatDialog>;
}

function RecordDecision({job,token,session,skillId,digest,step,busy,setBusy,setDirty}:Step & {
  job:Candidate; busy:boolean; setBusy:(value:boolean)=>void; setDirty:(value:boolean)=>void;
}) {
  const path=mediaTypes[job.kind].path+"/"+job.id;
  const [asset,setAsset]=useState<AssetFingerprint>();
  const [reviews,setReviews]=useState<ReviewEvidence[]>();
  const [reviewId,setReviewId]=useState("");
  const [reason,setReason]=useState("");
  const [remaining,setRemaining]=useState("");
  const [saved,setSaved]=useState<MediaAdoption[]>();
  const [error,setError]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    api(token,path+"/reviews","GET",undefined,signal).then(r=>r.json())
      .then(rows=>{if (!signal.aborted) setReviews(rows);})
      .catch(()=>{if (!signal.aborted) setError("검토 근거를 읽지 못했습니다. 채택작을 다시 선택하세요.");});
    return ()=>controller.abort();
  },[token,path]);
  const matches=reviews?.filter(item=>item.sha256===asset?.sha256);
  const review=matches?.find(item=>item.id===reviewId);
  async function save() {
    if (!asset?.sha256 || busy || !reason.trim() || !reviews || (reviewId && !review)) return;
    setBusy(true); setError("");
    try {
      const body:AdoptionRequest={session,skillId,digest,step,sha256:asset.sha256,reviewId:reviewId || null,
        reason:reason.trim(),remaining:remaining.trim(),approved:true};
      setSaved(await (await api(token,path+"/adoptions","POST",body)).json());
      setDirty(false);
    } catch(e) { setError(e instanceof Error ? e.message : "채택 기록을 저장하지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <div className="decision-grid">
    <div>
      <MediaAsset token={token} job={job} kind={job.kind} fullDigest fingerprint={setAsset}/>
      <small>{job.model} · {createdAt(job)} · {job.id.slice(0,8)}</small>
    </div>
    <div className="decision-fields" onChangeCapture={()=>setDirty(true)}>
      {saved ? <>
        <output>채택 기록을 저장했습니다.</output>
        <small>미디어 작업실의 생성 정보에서 다시 볼 수 있습니다.</small>
        <History records={saved} reviews={reviews ?? []} sha256={asset?.sha256}/>
      </> : <>
        {matches && matches.length>0 && <label>근거로 남길 검토
          <select value={reviewId} disabled={busy} onChange={e=>setReviewId(e.target.value)}>
            <option value="">검토 연결 안 함</option>
            {matches.map(item=><option key={item.id} value={item.id}>{item.model} · {item.reply.slice(0,60)}</option>)}
          </select>
        </label>}
        {review && <div className="adoption-review">
          {review.finishReason && <small>출력 한도 도달</small>}
          <p>{review.reply}</p>
        </div>}
        <label>선택 이유<textarea rows={2} value={reason} maxLength={1000} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
        <label>남은 일 (선택)<textarea rows={2} value={remaining} maxLength={1000} disabled={busy} onChange={e=>setRemaining(e.target.value)}/></label>
        <small>이 결과에 기록을 추가합니다. 작업 절차를 삭제해도 기록은 남습니다.</small>
        <button type="button" className="primary" disabled={busy || !asset?.sha256 || !reviews || !reason.trim()} onClick={save}>
          채택 기록 저장
        </button>
      </>}
      {error && <p role="alert">{error}</p>}
    </div>
  </div>;
}

function History({records,reviews,sha256}:{
  records:MediaAdoption[]; reviews:ReviewEvidence[]; sha256:string|undefined;
}) {
  if (!records.length) return null;
  return <details className="adoption-history">
    <summary>채택 기록 {records.length}건</summary>
    {records.map(row=>{
      const review=reviews.find(item=>item.id===row.reviewId && item.sha256===row.sha256);
      return <section key={row.id}>
        <small>{createdAt(row)} · {row.skill} · {row.step+1}단계 · {row.digest.slice(0,8)}</small>
        {sha256!==row.sha256 && <small>기록 당시 원본과 일치를 확인할 수 없습니다.</small>}
        <strong>선택 이유</strong><p>{row.reason}</p>
        {row.remaining && <><strong>남은 일</strong><p>{row.remaining}</p></>}
        {row.reviewId && (review ? <>
          <strong>반영한 검토 · {review.model}{review.finishReason && " · 출력 한도 도달"}</strong><p>{review.reply}</p>
        </> : <small>연결한 검토를 찾을 수 없습니다.</small>)}
      </section>;
    })}
  </details>;
}

export function AdoptionHistory({token,path,reviews,asset}:{
  token:string; path:string; reviews:ReviewEvidence[]; asset:AssetFingerprint|undefined;
}) {
  const [records,setRecords]=useState<MediaAdoption[]>([]);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    api(token,path+"/adoptions","GET",undefined,signal).then(r=>r.json())
      .then(rows=>{if (!signal.aborted) setRecords(rows);})
      .catch(()=>{if (!signal.aborted) setFailed(true);});
    return ()=>controller.abort();
  },[token,path]);
  return failed ? <p role="alert">채택 기록을 읽지 못했습니다.</p> :
    <History records={records} reviews={reviews} sha256={asset?.sha256}/>;
}
