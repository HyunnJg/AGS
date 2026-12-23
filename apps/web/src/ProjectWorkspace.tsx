import { ProjectSelect } from "./ProjectSelect.tsx";
import { type ReadState, useRetryableRead } from "./useRetryableRead.ts";
import { isWorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { FolderDropNotice, type FolderDrop } from "./FolderStart.tsx";
import { WorkspacePanel } from "./WorkspacePanel.tsx";
import { documentLocation, readDocumentPosition, type DocumentLocation } from "./DocumentText.tsx";
import { SectionStateSource } from "./SectionMemory.tsx";
import { CopyText } from "./CopyText.tsx";
import { RecentAttachments } from "./RecentProjectLocations.tsx";
import { LocationShortcuts } from "./ProjectShortcuts.tsx";
import type { RestorePreset } from "./TemplateChatStart.tsx";
import { ProjectChatPresets } from "./ProjectChatPresets.tsx";
import { FileWrite } from "./FileWrite.tsx";
import { DocumentExcerpt } from "./FileReferences.tsx";
import { MaterialSplit, type ChangeFolder } from "./MaterialSplit.tsx";
import type { DirectoryNavigation } from "./material-location.ts";
import { MaterialBrowse } from "./MaterialBrowse.tsx";
import { WorkspaceSearch, fileSearchScope, searchResultKey, type SearchBookmark, type SearchReturn } from "./WorkspaceSearch.tsx";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type Ref } from "react";
import type { ProjectAction } from "./ProjectActions.tsx";
import type {
  DirectoryPage,
  SearchHit,
  FilePage,
  Section,
  Project,
  WorkspaceCatalog,
} from "../../../packages/contracts/src/workspace.ts";
import type { CustomPresetSummary, Session } from "../../../packages/contracts/src/sessions.ts";
import type { ProviderOption } from "../../../packages/contracts/src/providers.ts";
import { api, SearchResultChanged } from "./api.ts";

function message(e: unknown) {
  return e instanceof Error ? e.message : "작업공간을 열 수 없습니다.";
}
function NameForm({ label, save }: { label: string; save: (name: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      await save(name.trim());
      setName("");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit}>
      <label>
        {label} 이름
        <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <button type="submit" disabled={busy || !name.trim()}>
        {label} 만들기
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
type View = {
  path: string;
  folder: boolean;
  position: number;
  end?: number;
  version?: string;
  excerpt?: string;
  resume?: boolean;
};
const top: View = { path: "", folder: true, position: 0 };
export type FileStart = {
  projectId: string; root: string; rootKey: string; path: string;
  folder?: boolean; range?: { start: number; end: number };
};
type MaterialProject = { token: string; project: Project; section: Section; session: Session; directory: DirectoryNavigation };

export function MaterialFiles({token, project, section, session, directory}: MaterialProject) {
  const props = {token, project, section, current:session};
  const restored = directory.restored?.tab === "files" ? directory.restored : undefined;
  return <MaterialSplit label="파일" directory={directory} tab="files"
    list={(selected, select, changeFolder) => <FileBrowser {...props}
      materials={{mode:"list",selected,select,changeFolder,restored}} />}
    detail={path => <FileBrowser {...props} materials={{mode:"reader",path}} />} />;
}

function searchView(hit: SearchHit, end: number): View {
  return {path:hit.path, folder:false, position:hit.line, end, version:hit.version, excerpt:hit.excerpt};
}

export function MaterialFileSearch({token, project, section, session, searchReturn, directory}: MaterialProject & {
  searchReturn: SearchReturn;
}) {
  // Restoring a result list never opens a file. A fresh click checks the recorded version.
  const scope = fileSearchScope(session,project.rootKey);
  const previous = project.rootKey && searchReturn.previous?.scope === scope ? searchReturn.previous : undefined;
  const restored = directory.restored?.tab === "search" ? directory.restored : undefined;
  const [opened,setOpened] = useState<{view:View; bookmark?:SearchBookmark}>();
  return <MaterialSplit label="검색 결과" previous={previous} directory={directory} tab="search"
    list={(selected,select,changeFolder) => <WorkspaceSearch token={token} project={project} folder=""
      inline={{
        selected, previous, restoring:!!restored, opened:!!opened,
        clear:()=>{
          select("");
          setOpened(undefined);
          searchReturn.clear();
        },
        browse: !previous && <MaterialBrowse token={token} project={project} selected={selected}
          restored={restored} changeFolder={changeFolder}
          clear={()=>{ select(""); setOpened(undefined); }}
          open={(key,path,range)=>{
            select(key,key===path);
            setOpened({view:{path,folder:false,position:range?.start ?? 1,
              ...(range ? {end:range.end} : {resume:true})}});
          }} />,
      }}
      open={(hit,end,page)=>{
        const key = searchResultKey(hit,end);
        const top = select(key);
        setOpened({view:searchView(hit,end),bookmark:{...page,scope,selected:key,top}});
      }}/>}
    detail={()=>opened && <FileBrowser token={token} project={project} section={section} current={session}
      materials={{mode:"reader",path:opened.view.path,view:opened.view}}
      onDraftReturn={()=>searchReturn.finish(opened.bookmark)}/>} />;
}

export function MaterialGuide({token, project, section, session}: MaterialProject) {
  return <div className="material-reader material-guide">
    <FileBrowser token={token} project={project} section={section} current={session} knowledge materials={{mode:"guide"}}/>
  </div>;
}

function FileBrowser({
  materials,
  initialFile,
  token,
  project,
  current,
  section,
  refresh,
  onAttached,
  onDraftReturn,
  knowledge = false,
  active = true,
}: {
  materials?: {mode:"guide"} | {mode:"list"; selected:string; select:(path:string, directoryFile?:boolean)=>void;
    changeFolder:ChangeFolder; restored:DirectoryNavigation["restored"]} | {mode:"reader"; path:string; view?:View};
  onAttached?: (() => void) | undefined;
  onDraftReturn?: (() => void) | undefined;
  initialFile?: FileStart;
  knowledge?: boolean;
  active?: boolean;
  section: Section;
  refresh?: (id: string) => Promise<void>;
  token: string;
  project: Project;
  current: Session | undefined;
}) {
  const restored = materials?.mode === "list" ? materials.restored : undefined;
  const [initialView] = useState<View>(restored ? {path:restored.path,position:restored.offset,folder:true}
    : materials?.mode==="reader" ? materials.view ?? {path:materials.path, position:1, folder:false, resume:true}
    : initialFile ? {path:initialFile.path, position:initialFile.folder ? 0 : initialFile.range?.start ?? 1,
        folder:!!initialFile.folder, ...(initialFile.range && {end:initialFile.range.end})}
    : knowledge ? { path: "INDEX.md", position: 1, folder: false, resume: true } : top);
  const [view, setView] = useState(initialView);
  const [trail, setTrail] = useState<View[]>([]);
  const [saved, setSaved] = useState("");
  const [data, setData] = useState<{
    view: View;
    rescan: number;
    dir?: DirectoryPage;
    file?: FilePage;
    location?: DocumentLocation | undefined;
    position?: ReturnType<typeof readDocumentPosition>;
    resetPosition?: boolean;
    error?: string;
    stale?: boolean;
  } | undefined>(restored ? {view:initialView,rescan:0,dir:restored.overview.directory} : undefined);
  const [line, setLine] = useState(String(view.position || 1));
  const session = current?.id;
  const readingScope = JSON.stringify([session, section.id]);
  const [previousScope, setPreviousScope] = useState(readingScope);
  if (previousScope !== readingScope) {
    setPreviousScope(readingScope);
    if (!view.folder) {
      setView({ path: view.path, folder: false, position: 1, resume: true });
      setLine("1");
      setTrail([]);
    }
  }
  const [rescan, setRescan] = useState(0);
  useEffect(() => {
    if (!active || (restored && view === initialView && !rescan)) return;
    let current = true;
    const base = { root: project.root, path: view.path, rootKey:initialFile?.rootKey ?? project.rootKey };
    async function load() {
      if (view.folder) {
        const dir = await (await api(token, `/api/projects/${project.id}/entries`, "POST", { ...base, offset: view.position })).json();
        if (current) setData({ view, rescan, dir });
        return;
      }
      const location = await documentLocation(session, knowledge, [project.id, project.root ?? "", section.id, view.path]);
      if (!current) return;
      let position = view.resume ? readDocumentPosition(location) : undefined;
      const read = async (start: number, version?: string): Promise<FilePage> => {
        const response = await api(token, `/api/projects/${project.id}/file`, "POST", { ...base, start, version });
        return response.json();
      };
      let file: FilePage;
      let resetPosition = false;
      try {
        file = await read(position?.start ?? view.position, position?.version ?? view.version);
      } catch (e) {
        if (!position || !(e instanceof SearchResultChanged) || !current) throw e;
        position = undefined;
        resetPosition = true;
        file = await read(1);
      }
      if (current) {
        setData({ view, rescan, file, location, position, resetPosition });
        if (position || resetPosition) setLine(previous => previous === String(view.position) ? String(file.start) : previous);
      }
    }
    void load()
      .catch((e) => {
        if (current) {
          setData((previous) => ({
            ...(previous?.view === view && previous.dir ? { dir: previous.dir } : {}),
            view,
            rescan,
            error: message(e),
            stale: e instanceof SearchResultChanged,
          }));
        }
      });
    return () => {
      current = false;
    };
  }, [active, project.id, token, view, project.root, project.rootKey, rescan, session, section.id, knowledge, initialFile?.rootKey, restored, initialView]);
  const result = data?.view === view ? data : undefined;
  // Keep an open write proposal while the same file's reading position loads for another conversation.
  const editResult = data?.view.path === view.path && data.view.folder === view.folder ? data : undefined;
  const pageStart = result?.file?.start ?? view.position;
  const nextOffset = result?.dir?.next;
  const enter = (path: string, folder: boolean, position?: number, end?: number, version?: string) => {
    if (materials?.mode==="list") {
      materials.select(folder ? "" : path, !folder);
      if (!folder) return;
      materials.changeFolder(path,0);
    }
    setSaved("");
    setView({ path, folder, position: folder ? 0 : position ?? 1, resume: !folder && position === undefined,
      ...(end !== undefined && { end }), ...(version && { version }) });
    setLine(String(position ?? 1));
  };
  const jump = (position: number) => {
    if (materials?.mode==="list") {
      materials.select("");
      materials.changeFolder(view.path,position);
    }
    setView({
      path: view.path,
      folder: view.folder,
      position,
      ...(view.version && { version: view.version }),
    });
    setLine(String(position));
  };
  const links = (!materials || materials.mode==="guide") && result?.file && ((knowledge && /\.md$/i.test(view.path)) ||
    view.path.split("/").at(-1)?.toLowerCase() === "index.md") && (
    <IndexLinks
      path={view.path}
      text={result.file.text}
      open={(p, line, end, version) => {
        if (knowledge) setTrail((previous) => [...previous.slice(-31), { ...view, position: pageStart }]);
        enter(p, false, line, end, version);
      }}
    />
  );
  return (
    <section className="file-browser" aria-label={knowledge ? "지식 문서" : "작업 파일"}>
      <header>
        <strong>{view.path || "작업 폴더"}</strong>
        {result?.file && <span><CopyText key={view.path} text={view.path} label="상대 경로 복사" /></span>}
        {knowledge && trail.length > 0 && (
          <button
            type="button"
            onClick={() => {
              const previous = trail[trail.length - 1];
              if (!previous) return;
              setTrail(trail.slice(0, -1));
              setView(previous);
              setLine(String(previous.position));
            }}
          >
            이전 문서
          </button>
        )}
        {knowledge && (trail.length > 0 || pageStart > 1) && (
          <button
            type="button"
            onClick={() => {
              setTrail([]);
              enter("INDEX.md", false, 1);
            }}
          >
            처음 안내도
          </button>
        )}
        {result?.dir && !result.error && (
          <button type="button" disabled={result.rescan !== rescan} onClick={() => setRescan((n) => n + 1)}>
            {result.rescan === rescan ? "폴더 목록 새로고침" : "목록 읽는 중…"}
          </button>
        )}
        {!knowledge && materials?.mode!=="reader" && view.path && (
          <button type="button" onClick={() => enter(view.path.split("/").slice(0, -1).join("/"), true)}>
            상위 폴더
          </button>
        )}
      </header>
      {!knowledge && !materials && refresh && (
        <>
          {project.rootKey && <LocationShortcuts key={JSON.stringify([project.rootKey,view.path,view.folder])}
            token={token} project={project}
            current={result && !result.error ? {path:view.path,kind:view.folder ? "folder" : "file"} : undefined}
            choose={item => enter(item.path,item.kind === "folder",1)} />}
          {!onAttached && <SectionStateSource
            key={section.id}
            token={token}
            project={project}
            section={section}
            path={view.path}
            file={result?.file}
            refresh={refresh}
          />}
          <WorkspaceSearch
            token={token}
            project={project}
            folder={view.folder ? view.path : view.path.split("/").slice(0, -1).join("/")}
            open={(hit, end) => {
              setSaved("");
              setView(searchView(hit,end));
              setLine(String(hit.line));
            }}
          />
          <RecentAttachments
            key={view.folder ? "" : view.path}
            token={token}
            project={project.id}
            openFile={({ path, start, end }) => enter(path, false, start, end)}
          />
        </>
      )}
      {!knowledge && !materials && !onAttached && project.writable && editResult && (editResult.dir || editResult.file) && (
        <FileWrite
          key={`${view.path}:${editResult.file?.version ?? "directory"}`}
          token={token}
          project={project}
          path={view.path}
          session={current?.id}
          version={editResult.file?.version ?? null}
          saved={(p) => {
            enter(p, false, 1);
            setSaved(p);
          }}
        />
      )}
      {saved === view.path && saved && <output>저장했습니다 · {saved}</output>}
      {!result && <output>불러오는 중…</output>}
      {result?.error && (
        <>
          <p role="alert">{knowledge && view.version && result.stale
            ? "안내도에 기록한 버전과 현재 원본이 다릅니다. 최신 파일에서 근거를 다시 확인하세요."
            : result.error}</p>
          {knowledge && view.path === "INDEX.md" && (
            <small>연결한 작업 폴더의 INDEX.md가 지식 안내도의 시작 문서입니다.</small>
          )}
          {(result.stale || (view.end !== undefined && view.position > 1)) && (
            <button type="button" onClick={() => enter(view.path, false, 1)}>
              최신 파일 1줄부터 열기
            </button>
          )}
          <button type="button" onClick={() => setRescan((n) => n + 1)}>
            다시 읽기
          </button>
        </>
      )}
      {result?.dir && (
        <>
          <ul>
            {result.dir.entries.map((e) => (
              <li key={e.name}>
                <button
                  type="button"
                  aria-current={materials?.mode==="list" && materials.selected === [view.path,e.name].filter(Boolean).join("/") || undefined}
                  onClick={() => enter([view.path, e.name].filter(Boolean).join("/"), e.kind === "folder")}
                >
                  {e.name}
                  {e.kind === "folder" ? "/" : ""}
                </button>
              </li>
            ))}
          </ul>
          {!result.dir.entries.length && <small>표시할 항목이 없습니다.</small>}
          {view.position > 0 && (
            <button type="button" onClick={() => jump(Math.max(0, view.position - 100))}>
              이전 목록
            </button>
          )}
          {nextOffset != null && (
            <button type="button" onClick={() => jump(nextOffset)}>
              다음 목록
            </button>
          )}
        </>
      )}
      {result?.file && (
        <>
          <small>
            {result.file.total
              ? `${result.file.start}–${result.file.end} / ${result.file.total}줄`
              : "빈 파일"}
            {knowledge && view.version && ` · 기록한 버전 ${result.file.version.slice(0, 8)}`}
            {materials?.mode==="reader" && view.version && ` · 검색한 버전 ${result.file.version.slice(0, 8)}`}
          </small>
          {view.excerpt && result.file.clipped && <p>검색 일치 부분 · {view.excerpt}</p>}
          {materials?.mode==="guide" && links}
          <DocumentExcerpt
            key={JSON.stringify([session, project.id, project.root, section.id, view.path, result.file.version, result.file.start, view.end])}
            reading={{ location: result.location, position: result.position, rememberStart: !view.resume || !!result.resetPosition }}
            token={token}
            project={project}
            path={view.path}
            page={result.file}
            rangeEnd={view.end}
            onAttached={onAttached}
            onDraftReturn={onDraftReturn}
            completionSection={!knowledge && !materials && !onAttached ? section.id : undefined}
            kind={knowledge ? "knowledge" : "file"}
            session={current}
            reopen={() => enter(view.path, false, 1)}
          >
            {materials?.mode!=="guide" && links}
          </DocumentExcerpt>
          {knowledge && !current && <small>대화를 열면 선택한 줄을 지식 발췌로 추가할 수 있습니다.</small>}
          {result.file.clipped && <small>긴 줄은 앞 2,048자까지 표시합니다.</small>}
          {result.file.total > 0 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                jump(Number(line));
              }}
            >
              <label>
                시작 줄
                <input
                  type="number"
                  required
                  min="1"
                  max={result.file.total}
                  value={line}
                  onChange={(e) => setLine(e.target.value)}
                />
              </label>
              <button type="submit">줄 이동</button>
              {result.file.start > 1 && (
                <button type="button" onClick={() => jump(Math.max(1, pageStart - 80))}>
                  이전 줄
                </button>
              )}
              {result.file.end < result.file.total && (
                <button type="button" onClick={() => jump(pageStart + 80)}>
                  다음 줄
                </button>
              )}
            </form>
          )}
        </>
      )}
    </section>
  );
}
function IndexLinks({
  path,
  text,
  open,
}: {
  path: string;
  text: string;
  open: (p: string, line?: number, end?: number, version?: string) => void;
}) {
  const links = new Map<string, { label: string; path: string; line?: number; end?: number; version?: string }>();
  for (const match of text.matchAll(/(?<!!)\[([^\]\n]+)\]\(([^)\n]+)\)/g)) {
    const destination = match[2] ?? "";
    const titleStart = destination.search(/\s+"sha256:/i);
    const version = titleStart < 0 ? undefined : /^"sha256:([a-f\d]{64})"$/i
      .exec(destination.slice(titleStart).trim())?.[1]?.toLowerCase();
    const [target, anchor, extra] = (titleStart < 0 ? destination : destination.slice(0, titleStart)).split("#");
    const line = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(anchor ?? "");
    if (titleStart >= 0 && (!version || !line || extra !== undefined)) continue;
    const position = line ? Number(line[1]) : 1;
    const end = line?.[2] ? Number(line[2]) : version ? position : undefined;
    if (
      !Number.isSafeInteger(position) ||
      (end !== undefined && (!Number.isSafeInteger(end) || end < position))
    )
      continue;
    if (!target || /[:\\]/.test(target) || target.startsWith("/")) continue;
    const parts = path.split("/").slice(0, -1);
    let valid = true;
    for (const p of target.split("/")) {
      if (p === "..") {
        if (!parts.length) {
          valid = false;
          break;
        }
        parts.pop();
      } else if (p && p !== ".") parts.push(p);
    }
    if (valid && parts.length) {
      const path = parts.join("/");
      links.set(`${path}#${line ? position : ""}-${end ?? ""}:${version ?? ""}`, {
        label: match[1] ?? target,
        path,
        ...(line && { line: position }),
        ...(end !== undefined && { end }),
        ...(version && { version }),
      });
    }
  }
  return (
    links.size > 0 && (
      <section className="index-links" aria-label="안내도 링크">
        {[...links].map(([key, link]) => (
          <button type="button" key={key} onClick={() => open(link.path, link.line, link.end, link.version)}>
            {link.label} · {link.path}
            {link.end !== undefined ? ` · ${link.line}–${link.end}줄` : (link.line ?? 1) > 1 && ` · ${link.line}줄`}
          </button>
        ))}
      </section>
    )
  );
}
function FolderConnection({ token, project, pickerEnabled, refresh, drop }: {
  drop?: FolderDrop;
  token: string;
  project: Project;
  pickerEnabled: boolean;
  refresh: (id: string) => Promise<void>;
}) {
  const [path, setPath] = useState(drop?.path ?? project.root ?? "");
  const [writable, setWritable] = useState(!drop && Boolean(project.writable));
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const picker = useRef<AbortController | null>(null);
  useEffect(() => () => picker.current?.abort(), []);
  async function browse() {
    const controller = new AbortController();
    picker.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await api(token, "/api/projects/pick-folder", "POST", undefined, controller.signal);
      const result: { path: string | null } = await response.json();
      if (result.path && !controller.signal.aborted) setPath(result.path);
    } catch (e) {
      if (!controller.signal.aborted) setError(message(e));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  async function link(path: string | null) {
    setBusy(true);
    setError("");
    try {
      await api(token, `/api/projects/${project.id}/root`, "PUT", {
        path,
        previous: project.root,
        writable: path !== null && writable,
      });
      await refresh(project.id);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details data-project-action="folder" open={!project.root}>
      <summary>{project.root ? "연결 폴더 변경" : "작업 폴더 연결"}</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = path.trim();
          const cleaned =
            trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')
              ? trimmed.slice(1, -1)
              : trimmed;
          void link(cleaned);
        }}
      >
        {drop && <>
          <FolderDropNotice drop={drop} />
          {project.root && <p className="folder-drop-notice">연결하면 이 프로젝트의 모든 섹션에서 기존 폴더({project.root})가 바뀝니다.</p>}
        </>}
        <label>
          작업 폴더 절대 경로
          <input required disabled={busy} value={path} onChange={(e) => setPath(e.target.value)} />
        </label>
        {pickerEnabled && <button type="button" disabled={busy} onClick={() => void browse()}>폴더 찾아보기…</button>}
        <label className="match-case">
          <input type="checkbox" checked={writable} onChange={(e) => setWritable(e.target.checked)} />
          승인형 저장 허용
        </label>
        <button type="submit" disabled={busy || !path.trim()}>
          {writable ? "승인형 저장으로 연결" : "읽기 전용 연결"}
        </button>
        {project.root && (
          <button disabled={busy} type="button" onClick={() => void link(null)}>
            연결 해제
          </button>
        )}
      </form>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

function ProjectCreation({ first, token, refresh }: {
  first: boolean;
  token: string;
  refresh: (id: string) => Promise<void>;
}) {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  async function create(route: string, body: { name?: string }) {
    setCreating(true);
    setError("");
    try {
      const project = await (await api(token, route, "POST", body)).json();
      await refresh(project.id);
    } finally {
      setCreating(false);
    }
  }
  const nameForm = <NameForm label="프로젝트" save={name => create("/api/projects", { name })} />;
  if (first) return (
    <fieldset className="first-project" data-project-action="create" disabled={creating} aria-label="첫 프로젝트 시작">
      <section>
        <h3>내 폴더 연결</h3>
        <p>프로젝트 이름을 정한 뒤 작업 폴더와 연결 권한을 선택하세요.</p>
        {nameForm}
      </section>
      <section>
        <h3>전시 준비 예제</h3>
        <p>작업실 저장 폴더 옆에 전시 자료를 복사하고 읽기 전용으로 연결합니다.</p>
        <button type="button" onClick={() => void create("/api/projects/example", {}).catch(e => setError(message(e)))}>
          예제 프로젝트로 둘러보기
        </button>
        {error && <p role="alert">{error}</p>}
      </section>
    </fieldset>
  );
  return (
    <details data-project-action="create">
      <summary>새 프로젝트</summary>
      {nameForm}
    </details>
  );
}

export function ProjectListStatus({ state, attempt, missing, reload, ref }: {
  state: ReadState;
  attempt: number;
  missing: string | undefined;
  reload: () => void;
  ref: Ref<HTMLButtonElement>;
}) {
  const waiting = !missing && state === "loading";
  return <>
    {missing ? <p role="alert">{missing}</p>
      : state === "failed" ? <p role="alert">프로젝트 목록을 불러오지 못했습니다.</p>
      : <output>{waiting ? "프로젝트 목록을 불러오는 중…" : "프로젝트 목록 조회가 지연되고 있습니다."}</output>}
    {(!waiting || attempt > 0) && <button type="button" ref={ref} aria-disabled={waiting} onClick={waiting ? undefined : reload}>
      프로젝트 목록 다시 불러오기
    </button>}
  </>;
}

export function ProjectExcerptPicker({ token, session, close, initialFile }: {
  token: string; session: Session; close: (attached: boolean) => void; initialFile?: FileStart;
}) {
  const [catalog, setCatalog] = useState<WorkspaceCatalog>();
  const [selected, setSelected] = useState(session.projectId ?? "");
  const retry = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const read = useRetryableRead<WorkspaceCatalog>(token, "/api/projects", data => {
    if (!isWorkspaceCatalog(data)) throw new Error();
    restoreFocus.current = retry.current?.matches(":focus") ?? false;
    setCatalog(data);
  });
  async function refresh(id: string) {
    setSelected(id);
    read.refresh();
  }
  const ready = read.state === "ready";
  const project = ready ? catalog?.projects.find(p => p.id === selected) : undefined;
  // Only a manually chosen project outside this conversation can use its first section.
  const sectionId = selected === session.projectId ? session.sectionId : undefined;
  const section = project && catalog?.sections.find(s => s.projectId === project.id && (!sectionId || s.id === sectionId));
  const missing = !ready ? undefined
    : selected && !project ? "선택한 프로젝트를 찾을 수 없습니다."
    : sectionId && !section ? "선택한 섹션을 찾을 수 없습니다." : undefined;
  const changed = initialFile && (project?.id !== initialFile.projectId ||
    project.root !== initialFile.root || project.rootKey !== initialFile.rootKey);
  useLayoutEffect(() => {
    if (!ready || missing || !restoreFocus.current) return;
    restoreFocus.current = false;
    const dialog = body.current?.closest("dialog");
    // Direct file links have no project picker. Their search fields can be inside closed details.
    (body.current?.querySelector<HTMLElement>(":scope > label > select, .first-project input") ??
      dialog?.querySelector<HTMLButtonElement>(".dialog-top button"))?.focus();
  }, [ready, missing]);

  return <ChatDialog title="프로젝트 파일 발췌 첨부" close={() => close(false)} className="excerpt-picker">
    <div ref={body} className="project-body">
      {ready && catalog && !initialFile && catalog.projects.length > 0 &&
        <ProjectSelect projects={catalog.projects} projectId={project?.id ?? ""} choose={setSelected} />}
      {(!ready || missing) && <ProjectListStatus ref={retry} state={read.state} attempt={read.attempt}
        missing={missing} reload={read.refresh} />}
      {ready && catalog && !missing && !initialFile &&
        <ProjectCreation first={!catalog.projects.length} token={token} refresh={refresh} />}
      {project && section && (changed
        ? <p role="alert">연결 폴더가 바뀌었습니다. 닫고 다시 검색하세요.</p>
        : project.root
          ? <FileBrowser key={`${project.id}:${project.root}`} token={token} project={project} current={session}
              section={section} refresh={refresh} onAttached={() => close(true)} initialFile={initialFile} />
          : <FolderConnection key={project.id} token={token} project={project} refresh={refresh} pickerEnabled={Boolean(catalog?.folderPicker)} />)}
    </div>
  </ChatDialog>;
}

export type ProjectPage = "files" | "knowledge";
export type ProjectDestination =
  | { projectId: string; sectionId?: string; action?: ProjectAction; drop?: FolderDrop }
  | { action: "create"; projectId?: never; sectionId?: never };

export function ProjectWorkspace({
  sectionNames,
  onCatalog,
  openActivity,
  referenceCount,
  destination,
  open,
  tab,
  showProject,
  openReview,
  openReferences,
  openCheckpoint,
  openHandoff,
  side,
  toggleSide,
  token,
  providers,
  customPresets,
  restorePreset,
  current,
  close,
  openSession,
}: {
  destination: ProjectDestination | undefined;
  sectionNames: ReadonlyMap<string, string>;
  onCatalog: (catalog: WorkspaceCatalog) => void;
  openActivity: (project: string) => void;
  referenceCount: number | undefined;
  token: string;
  open: boolean;
  tab: ProjectPage;
  showProject: (page: ProjectPage) => void;
  openReview: () => void;
  openReferences: () => void;
  openCheckpoint: () => void;
  openHandoff: (() => void) | undefined;
  side: boolean;
  toggleSide: () => void;
  providers: ProviderOption[];
  customPresets: CustomPresetSummary[];
  restorePreset: RestorePreset;
  current?: Session | undefined;
  close: () => void;
  openSession: (session: Session) => void;
}) {
  const knowledge = tab === "knowledge";
  // A direct visit to the guide only needs its document. Keep file drafts once the file page is visited.
  const [visitedFiles, setVisitedFiles] = useState(!knowledge);
  useEffect(() => {
    if (!knowledge) setVisitedFiles(true);
  }, [knowledge]);
  const [catalog, setCatalog] = useState<WorkspaceCatalog>();
  const conversation = JSON.stringify([current?.id, current?.projectId, current?.sectionId]);
  function target(revision: number) {
    const projectId = destination?.projectId ?? current?.projectId ?? sessionStorage.getItem("ags-project") ?? "";
    const sectionId = destination?.sectionId ?? (projectId === current?.projectId ? current.sectionId : null) ?? "";
    return { conversation, destination, revision, projectId, sectionId };
  }
  const [selection, setSelection] = useState(() => target(0));
  const { projectId, sectionId, revision } = selection;
  // Resolve a new destination before any child can read a file using the old selection.
  if (selection.conversation !== conversation || selection.destination !== destination) {
    const switched = selection.conversation !== conversation;
    // An unassigned chat has no replacement for the section open beside it.
    if (destination || (switched && current?.projectId)) setSelection(target(revision + 1));
    else setSelection({ ...selection, conversation, destination, revision: switched ? revision + 1 : revision });
  }
  useEffect(() => {
    if (destination?.projectId) sessionStorage.setItem("ags-project", destination.projectId);
  }, [destination]);

  const route = "/api/projects";
  const [loaded, setLoaded] = useState<number>();
  const ready = loaded === revision;
  const retry = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement>(null);
  const read = useRetryableRead<WorkspaceCatalog>(token, open && !ready ? route : null, data => {
    if (!isWorkspaceCatalog(data)) throw new Error();
    returnFocus.current = retry.current?.matches(":focus") ? retry.current.closest("dialog")?.querySelector("header h2") ?? null : null;
    setCatalog(data);
    onCatalog(data);
    setLoaded(revision);
  }, String(revision));

  const creating = destination?.action === "create";
  const project = creating ? undefined : projectId
    ? catalog?.projects.find(p => p.id === projectId) : catalog?.projects[0];
  const sections = catalog?.sections.filter(s => s.projectId === project?.id) ?? [];
  const section = sectionId ? sections.find(s => s.id === sectionId) : sections[0];
  const missing = !ready || creating ? undefined
    : projectId && !project ? "선택한 프로젝트를 찾을 수 없습니다."
    : sectionId && !section ? "선택한 섹션을 찾을 수 없습니다." : undefined;
  const action = destination?.projectId && destination.projectId !== project?.id ? undefined : destination?.action;
  const sectionName = section && (sectionNames.get(section.id) ?? section.name);
  const layout = useRef<HTMLDivElement>(null);
  const focused = useRef<ProjectDestination>(undefined);
  useLayoutEffect(() => {
    if (!open || !ready || missing) return;
    returnFocus.current?.focus();
    returnFocus.current = null;
    if (tab !== "files" || !destination?.action || focused.current === destination) return;
    if (destination.action !== "create" && project?.id !== destination.projectId) return;
    const form = layout.current?.querySelector<HTMLElement>(`[data-project-action="${destination.action}"]`);
    if (!form) return;
    if (form instanceof HTMLDetailsElement) form.open = true;
    const control = destination.action === "presets" ? "summary" : "input:not(:disabled)";
    (form.querySelector<HTMLElement>(control) ?? form.querySelector("summary"))?.focus();
    focused.current = destination;
  }, [open, ready, missing, tab, project?.id, destination]);

  // A successful write has already happened. Only its follow-up GET is retryable.
  async function refresh(id: string, createdSection?: string) {
    if (id !== project?.id) sessionStorage.setItem("ags-project", id);
    setSelection(previous => previous.revision !== revision ? previous : {
      ...previous, revision: revision + 1, projectId: id,
      sectionId: createdSection ?? (id === project?.id ? sectionId : ""),
    });
  }
  function reload() {
    if (missing) setLoaded(undefined);
    read.refresh();
  }
  const drop = destination?.projectId === project?.id && destination?.action === "folder" ? destination.drop : undefined;
  const folderConnection = project && <FolderConnection key={JSON.stringify([project.root,project.rootKey,project.writable,drop])} project={project} token={token} drop={drop}
    pickerEnabled={Boolean(catalog?.folderPicker)} refresh={async id => {
      await refresh(id);
      if (drop) showProject("files");
    }} />;
  return (
    <WorkspacePanel id="project-workspace" title={knowledge ? "지식 안내도" : "프로젝트 · 파일"} open={open} side={side}
      referenceCount={referenceCount}
      pages={{"프로젝트 파일":knowledge ? () => showProject("files") : null,
        "지식 안내도":knowledge ? null : () => showProject("knowledge"),
        "첨부 자료":current ? openReferences : undefined, "독립 검토":current ? openReview : undefined,
        "구간 요약":current?.sectionId ? openCheckpoint : undefined, "인수인계 노트":current ? openHandoff : undefined}}
      close={close} toggleSide={toggleSide}>
      {(!ready || missing) && <div className="project-body">
        <ProjectListStatus ref={retry} state={read.state} attempt={read.attempt} missing={missing} reload={reload} />
      </div>}
      {(visitedFiles || !knowledge) && <div ref={layout} className="project-body project-layout" hidden={knowledge || !ready || !!missing}>
        {project && section && <p className="project-breadcrumb"
          data-project={project.id} data-section={section.id}>
          <span>{project.name}</span> / <span>{sectionName}</span>
        </p>}
        {ready && catalog && !missing && (!catalog.projects.length || creating) && <ProjectCreation first={!catalog.projects.length} token={token}
          refresh={async id => { await refresh(id); showProject("files"); }} />}
        {ready && project && section && action === "section" && <details key={`section-${project.id}`} data-project-action="section" open>
          <summary>새 섹션</summary>
          <NameForm label="섹션" save={async name => {
            const created = await (await api(token, `${route}/${project.id}/sections`, "POST", {name})).json();
            await refresh(project.id, created.id);
            showProject("files");
          }} />
        </details>}
        {ready && project && section && action === "presets" && <ProjectChatPresets key={`presets-${project.id}`} token={token}
          project={project.id} section={section.id} current={current} providers={providers}
          customPresets={customPresets} restorePreset={restorePreset} openSession={openSession} />}
        {project && section && (
          <section className="project-content" key={project.id}>
            <button className="project-activity-link" type="button" aria-haspopup="dialog" onClick={() => openActivity(project.id)}>
              프로젝트 활동 보기
            </button>
            {project.root && action === "folder" && folderConnection}
            {project.root
              ? <FileBrowser key={project.root} token={token} project={project} current={current} section={section} refresh={refresh} active={ready} />
              : folderConnection}
          </section>
        )}
      </div>}
      <div className="project-body knowledge-body" hidden={!knowledge || !ready || !!missing}>
        {project && <p>{project.name}{section && ` / ${sectionName}`}</p>}
        {project?.root && section ? (
          <FileBrowser key={`${project.id}:${project.root}`} token={token} project={project}
            section={section} current={current} refresh={refresh} knowledge active={ready && open && knowledge} />
        ) : catalog && (
          <p>{project ? "프로젝트 파일에서 작업 폴더를 연결하면 안내도를 열 수 있습니다."
            : "프로젝트 파일에서 프로젝트를 만들고 작업 폴더를 연결하세요."}</p>
        )}
      </div>
    </WorkspacePanel>
  );
}
