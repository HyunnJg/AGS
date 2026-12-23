import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isSessionList, type Session } from "../../../packages/contracts/src/sessions.ts";
import { isWebLinkList, newWebLinkInput, type WebLink } from "../../../packages/contracts/src/web-links.ts";
import { isWorkspaceCatalog, type Project, type Section, type WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { useRetryableRead } from "./useRetryableRead.ts";
import { MaterialSearch, MaterialSummaries, useMaterialTabs } from "./MaterialDiscovery.tsx";
import { MaterialFiles, MaterialGuide, ProjectListStatus } from "./ProjectWorkspace.tsx";
import { fileSearchScope, type SearchReturn } from "./WorkspaceSearch.tsx";
import { restoreDirectory, type DirectoryNavigation } from "./material-location.ts";
import { AttachedReferences, type useFileReferences } from "./FileReferences.tsx";
import { ChatDialog } from "./ChatDialog.tsx";
import { githubDocument, type GitHubDocument } from "../../../packages/contracts/src/github-document.ts";
import { GitHubCompare } from "./GitHubCompare.tsx";
import { GitHubConnection } from "./GitHubConnection.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import { pullRequest } from "../../../packages/contracts/src/pr-review.ts";
import { PrReview } from "./PrReview.tsx";

type Page = { kind: "edit"; link?: WebLink } | { kind: "delete" | "excerpt" | "preview" | "github"; link: WebLink };
const accessLabels = { cli:"GitHub CLI", connected:"비공개 연결됨", temporary:"이번 실행만 연결됨", rejected:"재인증 필요", disconnected:"연결 해제됨" };
const connected = (link: WebLink) => link.github === "cli" || link.github === "connected" || link.github === "temporary";

function sameSource(current: WebLink, original: WebLink) {
  return current.id === original.id && current.revision === original.revision &&
    current.name === original.name && current.url === original.url && current.github === original.github &&
    current.githubAccount?.id === original.githubAccount?.id && current.githubAccount?.login === original.githubAccount?.login;
}

function WebActions({error, children}: {error: string; children: ReactNode}) {
  const actions = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (error) actions.current?.scrollIntoView({block:"nearest"});
  }, [error]);
  return <div ref={actions}>
    {error && <p role="alert">{error}</p>}
    <div className="web-actions">{children}</div>
  </div>;
}

type MaterialProps = {
  token: string;
  session: Session;
  openFolder: () => void;
  openCheckpoint: () => void;
  searchReturn: SearchReturn;
  directoryMemory: DirectoryNavigation["memory"];
  references: ReturnType<typeof useFileReferences>;
  onCatalog: (catalog: WorkspaceCatalog) => void;
};

function LinkOptions({link, github, choose}: {link: WebLink; github: boolean; choose: (page: Page) => void}) {
  const id = useId();
  const label = link.name + " 링크 옵션";
  return <>
    <button type="button" aria-label={label} title="링크 옵션" aria-haspopup="dialog"
      className="link-more" popoverTarget={id}>⋯</button>
    <dialog id={id} aria-label={label} className="link-options" popover="auto"
      onToggle={event => {
        if (event.currentTarget.matches(":popover-open")) event.currentTarget.querySelector("button")?.focus({preventScroll:true});
      }}>
      {github && <button type="button" onClick={() => choose({kind:"excerpt",link})}>발췌 가져오기</button>}
      <button type="button" onClick={() => choose({kind:"edit",link})}>수정</button>
      <button type="button" onClick={() => choose({kind:"delete",link})}>삭제</button>
    </dialog>
  </>;
}

const materialTabs = [["search","검색"],["files","파일"],["web","웹 링크"],
  ["attach","첨부"],["checkpoint","구간 요약"],["knowledge","개념 안내도"]] as const;

function ProjectMaterials({ token, session, openFolder, openCheckpoint, onCatalog, references, pending, children, focused, searchReturn, directoryMemory }: MaterialProps & {
  pending: boolean; children: ReactNode; focused: boolean;
}) {
  const filesButton = useRef<HTMLButtonElement>(null);
  const [scope,setScope] = useState<{project:Project; section:Section; directory:DirectoryNavigation}>();
  const [missing,setMissing] = useState<string>();
  const retry = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const { id, projectId, sectionId, sectionRevision } = session;
  const [previousSearch] = useState(searchReturn.previous?.scope);
  const explicitTab = useRef(false);
  const read = useRetryableRead(token, "/api/projects", async (catalog,signal) => {
    // Check the current connection before sending any remembered relative path.
    if (!isWorkspaceCatalog(catalog)) throw new Error();
    const project = catalog.projects.find(item => item.id === projectId);
    const section = catalog.sections.find(item => item.id === sectionId && item.projectId === projectId);
    if (!project || !section) {
      setMissing(!project ? "선택한 프로젝트를 찾을 수 없습니다." : "선택한 섹션을 찾을 수 없습니다.");
      return;
    }
    const scope = fileSearchScope({id,projectId,sectionId,sectionRevision}, project.rootKey);
    const place = directoryMemory.current;
    let restored: DirectoryNavigation["restored"];
    if (place && place.scope === scope && project.rootKey && !explicitTab.current && previousSearch !== scope) {
      // A missing folder or page returns to the normal, fresh overview.
      restored = await restoreDirectory(token, project, place, signal).catch(() => undefined);
      if (signal.aborted) return;
    }
    if (!restored || explicitTab.current) directoryMemory.current = undefined;
    restoreFocus.current = retry.current?.matches(":focus") ?? false;
    setScope({project,section,directory:{scope,memory:directoryMemory,restored:explicitTab.current ? undefined : restored}});
    onCatalog(catalog);
  });
  const project = scope?.project;
  const initial = project?.root ? scope?.directory.restored?.tab ?? "search"
    : read.state === "loading" && !read.attempt ? "loading" : "web";
  const {tab,show,visited} = useMaterialTabs<typeof materialTabs[number][0] | "loading">(initial);
  const showFolder = tab==="files" || tab==="web" || tab==="search" || (!project?.root && tab!=="attach");
  useLayoutEffect(() => {
    // The search field or restored file may already have taken focus.
    if (scope && restoreFocus.current && document.activeElement === document.body) {
      filesButton.current?.closest("fieldset")?.querySelector<HTMLButtonElement>("[aria-pressed=true]")?.focus();
    }
  },[scope]);
  function selectTab(key: typeof materialTabs[number][0]) {
    explicitTab.current = true;
    show(key);
  }
  function showFiles() {
    selectTab("files");
    filesButton.current?.focus({preventScroll:true});
  }
  return <div className="material-layout" data-focused={focused || undefined}>
    <div className="material-nav" hidden={focused}>
      <strong>{session.sectionLabel}</strong>
      <fieldset aria-label="자료 종류">
        {materialTabs.map(([key,label]) =>
          <button type="button" key={key} aria-pressed={tab===key} disabled={pending} aria-label={label}
            ref={key==="files" ? filesButton : undefined}
            aria-description={key==="attach" && references.loaded ? `첨부 자료 ${references.refs.length}개` : undefined}
            onClick={()=>selectTab(key)}>
            <WorkspaceIcon name={key} size={18}/>{label}
            {key==="attach" && references.loaded && <small>{references.refs.length}</small>}
          </button>)}
      </fieldset>
    </div>
    <div className="material-body">
      {!focused && showFolder && <section className="material-folder" aria-label="작업 폴더">
        {!project ? <ProjectListStatus ref={retry} state={read.state} attempt={read.attempt} missing={missing}
          reload={()=>{ setMissing(undefined); read.refresh(); }} />
          : <>
            <WorkspaceIcon name="files" size={18}/>
            {project.root ? <><span title={project.root}>{project.root}</span>
              <small>{project.writable ? "승인 후 저장" : "읽기 전용"}</small></>
              : <span>연결된 작업 폴더가 없습니다.</span>}
            <button type="button" disabled={pending} onClick={openFolder}>{project.root ? "연결 폴더 변경" : "작업 폴더 연결"}</button>
          </>}
      </section>}
      <div className="material-page" hidden={tab!=="files"}>
        {visited.has("files") && scope && (scope.project.root
          ? <MaterialFiles token={token} session={session} {...scope}/>
          : <p className="material-empty">작업 폴더를 연결하면 파일을 골라 필요한 줄을 첨부할 수 있습니다.</p>)}
      </div>
      <div className="material-page web-workspace" hidden={tab!=="web"} onFocusCapture={()=>{
        // Editing a link on the fallback page also counts as choosing that tab.
        if (!project && !explicitTab.current) selectTab("web");
      }}>{children}</div>
      <div className="material-page" hidden={tab!=="attach"}>
        <AttachedReferences split token={token} session={session.id} references={references} openFiles={showFiles}/>
      </div>
      <div className="material-page" hidden={tab!=="checkpoint"}>
        {visited.has("checkpoint") && <MaterialSummaries token={token} session={session.id} edit={openCheckpoint}/>}
      </div>
      <div className="material-page" hidden={tab!=="search"}>
        {visited.has("search") && scope && <MaterialSearch token={token} session={session}
          scope={scope} refs={references.refs} openFiles={showFiles} searchReturn={searchReturn}/>}
      </div>
      <div className="material-page" hidden={tab!=="knowledge"}>
        {visited.has("knowledge") && scope && (project?.root
          ? <MaterialGuide token={token} session={session} {...scope}/>
          : <p className="material-empty">작업 폴더의 INDEX.md에서 개념 안내도를 시작합니다.</p>)}
      </div>
    </div>
  </div>;
}

export function WebWorkspace({ token, session, insert, close, ...materials }: MaterialProps & {
  insert: (text: string) => void; close: () => void;
}) {
  const path = `/api/projects/${session.projectId}/sections/${session.sectionId}/web-links` as const;
  const [links, setLinks] = useState<WebLink[]>();
  const [page, setPage] = useState<Page>();
  const [review,setReview]=useState<WebLink>();
  const [comparison, setComparison] = useState<{link: WebLink; document: GitHubDocument}>();
  const [excerpt, setExcerpt] = useState("");
  const [citation, setCitation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<HTMLDivElement>(null);
  const source = page?.link;
  const preview = source ? `${excerpt.trim()}\n출처 · ${source.name}\n${source.url}` : "";

  const list = useRetryableRead(token, page || comparison || review ? null : path, rows => {
    if (!isWebLinkList(rows)) throw new Error();
    setLinks(rows);
  });
  useEffect(() => {
    if (page || comparison || review) {
      active.current?.querySelector<HTMLElement>("input, textarea, button")?.focus();
    }
  }, [page, comparison, review]);

  function back() {
    setReview(undefined);
    setComparison(undefined);
    setCitation("");
    setPage(undefined);
    setLinks(undefined);
    setExcerpt("");
    setError("");
  }
  async function addExcerpt(link: WebLink, value: string) {
    if (pending) return;
    setError("");
    setPending(true);
    // Both reads must finish before inserting. Do not keep the modal locked indefinitely.
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    const read = async (url: string): Promise<unknown> =>
      (await api(token, url, "GET", undefined, controller.signal)).json();
    try {
      const [sessions, current] = await Promise.all([read("/api/sessions"), read(path)]);
      controller.signal.throwIfAborted();
      if (!active.current) return;
      if (!isSessionList(sessions) || !isWebLinkList(current)) throw new Error();
      if (!sessions.some(s => s.id === session.id && s.projectId === session.projectId &&
        s.sectionId === session.sectionId && s.sectionRevision === session.sectionRevision)) {
        setError("대화 소속이 바뀌었습니다. 발췌를 복사한 뒤 대화를 다시 열어 주세요.");
      } else if (!current.some(item => sameSource(item, link))) {
        setError("출처 링크나 연결 상태가 바뀌었습니다. 발췌를 복사한 뒤 목록에서 다시 확인하세요.");
      } else {
        insert(value);
      }
    } catch {
      setError(controller.signal.aborted ? "대화와 출처 확인이 지연돼 중단했습니다. 다시 시도하세요."
        : "대화와 출처를 확인하지 못했습니다. 다시 시도하세요.");
    } finally {
      clearTimeout(timer);
      controller.abort();
      setPending(false);
    }
  }
  async function submit(form: HTMLFormElement) {
    if (!page || page.kind === "github" || pending) return;
    if (page.kind === "preview") return addExcerpt(page.link, preview);
    setError("");
    setPending(true);
    try {
      if (page.kind === "edit") {
        const input = newWebLinkInput(Object.fromEntries(new FormData(form)));
        if (!input) throw new Error("이름과 HTTPS 주소를 확인하세요. 로그인 정보나 인증 토큰이 든 주소는 제외하세요.");
        if (source) await api(token, `${path}/${source.id}`, "PUT", { ...input, revision: source.revision });
        else await api(token, path, "POST", input);
      } else if (page.kind === "delete") {
        await api(token, `${path}/${page.link.id}`, "DELETE", { revision: page.link.revision });
      } else if (page.kind === "excerpt") {
        if (excerpt.trim()) setPage({kind:"preview", link:page.link});
        return;
      }
      back();
    } catch (e) {
      setError(e instanceof Error ? e.message : "자료 모음을 확인할 수 없습니다.");
    } finally { setPending(false); }
  }
  const cancel = () => { setCitation(""); setError(""); };
  const documents = links?.map(link => ({link,doc:githubDocument(link.url)}));
  function group(label: string, github: boolean) {
    const items = documents?.filter(({doc}) => !!doc === github);
    if (!items?.length) return null;
    return <section className="source-group" aria-label={label}>
      <h3><WorkspaceIcon name={github ? "knowledge" : "web"} size={18} />{label}</h3>
      <ul>{items.map(({link,doc}) => <li key={link.id}>
        <div className="source-info">
          <a href={link.url} target="_blank" rel="noopener noreferrer">
            <strong>{link.name} <span aria-hidden="true">↗</span></strong>
            <small>{doc ? `${doc.repository} / ${doc.path}${new URL(link.url).hash}` : link.url}</small>
          </a>
          {doc ? <div className="source-meta">
            <span title={doc.commit}>고정본 · {doc.commit.slice(0,10)}</span>
            <span className={link.github && !connected(link) ? "needs-access" : undefined}>
              {link.github ? accessLabels[link.github] : "인증 없이 대조"}
              {link.githubAccount && ` · @${link.githubAccount.login}`}
            </span>
          </div> : <small>브라우저에서 열기 · 버전 미고정</small>}
        </div>
        <div className="web-actions">
          {doc && (!link.github || connected(link)) && <button type="button" title="GitHub에서 고정본과 기본 브랜치의 문서를 읽습니다"
            onClick={() => setComparison({link, document:doc})}>최신본 대조</button>}
          {doc && <button type="button" onClick={() => setPage({kind:"github",link})}>
            {connected(link) ? "연결 관리" : "비공개 연결"}</button>}
          {pullRequest(link.url) && <button type="button" onClick={()=>setReview(link)}>Codex 검토</button>}
          {!doc && <button type="button" onClick={() => setPage({kind:"excerpt", link})}>발췌 가져오기</button>}
          <LinkOptions link={link} github={!!doc} choose={setPage} />
        </div>
      </li>)}</ul>
    </section>;
  }
  const title = review ? "Codex PR 검토" : "프로젝트 자료";
  const content = review ? (
    <PrReview token={token} path={`${path}/${review.id}/codex`} url={review.url}
      label={session.sectionLabel ?? session.title} back={back}
      source={{session:session.id,sectionRevision:session.sectionRevision ?? 0,revision:review.revision}}/>
  ) : comparison ? (
    <GitHubCompare token={token} path={path} {...comparison} back={back} preview={setCitation} />
  ) : (
    <>
      <div className="web-heading">
        <h3>{page ? "링크 상세" : "섹션 링크"}</h3>
        {!page && links && <button type="button" className="primary" onClick={() => setPage({kind:"edit"})}>링크 추가</button>}
      </div>
      {!page ? <>
        {!links && (list.state === "failed" || list.state === "slow" ? <>
          {list.state === "failed" ? <p role="alert">링크 목록을 확인하지 못했습니다.</p> : <output>링크 목록을 기다리고 있습니다.</output>}
          <button type="button" onClick={list.retry}>링크 다시 불러오기</button>
        </> : <output>링크를 불러오는 중…</output>)}
        {links?.length === 0 && <div className="web-empty">아직 등록한 링크가 없습니다. 링크 추가에서 GitHub 고정 문서나 웹 페이지를 등록하세요.</div>}
        {group("GitHub 문서",true)}
        {group("웹 링크",false)}
      </> : page.kind === "github" ? <GitHubConnection token={token} path={path} link={page.link}
        back={back} pending={pending} setPending={setPending} /> : <form autoComplete="off" onSubmit={event => { event.preventDefault(); void submit(event.currentTarget); }}>
        <fieldset disabled={pending}>
          {page.kind === "edit" ? <>
            <label>링크 이름<input name="name" required maxLength={80} defaultValue={source?.name} placeholder="예시 · 교정 검토" /></label>
            <label>HTTPS 주소<input name="url" type="url" required maxLength={2048} defaultValue={source?.url}
              placeholder="https://" autoComplete="off" spellCheck={false} /></label>
            <p>주소는 작업실과 백업에 저장됩니다. 인증 정보와 비공개 접근 키가 든 링크는 넣지 마세요.</p>
            {source && pullRequest(source.url) && <p>PR 주소를 변경하면 이 링크의 Codex 검토 기록도 삭제됩니다.</p>}
            <p>GitHub 문서에서 <kbd>y</kbd>를 눌러 고정 링크를 등록하세요. 비공개 문서는 등록 후 ‘비공개 연결’을 선택하세요.</p>
            {source?.github && <p>주소를 변경하면 비공개 연결이 해제됩니다.</p>}
          </> : page.kind === "preview" ? <>
            <p>‘{session.title}’ 초안 끝에 아래 내용을 추가합니다. 전송 전에 수정할 수 있습니다.</p>
            <pre>{preview}</pre>
          </> : <>
            <p><strong>{page.link.name}</strong><small>{page.link.url}</small></p>
            {page.kind === "delete" ? <p>이 섹션의 목록에서 링크를 삭제할까요? {pullRequest(page.link.url) && "이 링크의 Codex 검토 기록도 삭제됩니다. "}기존 초안과 원본 페이지에는 영향이 없습니다.</p>
              : <label>선택한 발췌<textarea required rows={7} value={excerpt} onChange={event => setExcerpt(event.target.value)}
                placeholder="브라우저에서 직접 고른 문장을 붙여 넣으세요." /></label>}
          </>}
          <WebActions error={error}>
            <button type="button" onClick={() => {
              if (page.kind === "preview") { setPage({kind:"excerpt", link:page.link}); setError(""); }
              else back();
            }}>{page.kind === "preview" ? "발췌 수정" : "취소"}</button>
            <button type="submit" className="primary" disabled={page.kind === "excerpt" && !excerpt.trim()}>
              {{edit:"저장", delete:"삭제 확인", excerpt:"미리보기", preview:"초안에 추가"}[page.kind]}
            </button>
          </WebActions>
        </fieldset>
      </form>}
    </>
  );
  return <>
    <ChatDialog title={title} heading={comparison ? "GitHub 문서 대조" : title}
      className="project-materials" pending={pending} close={close}>
      <ProjectMaterials {...materials} session={session} token={token} pending={pending} focused={!!(comparison || review)}>
        <div ref={active}>{content}</div>
      </ProjectMaterials>
    </ChatDialog>
    {comparison && citation && <ChatDialog title="발췌 미리보기" className="web-workspace" pending={pending} close={cancel}>
      <p>‘{session.title}’ 초안 끝에 아래 내용을 추가합니다. 전송 전에 수정할 수 있습니다.</p>
      <pre>{citation}</pre>
      <WebActions error={error}>
        <button type="button" disabled={pending} onClick={cancel}>취소</button>
        <button type="button" className="primary" disabled={pending}
          onClick={() => void addExcerpt(comparison.link, citation)}>초안에 추가</button>
      </WebActions>
    </ChatDialog>}
  </>;
}
