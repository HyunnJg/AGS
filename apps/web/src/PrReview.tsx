import { useCallback, useEffect, useRef, useState } from "react";
import { canInterrupt, prScopeLabels, prStates, pullRequest, reviewing, verdicts, type PrRecord, type PrPreview, type PrTask } from "../../../packages/contracts/src/pr-review.ts";
import { api } from "./api.ts";

type ReturnToChat = (task:PrTask)=>boolean;

function Evidence({row,pending,interrupt,decline,returnToChat}:{
  row:PrRecord;pending:boolean;interrupt:()=>void;decline:(id:string)=>void;returnToChat?:ReturnToChat;
}) {
  const [confirming,setConfirming]=useState(false);
  const [missing,setMissing]=useState(false);
  const {result,requests}=row;
  const stop=<button type="button" disabled={pending} onClick={()=>setConfirming(true)}>검토 중단</button>;
  return <section className="pr-evidence">
    {canInterrupt(row.status) && (confirming ? <>
      <p>커밋 <code>{row.head.slice(0,10)}</code> 검토를 중단할까요?</p>
      <p>이미 전송된 요청은 사용량이 차감될 수 있습니다. 검토가 먼저 끝나면 결과가 저장됩니다.</p>
      <div className="web-actions">
        <button type="button" disabled={pending} onClick={()=>setConfirming(false)}>검토 계속</button>
        <button type="button" disabled={pending} onClick={interrupt}>중단 요청</button>
      </div>
    </> : requests?.length ? <section className="pr-requests" aria-label="추가 권한 요청">
      <strong>추가 권한 요청</strong>
      <p>승인한 변경분만 읽을 수 있습니다. 권한을 주지 않고 검토를 이어가거나 중단하세요.</p>
      {requests.map(request=><div className="web-heading" key={request.id}>
        <span>요청 {request.number}{request.scopes.map(scope=><span className="pr-scope" key={scope}> · {prScopeLabels[scope]}</span>)}</span>
        <div className="web-actions">
          {requests.length===1 && stop}
          <button type="button" disabled={pending} aria-label={`요청 ${request.number} 거절하고 계속`}
            onClick={()=>decline(request.id)}>거절하고 계속</button>
        </div>
      </div>)}
      {requests.length>1 && <div className="web-actions">{stop}</div>}
    </section> : <div className="web-heading">
      <output>이 창을 닫아도 작업 목록에서 진행 상황을 확인할 수 있습니다.</output>
      {stop}
    </div>)}
    {row.status==="stopping" && <output>Codex의 중단 응답을 기다리고 있습니다.</output>}
    {row.status==="checking" && <output>검토 종료 상태와 결과를 확인하고 있습니다.</output>}
    {result && <>
      <strong>{verdicts[result.verdict]}</strong>
      <p>{result.summary}</p>
      {[...new Set(result.findings)].map(item=><p key={item}>• {item}</p>)}
      <p>확인 한계 · {result.limitations}</p>
    </>}
    {row.status==="unknown" && <p>검토가 어떻게 끝났는지 확인하지 못했습니다. 자동으로 다시 보내지 않습니다. 중복 요청에 유의하세요.</p>}
    {row.status==="changed" && <p>검토 대상 또는 연결이 바뀌었습니다. 변경분을 다시 확인하세요.</p>}
    {row.status==="failed" && <p>Codex CLI 설치·로그인과 읽기 전용 설정을 확인하세요. 기존 CLI 검토도 사용할 수 있습니다.</p>}
    {row.status==="interrupted" && <p>검토가 중단되어 판정이 없습니다.</p>}
    <details><summary>검토 근거 · {row.head.slice(0,10)}</summary>
      <p>{row.version} · 읽기 전용</p>
      <p>승인 접수 · {new Date(row.created).toLocaleString()}</p>
      <p>작업 ID <code>{row.taskId}</code></p><p>실행 ID <code>{row.id}</code></p>
      <p>기준 커밋 <code>{row.base}</code></p>
      <p>검토 커밋 <code>{row.head}</code></p><p>변경분 SHA-256 <code>{row.digest}</code></p>
    </details>
    {returnToChat && (missing || !row.session ? <p>원래 대화가 이동했거나 목록에 없습니다.</p> :
      <button type="button" onClick={()=>setMissing(!returnToChat(row))}>원래 대화로</button>)}
  </section>;
}

function ReviewGroup({rows,initial,expanded,pending,submit,returnToChat}:{
  rows:PrRecord[];initial?:string;expanded:boolean;pending:boolean;submit:(run:string,decline?:string)=>Promise<void>;
  returnToChat?:ReturnToChat;
}) {
  const [selected,setSelected]=useState(initial);
  const row=rows.find(item=>item.id===selected) ?? rows[0];
  return <details open={expanded} className="pr-group">
    <summary>
      <strong>{prStates[row.status]} · {row.attemptNumber}차</strong>{" "}
      <time dateTime={new Date(row.created).toISOString()}>{new Date(row.created).toLocaleString()}</time>
      <small>기준 {row.base.slice(0,10)} → 검토 {row.head.slice(0,10)} · 변경분 {row.digest.slice(0,10)}</small>
    </summary>
    {rows.length>1 && <label className="pr-attempts">같은 변경분의 검토 시도
      <select value={row.id} onChange={e=>setSelected(e.target.value)}>
        {rows.map(item=><option key={item.id} value={item.id}>
          {item.attemptNumber}차 · {item.result ? verdicts[item.result.verdict] : prStates[item.status]}
        </option>)}
      </select>
    </label>}
    <Evidence key={row.id} row={row} pending={pending} returnToChat={returnToChat}
      interrupt={()=>void submit(row.id)} decline={id=>void submit(row.id,id)}/>
  </details>;
}

type Props={token:string;path:string;url:string;label:string;back:()=>void;
  source?:{session:string;sectionRevision:number;revision:number};runId?:string;returnToChat?:ReturnToChat};
const remoteLabel={
  unchecked:"검토 요청 전송됨",active:"Codex 검토 중",
  idle:"Codex가 대기 중입니다. 검토 종료 응답을 기다립니다.",
  unavailable:"Codex 상태를 확인하지 못했습니다. 검토를 다시 보내지 않았습니다.",
};
const disconnected="연결이 끊겼습니다. 검토를 다시 보내지 않고 상태만 확인합니다.";
export function PrReview({token,path,url,label,back,source,runId,returnToChat}:Props) {
  const [records,setRecords]=useState<PrRecord[]>();
  const [preview,setPreview]=useState<PrPreview>();
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const [readError,setReadError]=useState("");
  const [checking,setChecking]=useState(false);
  const [revision,setRevision]=useState(0);
  const checked=useRef(-1);
  const retry=useCallback(()=>setRevision(value=>value+1),[]);
  useEffect(()=>{
    const show=()=>{if(!document.hidden) retry();};
    window.addEventListener("online",show);
    document.addEventListener("visibilitychange",show);
    return ()=>{
      window.removeEventListener("online",show);
      document.removeEventListener("visibilitychange",show);
    };
  },[retry]);
  useEffect(()=>{
    setChecking(false);
    if(pending) return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{
      if(document.hidden) return;
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]);
      try {
        let rows:PrRecord[]=await (await api(token,path,"GET",undefined,signal)).json();
        if(controller.signal.aborted) return;
        const live=rows.find(row=>row.url===url && (!runId || row.id===runId) && reviewing(row.status));
        if(live) setPreview(undefined);
        if(!live) checked.current=revision;
        if(checked.current!==revision && live?.remote){
          setChecking(true);
          setRecords(rows);
          rows=await (await api(token,path,"POST",{refresh:true,run:live.id},signal)).json();
          if(controller.signal.aborted) return;
          checked.current=revision;
        }
        setChecking(false);
        setReadError("");
        setRecords(rows);
        if(rows.some(row=>(!runId || row.id===runId) && reviewing(row.status))) timer=setTimeout(load,1500);
      } catch(e) {
        if(controller.signal.aborted) return;
        checked.current=-1;
        setChecking(false);
        const transient=e instanceof TypeError || signal.aborted;
        setReadError(transient ? disconnected :
          e instanceof Error ? e.message : "기록을 불러오지 못했습니다.");
        if(transient) timer=setTimeout(load,3000);
      }
    };
    void load();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[token,path,url,runId,pending,revision]);
  async function submit(run?:string,decline?:string) {
    if((!source && !run) || pending || readError) return;
    setError("");setPending(true);
    try {
      if(run && decline){
        await api(token,path,"POST",{run,decline});
        setRecords(rows=>rows?.map(row=>row.id===run && row.requests
          ? {...row,requests:row.requests.filter(r=>r.id!==decline)} : row));
        return;
      }
      if(run){
        await api(token,path,"POST",{interrupt:true,run});
        setRecords(rows=>rows?.map(row=>row.id===run ? {...row,status:"stopping",requests:[]} : row));
        return;
      }
      const body=preview ? {approved:true,ticket:preview.ticket} : {preview:true,...source};
      const value=await (await api(token,path,"POST",body)).json();
      if(!preview) setPreview(value);
      else {setRecords(undefined);setPreview(undefined);}
    } catch(e) {
      if(e instanceof TypeError){
        checked.current=-1;
        setReadError(disconnected);
      }else setError(e instanceof Error ? e.message : "검토를 준비하지 못했습니다.");
      setPreview(undefined);
    } finally {setPending(false);}
  }
  const target=pullRequest(url);
  const recordsHere=records?.filter(row=>row.url===url);
  const anchor=recordsHere?.find(row=>row.id===runId);
  // Never substitute a different run for a missing run or put live controls in a history selector.
  const rows=recordsHere?.filter(row=>!runId || row.id===runId || (anchor && !reviewing(anchor.status) &&
    !reviewing(row.status) && row.taskId===anchor.taskId));
  const groups=Map.groupBy(rows ?? [],row=>reviewing(row.status) ? row.id : row.taskId);
  const previous=preview && recordsHere?.find(row=>row.base===preview.base && row.head===preview.head && row.digest===preview.digest);
  const running=records?.some(row=>reviewing(row.status));
  const remote=rows?.find(row=>row.remote)?.remote;
  return <div className="pr-review">
    <div className="web-heading"><strong>{label}</strong>
      <button type="button" onClick={back}>{source?"자료 모음으로":"작업 목록으로"}</button></div>
    {target && <a href={url} target="_blank" rel="noopener noreferrer">{target.repo} #{target.number} ↗</a>}
    {readError ? <div className="web-heading">
      <span role="alert">{readError}</span>
      <button type="button" disabled={checking} onClick={retry}>상태 다시 확인</button>
    </div> : remote && <div className="web-heading">
      <output>{checking?"Codex 상태 확인 중…":remoteLabel[remote]}</output>
      <button type="button" disabled={checking || pending} onClick={retry}>상태 다시 확인</button>
    </div>}
    {source && !running && records && !readError && <section className="pr-proposal">
      {preview ? <>
        <strong>{preview.version} · 읽기 전용</strong>
        <p className="pr-refs"><span>기준 {preview.base.slice(0,10)}</span><span>검토 {preview.head.slice(0,10)}</span></p>
        {previous && <p>같은 변경분의 최근 요청은 {previous.attemptNumber}차 · {prStates[previous.status]}입니다. 다시 승인하면 별도 요청으로 접수됩니다.</p>}
        <textarea readOnly aria-label="전송할 PR 변경분" value={preview.diff} rows={Math.min(12,Math.max(4,preview.diff.split("\n").length))}/>
        <p>PR 주소와 두 커밋, 변경분을 Codex로 보냅니다. 계정 사용량이 차감될 수 있습니다. 5분 안에 한 번만 요청할 수 있습니다.</p>
        <div className="web-actions">
          <button type="button" disabled={pending} onClick={()=>setPreview(undefined)}>취소</button>
          <button type="button" className="primary" disabled={pending} onClick={()=>void submit()}>한 번 검토 요청</button>
        </div>
      </> : <>
        <p>공개 PR의 변경분을 GitHub에서 읽어 먼저 보여 줍니다. 검토를 요청하기 전에는 Codex에 보내지 않습니다.</p>
        <button type="button" disabled={pending} onClick={()=>void submit()}>변경분 확인</button>
      </>}
      {pending && <output>{preview?"검토 요청 중…":"변경분 확인 중…"}</output>}
    </section>}
    {error && <p role="alert">{error}</p>}
    {!rows && !error && !readError && <output>검토 기록을 불러오는 중…</output>}
    {rows?.length===0 && <p>{runId?"이 검토 기록을 찾을 수 없습니다.":"아직 검토 기록이 없습니다."}</p>}
    {[...groups.values()].map((items,i)=><ReviewGroup key={items[0].id} rows={items} initial={runId}
      expanded={i===0} pending={pending || !!readError} submit={submit} returnToChat={returnToChat}/>)}
    {rows && rows.length>0 && <small>이 링크의 최근 10건에서 같은 변경분의 검토를 모아 표시합니다.</small>}
    {source && !preview && !running && !readError && <small>연결할 수 없으면 사용 설명서의 ‘공식 Codex CLI에 PR 검토 맡기기’를 이용하세요.</small>}
  </div>;
}
