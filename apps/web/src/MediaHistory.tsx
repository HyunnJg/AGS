import type { GalleryNavigation } from "./MediaNavigation.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import { imageSizes, outputLabel, qualityNames, type MediaJob, type MediaKind, type MediaMark } from "../../../packages/contracts/src/media.ts";
import { ImageThumbnail, MediaAsset } from "./MediaAsset.tsx";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";

export const statusText = { running: "생성 중", completed: "완료", failed: "생성 실패", interrupted: "중단됨" };
const dateTime = new Intl.DateTimeFormat("ko-KR", {dateStyle:"medium",timeStyle:"short"});
export const createdAt = (job: Pick<MediaJob,"created">) => dateTime.format(job.created);

export interface StudioView {
  filter: string;
  mark: MediaMark | "";
  picks: string[];
  selecting: boolean;
  comparing: boolean;
  opened: string;
  pane: "draft" | "result" | "history";
  besideDraft?: "result" | "history";
}
export const initialView: StudioView = {filter:"",mark:"",picks:[],selecting:false,comparing:false,opened:"",pane:"draft"};

export function galleryRows(jobs:MediaJob[],sessions:Session[],catalog:WorkspaceCatalog | undefined,
  filter:string,mark:StudioView["mark"]) {
  const projects = new Map(catalog?.projects.map(p => [p.id, p.name]));
  const sections = new Map(catalog?.sections.map(s => [s.id, s.name]));
  const titles = new Map(sessions.map(s => [s.id, s.title]));
  const scopes = new Map<string, string>();
  const items = jobs.map(job => {
    const {projectId,sectionId,sessionId} = job;
    const project = projectId && (projects.get(projectId) ?? projectId.slice(0,8));
    const section = sectionId && (sections.get(sectionId) ?? sectionId.slice(0,8));
    const chat = sessionId && (titles.get(sessionId) ?? sessionId.slice(0,8));
    const keys: string[] = [];
    function add(key: string, label: string) {
      keys.push(key);
      scopes.set(key, label);
    }
    if (project) add(`project:${projectId}`, `프로젝트 · ${project}`);
    if (section) add(`section:${sectionId}`, `섹션 · ${project} / ${section}`);
    if (chat) add(`session:${sessionId}`, `대화 · ${chat}`);
    if (!keys.length) add("unknown", "소속 정보 없음");
    return {job, keys, location:[project,section,chat].filter(Boolean).join(" / ") || "소속 정보 없음"};
  });
  const visible = items.filter(row => (!filter || row.keys.includes(filter)) && (!mark || row.job[mark]));
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const name of scopes.values()) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return {scopes,duplicates,visible};
}

export function MediaHistory({jobs,rows,view,change,token,kind,nav,retry,failed,section}: {
  section:string | null | undefined;
  jobs:MediaJob[];
  rows:ReturnType<typeof galleryRows>;
  view:StudioView;
  change:(patch:Partial<StudioView>)=>void;
  token:string;
  kind:MediaKind;
  nav:GalleryNavigation;
  retry:()=>void;
  failed:boolean;
}) {
  const {filter,mark,picks,opened,selecting} = view;
  const {scopes,duplicates,visible} = rows;
  const adoptedHere = !!section && filter === "section:"+section && mark === "adopted";
  function narrow(patch:Partial<StudioView>) {
    nav.reset();
    change(patch);
  }
  function toggle(id:string) {
    change({comparing:false,picks:picks.includes(id) ? picks.filter(p=>p!==id) : [...picks,id]});
  }
  return <>
    <div className="studio-meter">
      <h3>생성 기록 <small>{visible.length}건</small></h3>
      {(selecting || jobs.some(job=>job.status==="completed")) && <button type="button" aria-pressed={selecting}
        onClick={()=>{
          nav.setClip("");
          change({selecting:!selecting,comparing:false,picks:[]});
        }}>{selecting ? "선택 종료" : "비교 선택"}</button>}
    </div>
    {section && (adoptedHere || jobs.some(job=>job.adopted && job.sectionId === section)) &&
      <button type="button" aria-pressed={adoptedHere}
        onClick={()=>narrow(adoptedHere
          ? {filter:"",mark:""} : {filter:"section:"+section,mark:"adopted"})}>이 섹션 채택작</button>}
    <div className="media-filters">
      <select aria-label="기록 범위" value={filter} onChange={e => narrow({filter:e.target.value})}>
        <option value="">전체 기록</option>
        {Array.from(scopes, ([id,name]) =>
          <option key={id} value={id}>{duplicates.has(name) ? `${name} · ${id.split(":")[1]?.slice(0,6)}` : name}</option>)}
      </select>
      <select aria-label="선별 상태" value={mark} onChange={e => narrow({mark:e.target.value as StudioView["mark"]})}>
        <option value="">모든 상태</option>
        <option value="favorite">즐겨찾기</option>
        <option value="adopted">최종 채택</option>
      </select>
    </div>
    {selecting && <div className="gallery-selection">
      {["A","B"].map((name,i)=>{
        const picked = jobs.find(job=>job.id===picks[i]);
        return picked ? <button type="button" key={name} aria-label={`비교 ${name} 해제 · ${picked.title}`}
          title={picked.title} onClick={()=>toggle(picked.id)}>
          <b>{name}</b><span>{picked.title}</span>×
        </button> : <span key={name}>{name} 선택</span>;
      })}
      <button type="button" className="primary" disabled={picks.length!==2 || !jobs.length}
        onClick={()=>picks[0] && nav.open(picks[0],true)}>두 결과 비교</button>
    </div>}
    {failed && <p role="alert">생성 기록을 읽지 못했습니다. <button type="button" onClick={retry}>다시 읽기</button></p>}
    {!visible.length && !failed && <p>생성 기록이 없습니다.</p>}
    <ul className="image-jobs" data-kind={kind} ref={nav.list} aria-label="생성 기록"
      onScroll={nav.remember} onFocus={nav.remember}>
      {visible.map(({job,location})=>{
        const complete = job.status === "completed";
        const index = picks.indexOf(job.id);
        const selected = index >= 0;
        const action = selecting && complete ? selected ? "비교에서 빼기" : "비교 담기" : complete ? "결과 열기" : "작업 열기";
        const image = job.options && "quality" in job.options ? job.options : undefined;
        const size = image?.size?.replace("x","×");
        const spec = [job.aspectRatio,job.options && outputLabel(job.options)].filter(Boolean).join(" · ");
        const detail = [job.model,statusText[job.status],spec,size].filter(Boolean).join(" · ");
        const caption = image?.size && image.size===imageSizes(job.model,job.aspectRatio)[1]
          ? `${job.aspectRatio} · 크게 · ${qualityNames[image.quality]}` : size ? `${job.aspectRatio} · ${size}` : spec;
        const flags = [job.favorite && "즐겨찾기",job.adopted && "최종 채택"].filter(Boolean).join(" · ");
        const time = createdAt(job);
        return <li key={job.id} data-id={job.id} aria-current={job.id === opened || undefined}>
          <button className="gallery-card" type="button" aria-label={action+" · "+job.title}
            aria-description={[flags,location,detail,time].filter(Boolean).join(" · ")}
            title={[job.title,location,detail,time].join("\n")}
            disabled={selecting && (!complete || (!selected && picks.length===2))}
            aria-pressed={selecting && complete ? selected : undefined}
            onClick={()=>selecting ? toggle(job.id) : nav.open(job.id)}>
            <span className="gallery-frame">
              {complete && kind==="image" ? <ImageThumbnail job={job} token={token}/> :
                <WorkspaceIcon name={kind} size={25}/>}
              {flags && <span className="gallery-flags" data-favorite={job.favorite} title={flags}>
                {job.favorite && <WorkspaceIcon name="star" size={14}/>}
                {job.adopted && <WorkspaceIcon name="check" size={16}/>}
              </span>}
              {selecting && complete && <span className="gallery-pick">{selected ? (index===0 ? "A" : "B") : "+"}</span>}
            </span>
            <strong>{job.title}</strong>
            <small data-status={job.status}>{kind==="video" ? detail : complete ? caption || time : statusText[job.status]}</small>
          </button>
          {kind==="video" && complete && !selecting && <>
            {nav.clip===job.id && <MediaAsset token={token} kind={kind} job={job} thumbnail/>}
            <button type="button" className="gallery-play" aria-description={job.title}
              onClick={()=>nav.setClip(nav.clip===job.id ? "" : job.id)}>
              {nav.clip===job.id ? "미리보기 닫기" : "영상 미리보기"}
            </button>
          </>}
        </li>;
      })}
    </ul>
  </>;
}
