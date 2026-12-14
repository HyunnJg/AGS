import { useEffect, useRef, useState } from "react";
import { skillByteLimit, type InstalledSkill, type SkillDestination, type SkillPreview, type SkillSource, type SkillSummary } from "../../../packages/contracts/src/document-skills.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import "./document-skills.css";

const path="/api/settings/skills";
const message=(error:unknown)=>error instanceof Error ? error.message : "작업 절차를 불러오지 못했습니다.";

export function useSkillList(token:string,enabledOnly:boolean) {
  const [items,setItems]=useState<InstalledSkill[]>();
  const [error,setError]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    setItems(undefined); setError("");
    api(token,path+(enabledOnly ? "?enabled=1" : ""),"GET",undefined,signal)
      .then(response=>response.json()).then(rows=>{ if (!signal.aborted) setItems(rows); })
      .catch(error=>{ if (!signal.aborted) setError(message(error)); });
    return ()=>controller.abort();
  },[token,enabledOnly]);
  return {items,setItems,error};
}

export const originLabel=(skill:SkillSummary)=>skill.origin==="example" ? "동봉 예제" : "내 PC";

function Introduction({skill}:{skill:SkillSummary}) {
  return <div className="skill-intro">
    <small>{originLabel(skill)} · SKILL.md</small>
    <h3>{skill.title}</h3>
    <p>{skill.description}</p>
    <details><summary>{skill.name} · 파일 지문</summary><code>SHA-256 · {skill.digest}</code></details>
  </div>;
}

const destinations:Record<SkillDestination,string>={
  image:"미디어 작업실 · 이미지",video:"미디어 작업실 · 영상",review:"독립 검토",
};
export type SkillPosition={id:string; index?:number};
type Navigate=(destination:SkillDestination,index:number)=>void;

function Steps({skill,initial,hasChat,busy,open}:{
  skill:SkillPreview; initial?:number; hasChat?:boolean; busy?:boolean; open?:Navigate;
}) {
  const [index,setIndex]=useState(initial ?? 0);
  const step=skill.steps[index];
  const destination=step.destination;
  const needsChat=destination==="review" && !hasChat;
  const selected=useRef<HTMLButtonElement>(null);
  useEffect(()=>{ if (initial!==undefined) selected.current?.focus(); },[initial]);
  return <section aria-label="단계 미리보기" className="skill-steps">
    <ol>{skill.steps.map((row,i)=><li key={row.title}>
      <button type="button" ref={i===index ? selected : null} disabled={busy} aria-pressed={i===index} onClick={()=>setIndex(i)}>
        <span>{i+1}</span>{row.title}
      </button>
    </li>)}</ol>
    <div aria-live="polite">
      <h4>{step.title}</h4>
      <dl>
        <dt>입력</dt><dd>{step.input}</dd>
        <dt>예상 결과</dt><dd>{step.output}</dd>
        <dt>문서에 적힌 필요 권한</dt><dd>{step.permission}</dd>
        {destination && !open && <><dt>연결 화면</dt><dd>{destinations[destination]}</dd></>}
      </dl>
      {destination && open && <>
        <button type="button" className="primary" disabled={busy || needsChat}
          onClick={()=>open(destination,index)}>{destinations[destination]} 열기</button>
        {needsChat && <small>대화를 먼저 열어 주세요.</small>}
      </>}
    </div>
  </section>;
}

export function SkillReader({token,position,hasChat,navigate,close}:{
  token:string; position:SkillPosition; hasChat:boolean; navigate:Navigate; close:()=>void;
}) {
  const {id,index}=position;
  const [skill,setSkill]=useState<SkillPreview>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const checking=useRef<AbortController | null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    api(token,path+"/"+id,"GET",undefined,signal).then(response=>response.json())
      .then(data=>{ if (!signal.aborted) setSkill(data); })
      .catch(error=>{ if (!signal.aborted) setError(message(error)); });
    return ()=>{ controller.abort(); checking.current?.abort(); };
  },[token,id]);
  async function open(destination:SkillDestination,step:number) {
    if (!skill || checking.current) return;
    const controller=new AbortController();
    checking.current=controller;
    setBusy(true);
    try {
      // The document may have been disabled, replaced or removed since the preview opened.
      const current:SkillPreview=await (await api(token,path+"/"+id,"GET",undefined,controller.signal)).json();
      if (controller.signal.aborted) return;
      if (current.digest!==skill.digest || current.steps[step]?.destination!==destination)
        throw new Error("절차가 바뀌었습니다. 명령 팔레트에서 다시 선택하세요.");
      navigate(destination,step);
    } catch(error) {
      if (!controller.signal.aborted) setError(message(error));
    } finally { checking.current=null; setBusy(false); }
  }
  return <ChatDialog title="작업 절차" className="skill-reader" close={close}>
    {error ? <p role="alert">{error}</p> : skill ? <>
      <Introduction skill={skill}/>
      <p className="skill-note">화면만 엽니다. 생성과 전송은 별도로 승인하세요.</p>
      <Steps skill={skill} initial={index} hasChat={hasChat} busy={busy} open={open}/>
    </> : <output>절차를 불러오는 중…</output>}
  </ChatDialog>;
}

async function localFile(file:File):Promise<SkillSource> {
  if (file.name!=="SKILL.md" || file.size>skillByteLimit) throw new Error("16 KiB 이하의 SKILL.md 파일을 선택하세요.");
  const bytes=await file.arrayBuffer();
  try { return {file:"SKILL.md",source:new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes)}; }
  catch { throw new Error("UTF-8로 저장한 문서를 선택하세요."); }
}

export function SkillManager({token}:{token:string}) {
  const {items,setItems,error:loadError}=useSkillList(token,false);
  const [pending,setPending]=useState<{source:SkillSource; skill:SkillPreview}>();
  const [remove,setRemove]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");

  async function preview(file?:File) {
    setBusy(true); setError(""); setPending(undefined); setRemove("");
    try {
      const source:SkillSource=file ? await localFile(file) : {example:true};
      const skill=await (await api(token,path+"/preview","POST",source)).json();
      setPending({source,skill});
    } catch(error) { setError(message(error)); }
    finally { setBusy(false); }
  }
  async function save(method:"POST"|"PUT"|"DELETE",data:unknown,id?:string) {
    setBusy(true); setError("");
    try {
      const response=await api(token,id ? path+"/"+id : path,method,data);
      setItems(await response.json());
      setRemove(""); setPending(undefined);
    } catch(error) { setError(message(error)); }
    finally { setBusy(false); }
  }
  if (loadError) return <p role="alert">{loadError}</p>;
  if (!items) return <output>설치 목록을 불러오는 중…</output>;
  return <fieldset className="skill-manager" disabled={busy} aria-label="작업 절차 관리">
    <p>반복할 작업을 문서로 설치하고 켜면 <kbd>Ctrl+K</kbd>에서 단계별로 찾아볼 수 있습니다. 문서에 적힌 권한은 자동으로 허용되지 않습니다.</p>
    {error && <p role="alert">{error}</p>}
    {pending ? <section aria-label="설치 전 확인">
      <Introduction skill={pending.skill}/>
      <details><summary>단계 미리보기 · {pending.skill.steps.length}단계</summary><Steps skill={pending.skill}/></details>
      <div className="skill-actions">
        <button type="button" onClick={()=>{setPending(undefined);setError("");}}>설치 취소</button>
        <button type="button" className="primary" onClick={()=>void save("POST",{...pending.source,digest:pending.skill.digest,reviewed:true})}>확인하고 꺼진 상태로 설치</button>
      </div>
    </section> : <>
      <div className="skill-install">
        <label>SKILL.md 파일 선택<input type="file" accept=".md" onChange={e=>{
          const file=e.target.files?.[0];
          e.target.value="";
          if (file) void preview(file);
        }}/></label>
        <button type="button" onClick={()=>void preview()}>전시 홍보물 제작 예제 보기</button>
      </div>
      <small>AGS 문서 형식 · UTF-8 · 최대 16 KiB · 선택한 파일 한 개만 읽습니다.</small>
      <h4>설치한 절차 · {items.length}</h4>
      {!items.length && <p>설치한 절차가 없습니다.</p>}
      {items.map(item=><section key={item.id} aria-label={item.title}>
        <Introduction skill={item}/>
        <div className="skill-actions">
          {remove===item.id ? <>
            <span>이 절차를 목록에서 삭제할까요?</span>
            <button type="button" onClick={()=>setRemove("")}>취소</button>
            <button type="button" onClick={()=>void save("DELETE",{confirmed:true},item.id)}>삭제 확인</button>
          </> : <>
            <span>{item.enabled ? "켜짐 · Ctrl+K에서 검색 가능" : "꺼짐"}</span>
            <button type="button" aria-label={item.title+(item.enabled ? " 끄기" : " 켜기")}
              onClick={()=>void save("PUT",{enabled:!item.enabled},item.id)}>{item.enabled ? "끄기" : "켜기"}</button>
            <button type="button" aria-label={item.title+" 삭제"} onClick={()=>setRemove(item.id)}>삭제</button>
          </>}
        </div>
      </section>)}
    </>}
  </fieldset>;
}
