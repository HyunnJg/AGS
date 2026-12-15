import { useEffect, useRef, useState, type ReactNode } from "react";
import { skillByteLimit, type InstalledSkill, type SkillDestination, type SkillPositionUpdate, type SkillPreview, type SkillSource, type SkillSummary } from "../../../packages/contracts/src/document-skills.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { SkillAdoption } from "./MediaAdoptions.tsx";
import { useFileReferences } from "./FileReferences.tsx";
import { referenceLocation, referenceVersionLabel } from "./reference-location.ts";
import "./document-skills.css";

const path="/api/settings/skills";
const message=(error:unknown)=>error instanceof Error ? error.message : "작업 절차를 불러오지 못했습니다.";

export function useSkillList(token:string,enabledOnly:boolean,session="") {
  const [items,setItems]=useState<InstalledSkill[]>();
  const [error,setError]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    setItems(undefined); setError("");
    const query=enabledOnly ? "?enabled=1"+(session ? "&session="+session : "") : "";
    api(token,path+query,"GET",undefined,signal)
      .then(response=>response.json()).then(rows=>{ if (!signal.aborted) setItems(rows); })
      .catch(error=>{ if (!signal.aborted) setError(message(error)); });
    return ()=>controller.abort();
  },[token,enabledOnly,session]);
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
  image:"미디어 작업실 · 이미지",video:"미디어 작업실 · 영상",review:"독립 검토",record:"채택 기록",
};
export type SkillPosition={id:string; index?:number};
type Editor=Exclude<SkillDestination,"record">;
type Navigate=(destination:Editor,index:number,ids:string[])=>void;
type Reader={token:string; session:string; busy:boolean;
  scope:string; save:(index:number|null)=>void;
  open:(destination:SkillDestination,index:number,ids:string[])=>Promise<void>};

function StepActions({reader,destination,index,children}:{
  reader:Reader; destination:SkillDestination; index:number; children:ReactNode;
}) {
  const {token,session,busy,open}=reader;
  const [picking,setPicking]=useState(false);
  const [ids,setIds]=useState<string[]>([]);
  const [notice,setNotice]=useState("");
  const {refs,loaded,error}=useFileReferences(token,picking ? session : undefined);
  const picker=useRef<HTMLFieldSetElement>(null);
  useEffect(()=>{
    if (picking && (loaded || error)) picker.current?.focus();
  },[picking,loaded,error]);
  const recording=destination==="record";
  const needsChat=(destination==="review" || recording) && !session;
  const chosen=refs.filter(ref=>!ref.paused && ids.includes(ref.id));
  const missing=chosen.length!==ids.length;
  async function enter() {
    setNotice("");
    try { await open(destination,index,chosen.map(ref=>ref.id)); }
    catch (e) { setNotice(message(e)); }
  }
  return <>
    {picking ? <details><summary>입력·예상 결과·권한 확인</summary>{children}</details> : children}
    {picking && <fieldset ref={picker} tabIndex={-1} className="skill-references" disabled={busy}>
      <legend>{destinations[destination]}에 쓸 발췌</legend>
      {error ? <p role="alert">{error}</p> : !loaded ? <output>첨부 자료 확인 중…</output> : !refs.length
        ? <small>대화 입력창의 ＋에서 먼저 발췌를 첨부하세요.</small>
        : refs.map(ref=><div key={ref.id}>
          <label><input type="checkbox" checked={ids.includes(ref.id)} disabled={ref.paused}
            onChange={e=>{
              setNotice("");
              setIds(e.target.checked ? [...ids,ref.id] : ids.filter(id=>id!==ref.id));
            }}/>
            <span>{ref.kind==="knowledge" ? "지식" : "파일"} · {referenceLocation(ref).location}
              {referenceVersionLabel(ref,refs)}{ref.paused && " · 참조 꺼짐"}</span>
          </label>
          {!ref.paused && ids.includes(ref.id) && <pre>{ref.text}</pre>}
        </div>)}
      {missing && <small>사용할 수 없는 발췌가 있습니다. 선택을 취소하고 다시 고르세요.</small>}
    </fieldset>}
    {notice && <p role="alert">{notice}</p>}
    <div className="skill-actions">
      <button type="button" className="primary" disabled={busy || needsChat || (picking && (!!error || missing || !ids.length))}
        onClick={enter}>{recording ? "채택작 고르기" : !picking ? destinations[destination]+" 열기" :
          ids.length ? `발췌 ${ids.length}개로 열기` : "선택한 발췌로 열기"}</button>
      {session && !recording && <button type="button" disabled={busy} onClick={()=>{
        setPicking(!picking); setIds([]); setNotice("");
      }}>{picking ? "선택 취소" : "대화 발췌 선택"}</button>}
    </div>
    {needsChat && <small>대화를 먼저 열어 주세요.</small>}
  </>;
}

function Steps({skill,initial,reader}:{
  skill:SkillPreview; initial?:number; reader?:Reader;
}) {
  const [index,setIndex]=useState(initial ?? 0);
  const step=skill.steps[index];
  const here=skill.resumeStep===index;
  const destination=step.destination;
  const selected=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    // On return from the record editor, the parent dialog opens in its own effect.
    if (initial!==undefined) queueMicrotask(()=>selected.current?.focus());
  },[initial]);
  const info=<dl>
    <dt>입력</dt><dd>{step.input}</dd>
    <dt>예상 결과</dt><dd>{step.output}</dd>
    <dt>문서에 적힌 필요 권한</dt><dd>{step.permission}</dd>
    {destination && !reader && <><dt>연결 화면</dt><dd>{destinations[destination]}</dd></>}
  </dl>;
  return <section aria-label="단계 미리보기" className="skill-steps">
    <ol>{skill.steps.map((row,i)=><li key={row.title}>
      <button type="button" ref={i===index ? selected : null} disabled={reader?.busy} aria-pressed={i===index} onClick={()=>setIndex(i)}>
        <span>{i+1}</span>{row.title}
      </button>
    </li>)}</ol>
    <div aria-live="polite">
      <h4>{step.title}</h4>
      {destination && reader ? <StepActions key={index} reader={reader} destination={destination} index={index}>{info}</StepActions> : info}
      {reader?.session && <div className="skill-position">
        <small>{skill.resumeStep===undefined ? `${reader.scope}에서 Ctrl+K로 이어갑니다.`
          : here ? "위치를 지워도 채택 기록은 남습니다." : `저장하면 다음에 ${index+1}단계부터 이어갑니다.`}</small>
        <button type="button" disabled={reader.busy} onClick={()=>reader.save(here ? null : index)}>
          {here ? "저장 위치 지우기" : "이 단계 저장하고 닫기"}
        </button>
      </div>}
    </div>
  </section>;
}

export function SkillReader({token,position,session,sectionId,navigate,close}:{
  token:string; position:SkillPosition; session:string; sectionId:string|null; navigate:Navigate; close:()=>void;
}) {
  const {id,index}=position;
  const [skill,setSkill]=useState<SkillPreview>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [record,setRecord]=useState<{step:number;open:boolean}>();
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState("");
  const checking=useRef<AbortController | null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    api(token,path+"/"+id+(session ? "?session="+session : ""),"GET",undefined,signal).then(response=>response.json())
      .then(data=>{ if (!signal.aborted) setSkill(data); })
      .catch(error=>{ if (!signal.aborted) setError(message(error)); });
    return ()=>{ controller.abort(); checking.current?.abort(); };
  },[token,id,session]);
  async function save(step:number|null) {
    if (!session || !skill || saving || busy) return;
    setNotice(""); setSaving(true);
    try {
      const body:SkillPositionUpdate={session,sectionId,digest:skill.digest,step,previous:skill.resumeStep ?? null};
      await api(token,path+"/"+id+"/position","PUT",body);
      if (step!==null) { close(); return; }
      const cleared={...skill};
      delete cleared.resumeStep;
      setSkill(cleared);
    } catch(error) {setNotice(message(error));}
    finally {setSaving(false);}
  }
  async function open(destination:SkillDestination,step:number,ids:string[]) {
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
      if (destination==="record") { setRecord({step,open:true}); return; }
      if (ids.length) {
        const refs:FileReference[]=await (await api(token,`/api/sessions/${session}/references`,"GET",undefined,controller.signal)).json();
        if (controller.signal.aborted) return;
        if (ids.some(id=>!refs.some(ref=>ref.id===id && !ref.paused)))
          throw new Error("발췌가 삭제되었거나 참조가 꺼졌습니다. 선택을 취소하고 다시 고르세요.");
      }
      navigate(destination,step,ids);
    } catch(error) {
      if (!controller.signal.aborted) throw error;
    } finally { checking.current=null; setBusy(false); }
  }
  if (record?.open && skill) return <SkillAdoption token={token} session={session} sectionId={sectionId}
    skillId={id} step={record.step} digest={skill.digest} close={()=>setRecord({...record,open:false})}/>;
  return <ChatDialog title="작업 절차" className="skill-reader" close={close} pending={saving}>
    {error ? <p role="alert">{error}</p> : skill ? <>
      <Introduction skill={skill}/>
      <p className="skill-note">{skill.resumeStep===undefined ? "초안은 유지됩니다." : `${skill.resumeStep+1}단계가 저장돼 있습니다.`} 생성·전송은 별도로 승인하세요.</p>
      <Steps skill={skill} initial={record?.step ?? index ?? skill.resumeStep}
        reader={{token,session,busy:busy || saving,open,save,scope:sectionId ? "같은 섹션" : "이 대화"}}/>
      {notice && <p role="alert">{notice}</p>}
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
      {items.some(item=>item.enabled) && <small>절차를 끄거나 삭제하면 이어갈 위치가 지워집니다. 채택 기록은 남습니다.</small>}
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
