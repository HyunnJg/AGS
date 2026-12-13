import { useState } from "react";
import type { MediaJob } from "../../../packages/contracts/src/media.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";

export const statusText = { running: "생성 중", completed: "완료", failed: "생성 실패", interrupted: "중단됨" };
const dateTime = new Intl.DateTimeFormat("ko-KR", {dateStyle:"medium",timeStyle:"short"});
export const createdAt = (job: MediaJob) => dateTime.format(job.created);

export function MediaHistory({jobs, sessions, catalog, opened, open, stop, retry, failed}: {
  jobs: MediaJob[];
  sessions: Session[];
  catalog?: WorkspaceCatalog;
  opened: string;
  open: (id: string) => void;
  stop?: (id: string) => void;
  retry: () => void;
  failed: boolean;
}) {
  const [filter, setFilter] = useState("");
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
  const visible = filter ? items.filter(row => row.keys.includes(filter)) : items;
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const name of scopes.values()) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return <>
    <h3>생성 기록 <small>{visible.length}건</small></h3>
    <select aria-label="기록 범위" value={filter} onChange={e => setFilter(e.target.value)}>
      <option value="">전체 기록</option>
      {Array.from(scopes, ([id,name]) =>
        <option key={id} value={id}>{duplicates.has(name) ? `${name} · ${id.split(":")[1]?.slice(0,6)}` : name}</option>)}
    </select>
    {failed && <p role="alert">생성 기록을 읽지 못했습니다. <button type="button" onClick={retry}>다시 읽기</button></p>}
    {!visible.length && !failed && <p>생성 기록이 없습니다.</p>}
    <ul className="image-jobs" aria-label="생성 기록">{visible.map(({job,location}) =>
      <li key={job.id} aria-current={job.id === opened || undefined}>
        <small>{createdAt(job)}</small>
        <strong>{job.title}</strong>
        <small>{location}</small>
        <small>{job.model} · {statusText[job.status]}</small>
        {job.status === "running" && stop && <button type="button" onClick={() => stop(job.id)}>수신 중단</button>}
        {job.status === "completed" && <button type="button" aria-description={job.title} onClick={() => open(job.id)}>결과 열기</button>}
      </li>)}</ul>
  </>;
}
