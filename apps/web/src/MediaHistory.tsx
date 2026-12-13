import { useLayoutEffect, useRef, useState } from "react";
import { outputLabel, type MediaJob, type MediaKind, type MediaMark } from "../../../packages/contracts/src/media.ts";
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
  comparing: boolean;
  opened: string;
  pane: "draft" | "result" | "history";
}
export const initialView: StudioView = {filter:"",mark:"",picks:[],comparing:false,opened:"",pane:"draft"};

export function MediaHistory({jobs, sessions, catalog, view, change, token, kind, positions, retry, failed, section}: {
  section:string | null | undefined;
  jobs: MediaJob[];
  sessions: Session[];
  catalog?: WorkspaceCatalog;
  view: StudioView;
  change: (patch: Partial<StudioView>) => void;
  token: string;
  kind: MediaKind;
  positions: {current:Record<MediaKind,number>};
  retry: () => void;
  failed: boolean;
}) {
  const {filter,mark,picks,opened,pane} = view;
  const adoptedHere = !!section && filter === "section:"+section && mark === "adopted";
  const [clip,setClip] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const loaded = jobs.length > 0;
  useLayoutEffect(() => {
    if (loaded && list.current && (pane === "history" || list.current.clientHeight)) {
      list.current.scrollTop = positions.current[kind];
    }
  }, [loaded,kind,positions,pane]);
  function narrow(patch: Partial<StudioView>) {
    positions.current[kind] = 0;
    if (list.current) list.current.scrollTop = 0;
    setClip("");
    change(patch);
  }
  function open(id: string, comparing = false) {
    setClip("");
    change({opened:id, comparing, pane:"result"});
  }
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
  return <>
    <h3>생성 기록 <small>{visible.length}건</small></h3>
    {section && (adoptedHere || jobs.some(job=>job.adopted && job.sectionId === section)) &&
      <button type="button" aria-pressed={adoptedHere}
        onClick={()=>narrow(adoptedHere
          ? {filter:"",mark:""} : {filter:"section:"+section,mark:"adopted"})}>이 섹션 채택작</button>}
    <select aria-label="기록 범위" value={filter} onChange={e => narrow({filter:e.target.value})}>
      <option value="">전체 기록</option>
      {Array.from(scopes, ([id,name]) =>
        <option key={id} value={id}>{duplicates.has(name) ? `${name} · ${id.split(":")[1]?.slice(0,6)}` : name}</option>)}
    </select>
    <div className="media-filters">
      <select aria-label="선별 상태" value={mark} onChange={e => narrow({mark:e.target.value as StudioView["mark"]})}>
        <option value="">모든 상태</option>
        <option value="favorite">즐겨찾기</option>
        <option value="adopted">최종 채택</option>
      </select>
      {picks.length > 0 && <button type="button" onClick={() => change({picks:[],comparing:false})}>비교 비우기</button>}
    </div>
    {picks.length === 1 && <small>비교할 결과를 하나 더 담으세요.</small>}
    {loaded && picks.length === 2 && <button type="button" className="primary" onClick={() => picks[0] && open(picks[0],true)}>두 결과 비교</button>}
    {failed && <p role="alert">생성 기록을 읽지 못했습니다. <button type="button" onClick={retry}>다시 읽기</button></p>}
    {!visible.length && !failed && <p>생성 기록이 없습니다.</p>}
    <ul className="image-jobs" ref={list} aria-label="생성 기록" onScroll={e => {
      if (e.currentTarget.clientHeight) positions.current[kind] = e.currentTarget.scrollTop;
    }}>{visible.map(({job,location}) => {
      const index = picks.indexOf(job.id);
      return (
      <li key={job.id} aria-current={job.id === opened || undefined}>
        <div className="media-summary">
          {job.status === "completed" && kind === "image" && <ImageThumbnail job={job} token={token} />}
          <div>
            <small>{createdAt(job)}</small>
            <strong>{job.title}</strong>
            {(job.favorite || job.adopted) && <span>{[job.favorite && "★ 즐겨찾기",job.adopted && "✓ 최종 채택"].filter(Boolean).join(" · ")}</span>}
          </div>
        </div>
        <small>{location}</small>
        <small>{job.model} · {statusText[job.status]}{job.aspectRatio && ` · ${job.aspectRatio}`}
          {job.options && ` · ${outputLabel(job.options)}`}</small>
        {job.status !== "completed" && <button type="button" aria-description={job.title} onClick={() => open(job.id)}>작업 열기</button>}
        {job.status === "completed" && <>
          {kind === "video" && clip === job.id && <MediaAsset token={token} kind={kind} job={job} thumbnail />}
          <div className="media-row-actions">
            <button type="button" aria-description={job.title} onClick={() => open(job.id)}>결과 열기</button>
            <button type="button" aria-description={job.title} disabled={index < 0 && picks.length >= 2}
              aria-pressed={index >= 0} onClick={() => change({comparing:false,
                picks:index < 0 ? [...picks,job.id] : picks.filter(id=>id!==job.id)})}>
              {index < 0 ? "비교 담기" : `비교 ${index === 0 ? "A" : "B"} 해제`}
            </button>
            {kind === "video" && <button type="button" aria-description={job.title}
              onClick={() => setClip(clip === job.id ? "" : job.id)}>{clip === job.id ? "미리보기 닫기" : "영상 미리보기"}</button>}
          </div>
        </>}
      </li>);
    })}</ul>
  </>;
}
