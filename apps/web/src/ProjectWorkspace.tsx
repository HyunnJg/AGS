import { ChatDialog } from "./ChatDialog.tsx";
import { WorkspacePanel } from "./WorkspacePanel.tsx";
import { documentLocation, readDocumentPosition, type DocumentLocation } from "./DocumentText.tsx";
import { SectionStateSource } from "./SectionMemory.tsx";
import { CopyText } from "./CopyText.tsx";
import { RecentAttachments } from "./RecentProjectLocations.tsx";
import type { RestorePreset } from "./TemplateChatStart.tsx";
import { SectionConversations } from "./SectionConversations.tsx";
import { ProjectChatPresets } from "./ProjectChatPresets.tsx";
import { FileWrite } from "./FileWrite.tsx";
import { DocumentExcerpt } from "./FileReferences.tsx";
import { WorkspaceActivity } from "./WorkspaceActivity.tsx";
import { WorkspaceSearch } from "./WorkspaceSearch.tsx";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { ProjectAction } from "./ProjectActions.tsx";
import type {
  DirectoryPage,
  FilePage,
  Section,
  Project,
  WorkspaceCatalog,
} from "../../../packages/contracts/src/workspace.ts";
import type { CustomPresetSummary, Session } from "../../../packages/contracts/src/sessions.ts";
import type { ProviderOption } from "../../../packages/contracts/src/providers.ts";
import { api, changeSessionSection, createSectionChat, SearchResultChanged } from "./api.ts";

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
function FileBrowser({
  token,
  project,
  current,
  section,
  refresh,
  onAttached,
  knowledge = false,
  active = true,
}: {
  onAttached?: (() => void) | undefined;
  knowledge?: boolean;
  active?: boolean;
  section: Section;
  refresh: (id: string) => Promise<void>;
  token: string;
  project: Project;
  current: Session | undefined;
}) {
  const [view, setView] = useState<View>(knowledge ? { path: "INDEX.md", position: 1, folder: false, resume: true } : top);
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
  }>();
  const [line, setLine] = useState("1");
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
    if (!active) return;
    let current = true;
    const base = { root: project.root, path: view.path };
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
  }, [active, project.id, token, view, project.root, rescan, session, section.id, knowledge]);
  const result = data?.view === view ? data : undefined;
  // Keep an open write proposal while the same file's reading position loads for another conversation.
  const editResult = data?.view.path === view.path && data.view.folder === view.folder ? data : undefined;
  const pageStart = result?.file?.start ?? view.position;
  const nextOffset = result?.dir?.next;
  const enter = (path: string, folder: boolean, position?: number, end?: number) => {
    setSaved("");
    setView({ path, folder, position: folder ? 0 : position ?? 1, resume: !folder && position === undefined, ...(end !== undefined && { end }) });
    setLine(String(position ?? 1));
  };
  const jump = (position: number) => {
    setView({
      path: view.path,
      folder: view.folder,
      position,
      ...(view.version && { version: view.version }),
    });
    setLine(String(position));
  };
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
        {!knowledge && view.path && (
          <button type="button" onClick={() => enter(view.path.split("/").slice(0, -1).join("/"), true)}>
            상위 폴더
          </button>
        )}
      </header>
      {!knowledge && (
        <>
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
            open={(hit) => {
              setSaved("");
              setView({
                path: hit.path,
                folder: false,
                position: hit.line,
                end: hit.line,
                version: hit.version,
                excerpt: hit.excerpt,
              });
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
      {!knowledge && !onAttached && project.writable && editResult && (editResult.dir || editResult.file) && (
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
          <p role="alert">{result.error}</p>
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
          </small>
          {view.excerpt && result.file.clipped && <p>검색 일치 부분 · {view.excerpt}</p>}
          <DocumentExcerpt
            key={JSON.stringify([session, project.id, project.root, section.id, view.path, result.file.version, result.file.start, view.end])}
            reading={{ location: result.location, position: result.position, rememberStart: !view.resume || !!result.resetPosition }}
            token={token}
            project={project}
            path={view.path}
            page={result.file}
            rangeEnd={view.end}
            onAttached={onAttached}
            kind={knowledge ? "knowledge" : "file"}
            session={current}
            reopen={() => enter(view.path, false, 1)}
          >
            {((knowledge && /\.md$/i.test(view.path)) ||
              view.path.split("/").at(-1)?.toLowerCase() === "index.md") && (
              <IndexLinks
                path={view.path}
                text={result.file.text}
                open={(p, line, end) => {
                  if (knowledge) setTrail((previous) => [...previous.slice(-31), { ...view, position: pageStart }]);
                  enter(p, false, line, end);
                }}
              />
            )}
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
  open: (p: string, line?: number, end?: number) => void;
}) {
  const links = new Map<string, { label: string; path: string; line?: number; end?: number }>();
  for (const match of text.matchAll(/(?<!!)\[([^\]\n]+)\]\(([^)\n]+)\)/g)) {
    const [target, anchor] = (match[2] ?? "").split("#");
    const line = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(anchor ?? "");
    const position = line ? Number(line[1]) : 1;
    const end = line?.[2] ? Number(line[2]) : undefined;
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
      links.set(`${path}#${line ? position : ""}-${end ?? ""}`, {
        label: match[1] ?? target,
        path,
        ...(line && { line: position }),
        ...(end !== undefined && { end }),
      });
    }
  }
  return (
    links.size > 0 && (
      <section className="index-links" aria-label="안내도 링크">
        {[...links].map(([key, link]) => (
          <button type="button" key={key} onClick={() => open(link.path, link.line, link.end)}>
            {link.label} · {link.path}
            {link.end !== undefined ? ` · ${link.line}–${link.end}줄` : (link.line ?? 1) > 1 && ` · ${link.line}줄`}
          </button>
        ))}
      </section>
    )
  );
}
function FolderConnection({ token, project, pickerEnabled, refresh }: {
  token: string;
  project: Project;
  pickerEnabled: boolean;
  refresh: (id: string) => Promise<void>;
}) {
  const [path, setPath] = useState(project.root ?? "");
  const [writable, setWritable] = useState(Boolean(project.writable));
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

function ProjectSelect({ projects, projectId, choose }: {
  projects: Project[];
  projectId: string;
  choose: (id: string) => void;
}) {
  return (
    <label>
      프로젝트 선택
      <select value={projectId} onChange={(e) => choose(e.target.value)}>
        {!projectId && <option value="" disabled>프로젝트 선택</option>}
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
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

export function ProjectExcerptPicker({ token, session, close }: { token: string; session: Session; close: (attached: boolean) => void }) {
  const [catalog, setCatalog] = useState<WorkspaceCatalog>();
  const [selected, setSelected] = useState(session.projectId ?? "");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api(token, "/api/projects", "GET", undefined, controller.signal)
      .then(response => response.json())
      .then(data => { if (!controller.signal.aborted) setCatalog(data); })
      .catch(e => { if (!controller.signal.aborted) setError(message(e)); });
    return () => controller.abort();
  }, [token]);
  async function refresh(id: string) {
    setCatalog(await (await api(token, "/api/projects")).json());
    setSelected(id);
  }
  const project = catalog?.projects.find(p => p.id === selected) ?? catalog?.projects[0];
  const projectSections = catalog?.sections.filter(s => s.projectId === project?.id);
  const section = projectSections?.find(s => s.id === session.sectionId) ?? projectSections?.[0];
  return <ChatDialog title="프로젝트 파일 발췌 첨부" close={() => close(false)} className="excerpt-picker">
    <div className="project-body">
      {error && <p role="alert">{error}</p>}
      {!catalog && !error && <p>프로젝트를 불러오는 중…</p>}
      {catalog && <>
        {catalog.projects.length > 0 && <ProjectSelect projects={catalog.projects} projectId={project?.id ?? ""} choose={setSelected} />}
        <ProjectCreation first={!catalog.projects.length} token={token} refresh={refresh} />
      </>}
      {catalog && project && (project.root
        ? section && <FileBrowser key={`${project.id}:${project.root}`} token={token} project={project} current={session}
            section={section} refresh={refresh} onAttached={() => close(true)} />
        : <FolderConnection key={project.id} token={token} project={project} refresh={refresh} pickerEnabled={Boolean(catalog.folderPicker)} />)}
    </div>
  </ChatDialog>;
}

export type ProjectPage = "files" | "activity" | "knowledge";
export type ProjectDestination =
  | { projectId: string; sectionId?: string; action?: ProjectAction }
  | { action: "create"; projectId?: never; sectionId?: never };

export function ProjectWorkspace({
  onCatalog,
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
  sessions,
  current,
  close,
  openSession,
  onSectionChanged,
  streaming,
}: {
  destination: ProjectDestination | undefined;
  onCatalog: (catalog: WorkspaceCatalog) => void;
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
  sessions: Session[];
  current?: Session | undefined;
  close: () => void;
  openSession: (session: Session) => void;
  onSectionChanged: (session: Session) => void;
  streaming: boolean;
}) {
  const knowledge = tab === "knowledge";
  // A direct visit to the guide only needs its document. Keep file drafts once the file page is visited.
  const [visitedFiles, setVisitedFiles] = useState(!knowledge);
  useEffect(() => {
    if (!knowledge) setVisitedFiles(true);
  }, [knowledge]);
  const [catalog, setCatalog] = useState<WorkspaceCatalog>();
  const [projectId, setProject] = useState(() => sessionStorage.getItem("ags-project") ?? ""),
    [sectionId, setSection] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const route = "/api/projects";
  // biome-ignore lint/correctness/useExhaustiveDependencies: Switching chats restores its section even when both chats belong to the same section.
  useEffect(() => {
    if (current?.projectId && current.sectionId) {
      setProject(current.projectId);
      setSection(current.sectionId);
    }
    let alive = true;
    api(token, route)
      .then((r) => r.json())
      .then((data: WorkspaceCatalog) => {
        if (!alive) return;
        setCatalog(data);
        onCatalog(data);
      })
      .catch((e) => {
        if (alive) setError(message(e));
      });
    return () => {
      alive = false;
    };
  }, [token, current?.id, current?.projectId, current?.sectionId, onCatalog]);
  useEffect(() => {
    if (!destination?.projectId) return;
    setProject(destination.projectId);
    if (destination.sectionId) setSection(destination.sectionId);
  }, [destination]);
  const selectedProject = catalog?.projects.find((p) => p.id === projectId);
  const missingDestination = catalog && destination?.projectId === projectId && !selectedProject;
  const project = selectedProject ?? (missingDestination ? undefined : catalog?.projects[0]);
  const sections = catalog?.sections.filter((s) => s.projectId === project?.id) ?? [];
  const section = sections.find((s) => s.id === sectionId) ?? sections[0];
  const layout = useRef<HTMLDivElement>(null);
  const focused = useRef<ProjectDestination>(undefined);
  useLayoutEffect(() => {
    if (!open || tab !== "files" || !catalog || !destination?.action || focused.current === destination) return;
    if (destination.action !== "create" && project?.id !== destination.projectId) return;
    const form = layout.current?.querySelector<HTMLElement>(`[data-project-action="${destination.action}"]`);
    if (!form) return;
    const management = form.closest<HTMLDetailsElement>(".project-management");
    if (management) management.open = true;
    if (form instanceof HTMLDetailsElement) form.open = true;
    const control = destination.action === "presets" ? "summary" : "input:not(:disabled)";
    (form.querySelector<HTMLElement>(control) ?? form.querySelector("summary"))?.focus();
    focused.current = destination;
  }, [open, tab, catalog, project?.id, destination]);
  function choose(id: string) {
    setProject(id);
    setSection("");
    sessionStorage.setItem("ags-project", id);
  }
  async function refresh(id: string) {
    const data = await (await api(token, route)).json();
    setCatalog(data);
    onCatalog(data);
    if (id !== project?.id) choose(id);
  }
  async function changeCurrentSection(sectionId: string | null) {
    if (!current || busy) return;
    const path = `/api/sessions/${current.id}`;
    setBusy(true);
    setError("");
    try {
      onSectionChanged(await changeSessionSection(token, current, sectionId));
    } catch (e) {
      setError(message(e));
      try {
        const data = await (await api(token, path)).json();
        onSectionChanged(data.session);
      } catch { /* Preserve the original error if the session cannot be refreshed. */ }
    } finally {
      setBusy(false);
    }
  }

  async function createSession() {
    if (!section || busy) return;
    setBusy(true);
    setError("");
    try {
      const session = await createSectionChat(token, section.id);
      openSession(session);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const folderConnection = project && <FolderConnection key={project.root} project={project} token={token}
    pickerEnabled={Boolean(catalog?.folderPicker)} refresh={refresh} />;
  return (
    <WorkspacePanel id="project-workspace" title={knowledge ? "지식 안내도" : "프로젝트 · 파일"} open={open} side={side}
      pages={{"프로젝트 파일":knowledge ? () => showProject("files") : null,
        "지식 안내도":knowledge ? null : () => showProject("knowledge"),
        "첨부 자료":current ? openReferences : undefined, "독립 검토":current ? openReview : undefined,
        "구간 요약":current?.sectionId ? openCheckpoint : undefined, "인수인계 노트":current ? openHandoff : undefined}}
      close={close} closeLabel={knowledge ? "지식 안내도 닫기" : "작업공간 닫기"} toggleSide={toggleSide}>
      {(visitedFiles || !knowledge) && <div ref={layout} className="project-body project-layout" hidden={knowledge}>
        {error && <p role="alert">{error}</p>}
        {missingDestination && <p role="alert">선택한 프로젝트를 찾을 수 없습니다. 프로젝트 목록을 확인하세요.</p>}
        {!catalog && !error && <small>불러오는 중…</small>}
        <div className="project-navigation">
          {catalog && (catalog.projects.length
            ? <ProjectSelect projects={catalog.projects} projectId={project?.id ?? ""} choose={choose} />
            : <ProjectCreation first token={token} refresh={refresh} />)}
          {project && (
            <section key={project.id}>
              <label>
                섹션 선택
                <select value={section?.id} onChange={(e) => setSection(e.target.value)}>
                  {sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="section-sessions">
                <button className="primary" type="button" disabled={busy} onClick={() => void createSession()}>
                  섹션에서 새 대화
                </button>
                {section && open && !knowledge && <SectionConversations key={section.id} section={section}
                  sessions={sessions} current={current} locked={busy || streaming}
                  changeSection={changeCurrentSection} openSession={openSession} />}
              </div>
            </section>
          )}
          {catalog && catalog.projects.length > 0 && (
            <details className="project-management">
              <summary>프로젝트 관리</summary>
              <ProjectCreation first={false} token={token} refresh={refresh} />
              {project && <div key={project.id}>
                {project.root && folderConnection}
                <details data-project-action="section">
                  <summary>새 섹션</summary>
                  <NameForm
                    label="섹션"
                    save={async (name) => {
                      const s = await (
                        await api(token, `${route}/${project.id}/sections`, "POST", { name })
                      ).json();
                      await refresh(project.id);
                      setSection(s.id);
                    }}
                  />
                </details>
                {section && <ProjectChatPresets token={token} project={project.id} section={section.id}
                  current={current} providers={providers} customPresets={customPresets} restorePreset={restorePreset} openSession={openSession} />}
              </div>}
            </details>
          )}
        </div>
        {project && (
          <section className="project-content" key={project.id}>
            <fieldset className="workspace-views" aria-label="작업공간 보기">
              <button type="button" aria-pressed={tab === "files"} onClick={() => showProject("files")}>
                파일
              </button>
              <button type="button" aria-pressed={tab === "activity"} onClick={() => showProject("activity")}>
                활동 기록
              </button>
            </fieldset>
            <div hidden={tab !== "files"}>
              {project.root
                ? section && <FileBrowser key={project.root} token={token} project={project} current={current} section={section} refresh={refresh} />
                : folderConnection}
            </div>
            {tab === "activity" && <WorkspaceActivity token={token} project={project.id} />}
          </section>
        )}
      </div>}
      <div className="project-body knowledge-body" hidden={!knowledge}>
        {error && <p role="alert">{error}</p>}
        {!catalog && !error && <small>불러오는 중…</small>}
        {project && <p>{project.name}{section && ` / ${section.name}`}</p>}
        {project?.root && section ? (
          <FileBrowser key={`${project.id}:${project.root}`} token={token} project={project}
            section={section} current={current} refresh={refresh} knowledge active={open && knowledge} />
        ) : catalog && (
          <p>{project ? "프로젝트 파일에서 작업 폴더를 연결하면 안내도를 열 수 있습니다."
            : "프로젝트 파일에서 프로젝트를 만들고 작업 폴더를 연결하세요."}</p>
        )}
      </div>
    </WorkspacePanel>
  );
}
