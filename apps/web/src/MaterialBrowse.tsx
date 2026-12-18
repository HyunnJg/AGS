import { useEffect, useRef, useState } from "react";
import type { DirectoryPage, MaterialOverview, Project, ProjectLocation, RecentLocation } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import type { DirectoryNavigation, DirectoryPagePosition } from "./material-location.ts";
import type { ChangeFolder } from "./MaterialSplit.tsx";

type BrowseRequest = { folder?: DirectoryPagePosition; restored?: boolean };

export function MaterialBrowse({token, project, selected, clear, open, restored, changeFolder}: {
  token: string;
  project: Project;
  selected: string;
  restored: DirectoryNavigation["restored"];
  changeFolder: ChangeFolder;
  clear: () => void;
  open: (key: string, path: string, range?: RecentLocation) => void;
}) {
  const [overview, setOverview] = useState<MaterialOverview | undefined>(restored?.overview);
  const [request, setRequest] = useState<BrowseRequest>(restored
    ? {folder:{path:restored.path,offset:restored.offset},restored:true} : {});
  const [page, setPage] = useState<DirectoryPage | undefined>(restored?.overview.directory);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const {id, root, rootKey} = project;
  const path = request.folder?.path ?? "";
  const offset = request.folder?.offset ?? 0;

  useEffect(() => {
    if (request.restored) return;
    const controller = new AbortController();
    const base = `/api/projects/${id}`;
    async function load() {
      if (!request.folder) {
        // A passive overview must not count as a folder visit or change the recent order.
        const response = await api(token, `${base}/materials`, "GET", undefined, controller.signal);
        const data: MaterialOverview = await response.json();
        if (data.rootKey !== rootKey) throw new Error("연결 폴더가 바뀌었습니다. 프로젝트 자료를 다시 열어 주세요.");
        if (!controller.signal.aborted) {
          setOverview(data);
          setPage(data.directory);
        }
      } else {
        const response = await api(token, `${base}/entries`, "POST", {...request.folder,root,rootKey}, controller.signal);
        const data: DirectoryPage = await response.json();
        if (!controller.signal.aborted) setPage(data);
      }
    }
    load().catch(e => {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "자료를 불러오지 못했습니다.");
    });
    return () => controller.abort();
  }, [id, root, rootKey, request, token]);

  function visit(folder: string, start = 0) {
    clear();
    changeFolder(folder,start);
    setError("");
    setPage(undefined);
    setRequest({folder:{path:folder,offset:start}});
    heading.current?.focus();
  }
  function item(group: string, location: ProjectLocation, range?: RecentLocation, name = location.path) {
    const folder = location.kind === "folder";
    const key = group === "entry" ? location.path : JSON.stringify([group,location.kind,location.path,range?.start,range?.end]);
    return <button type="button" key={key} className="material-item" aria-current={selected === key || undefined}
      onClick={()=>folder ? visit(location.path) : open(key,location.path,range)}>
      <WorkspaceIcon name={folder ? "files" : "document"} size={17} />
      <span>{name}{range && <small> · {range.start}–{range.end}줄</small>}</span>
      {folder && <WorkspaceIcon name="right" size={15} />}
    </button>;
  }
  const problem = error && <div role="alert">{error} <button type="button" onClick={()=>{
    setError("");
    setRequest({...request});
  }}>다시 시도</button></div>;
  if (!overview) return problem || <output>자료 목록 확인 중…</output>;
  return <div className="material-browse">
    <div>
      <section aria-label="최근 자료">
        <h4><WorkspaceIcon name="history" size={18} />최근 자료</h4>
        {overview.recent.map(range=>item("recent",{kind:"file",path:range.path},range))}
        {!overview.recent.length && <p>대화에 첨부한 파일과 줄 범위가 여기에 표시됩니다.</p>}
      </section>
      <section aria-label="즐겨찾기">
        <h4><WorkspaceIcon name="star" size={18} />즐겨찾기</h4>
        {overview.favorites.map(pin=>item("favorite",pin))}
        {!overview.favorites.length && <p>프로젝트 파일에서 별표로 고정한 파일과 폴더가 여기에 표시됩니다.</p>}
      </section>
      {overview.recentFolders.length > 0 && <section aria-label="최근 폴더">
        <h4>최근 폴더</h4>
        {overview.recentFolders.map(path=>item("folder",{kind:"folder",path}))}
      </section>}
    </div>
    <section aria-label="연결된 폴더">
      <h4 tabIndex={-1} ref={heading}><WorkspaceIcon name="files" size={18}/>연결된 폴더</h4>
      <div className="material-path">
        {path && <button type="button" onClick={()=>visit(path.split("/").slice(0,-1).join("/"))}>상위 폴더</button>}
        <span>{[root?.split(/[\\/]/).pop() || "최상위",path].filter(Boolean).join(" / ")}</span>
      </div>
      {problem || (!page ? <output>폴더 목록 확인 중…</output> : <>
        {page.entries.map(entry=>item("entry",{kind:entry.kind,path:path ? `${path}/${entry.name}` : entry.name},undefined,entry.name))}
        {!page.entries.length && <p>표시할 항목이 없습니다.</p>}
        {offset > 0 && <button type="button" onClick={()=>visit(path,Math.max(0,offset-100))}>이전 목록</button>}
        {page.next !== null && <button type="button" onClick={()=>visit(path,page.next ?? 0)}>다음 목록</button>}
      </>)}
    </section>
  </div>;
}
