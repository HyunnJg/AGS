import { useEffect, useState, type ReactElement } from "react";
import type { FileActivity } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";

type Location = { path: string; start: number; end: number };

function recentLocations(rows: FileActivity[]) {
  const locations: Location[] = [];
  for (const { action, error, path, start, end } of rows) {
    if (action !== "attach" || error || !path || start === null || end === null) continue;
    if (locations.some(item => item.path === path && item.start === start && item.end === end)) continue;
    locations.push({ path, start, end });
    if (locations.length === 5) break;
  }
  return locations;
}

type ProjectProps = { token: string; project: string };

function RecentActivityChoices({ token, project, title, empty, inline = false, children }: ProjectProps & {
  inline?: boolean;
  title: string;
  empty: string;
  children: (rows: FileActivity[]) => ReactElement[];
}) {
  const [open, setOpen] = useState(inline);
  const [rows, setRows] = useState<FileActivity[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setRows(undefined);
    setError("");
    api(token, `/api/projects/${project}/activity`, "GET", undefined, controller.signal)
      .then(response => response.json())
      .then(data => {
        if (!controller.signal.aborted) setRows(data);
      })
      .catch(e => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "활동 기록을 불러오지 못했습니다.");
      });
    return () => controller.abort();
  }, [open, project, token]);

  const choices = open && rows ? children(rows) : undefined;
  const list = open && <div className="index-links">
    {error ? <p role="alert">{error}</p> : !choices ? <output>불러오는 중…</output>
      : choices.length ? choices : <small>{empty}</small>}
  </div>;
  if (inline) return <section aria-label={title}><small>{title} · 현재 폴더에서 열기</small>{list}</section>;
  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{title}</summary>
    {list}
  </details>;
}

export function RecentAttachments({ token, project, openFile, inline = false }: ProjectProps & {
  openFile: (location: Location) => void;
  inline?: boolean;
}) {
  return <RecentActivityChoices token={token} project={project} inline={inline} title="최근 첨부 위치"
    empty={inline ? "최근 첨부 기록이 없습니다." : "최근 프로젝트 활동에 첨부 기록이 없습니다."}>
    {rows => recentLocations(rows).map(location => (
      <button type="button" key={`${location.path}:${location.start}-${location.end}`} onClick={() => openFile(location)}>
        {location.path} · {location.start}–{location.end}줄
      </button>
    ))}
  </RecentActivityChoices>;
}

function recentSaveFolders(rows: FileActivity[]) {
  const folders = new Set<string>();
  for (const { action, path, error } of rows) {
    if ((action !== "create" && action !== "write") || error || !path) continue;
    folders.add(path.split("/").slice(0, -1).join("/"));
    if (folders.size === 5) break;
  }
  return [...folders];
}

export function RecentSaveFolders({ token, project, select }: ProjectProps & { select: (folder: string) => void }) {
  return <RecentActivityChoices token={token} project={project} title="최근 저장 폴더" empty="최근 프로젝트 활동에 저장 기록이 없습니다.">
    {rows => recentSaveFolders(rows).map(folder => (
      <button type="button" key={folder} onClick={() => select(folder)}>
        {folder ? `${folder}/` : "작업 폴더 최상위"}
      </button>
    ))}
  </RecentActivityChoices>;
}
