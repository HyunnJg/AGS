import { useEffect, useState } from "react";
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

export function RecentAttachments({ token, project, openFile }: {
  token: string;
  project: string;
  openFile: (location: Location) => void;
}) {
  const [open, setOpen] = useState(false);
  const [locations, setLocations] = useState<Location[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLocations(undefined);
    setError("");
    api(token, `/api/projects/${project}/activity`, "GET", undefined, controller.signal)
      .then(response => response.json())
      .then(rows => {
        if (!controller.signal.aborted) setLocations(recentLocations(rows));
      })
      .catch(e => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "첨부 위치를 불러오지 못했습니다.");
      });
    return () => controller.abort();
  }, [open, project, token]);

  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>최근 첨부 위치</summary>
    {open && <div className="index-links">
      {error ? <p role="alert">{error}</p> : !locations ? <output>불러오는 중…</output>
        : locations.length === 0 ? <small>최근 프로젝트 활동에 첨부 기록이 없습니다.</small>
        : locations.map(location => (
          <button type="button" key={`${location.path}:${location.start}-${location.end}`}
            onClick={() => openFile(location)}>
            {location.path} · {location.start}–{location.end}줄
          </button>
        ))}
    </div>}
  </details>;
}
