import { useEffect, useRef, useState } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { newWebLinkInput, type WebLink } from "../../../packages/contracts/src/web-links.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { githubDocument, type GitHubDocument } from "../../../packages/contracts/src/github-document.ts";
import { GitHubCompare } from "./GitHubCompare.tsx";
import { GitHubConnection } from "./GitHubConnection.tsx";

type Page = { kind: "edit"; link?: WebLink } | { kind: "delete" | "excerpt" | "preview" | "github"; link: WebLink };
const accessLabels = { cli:"GitHub CLI", connected:"비공개 연결됨", temporary:"이번 실행만 연결됨", rejected:"재인증 필요", disconnected:"연결 해제됨" };
const connected = (link: WebLink) => link.github === "cli" || link.github === "connected" || link.github === "temporary";

export function WebWorkspace({ token, session, insert, close }: {
  token: string; session: Session; insert: (text: string) => void; close: () => void;
}) {
  const path = `/api/projects/${session.projectId}/sections/${session.sectionId}/web-links`;
  const [links, setLinks] = useState<WebLink[]>();
  const [page, setPage] = useState<Page>();
  const [comparison, setComparison] = useState<{link: WebLink; document: GitHubDocument}>();
  const [excerpt, setExcerpt] = useState("");
  const [citation, setCitation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<HTMLDivElement>(null);
  const source = page?.link;
  const preview = source ? `${excerpt.trim()}\n출처 · ${source.name}\n${source.url}` : "";

  useEffect(() => {
    if (page || comparison) {
      active.current?.querySelector<HTMLElement>("input, textarea, button")?.focus();
      return;
    }
    const controller = new AbortController();
    api(token, path, "GET", undefined, controller.signal).then(r => r.json()).then(rows => {
      if (!controller.signal.aborted) setLinks(rows);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [token, path, page, comparison]);

  function back() {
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
    try {
      // Recheck the destination and the original link revision without transmitting the excerpt.
      const [sessions, current]: [Session[], WebLink[]] = await Promise.all([
        api(token, "/api/sessions").then(r => r.json()), api(token, path).then(r => r.json()),
      ]);
      if (!sessions.some(s => s.id === session.id && s.sectionId === session.sectionId && s.sectionRevision === session.sectionRevision))
        throw new Error("대화 소속이 바뀌었습니다. 발췌를 복사한 뒤 대화를 다시 열어 주세요.");
      if (!current.some(item => item.id === link.id && item.revision === link.revision))
        throw new Error("출처 링크나 연결 상태가 바뀌었습니다. 발췌를 복사한 뒤 목록에서 다시 확인하세요.");
      if (active.current) insert(value);
    } catch (e) {
      setError(e instanceof Error ? e.message : "대화와 출처를 확인하지 못했습니다.");
    } finally { setPending(false); }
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
      setError(e instanceof Error ? e.message : "웹 작업공간을 확인할 수 없습니다.");
    } finally { setPending(false); }
  }
  if (comparison) {
    const cancel = () => { setCitation(""); setError(""); };
    return <>
      <ChatDialog title="웹 작업공간" heading="GitHub 문서 대조" className="web-workspace comparing" close={close}>
        <div ref={active}><GitHubCompare token={token} path={path} {...comparison} back={back} preview={setCitation} /></div>
      </ChatDialog>
      {citation && <ChatDialog title="발췌 미리보기" className="web-workspace" pending={pending} close={cancel}>
        <p>‘{session.title}’ 초안 끝에 아래 내용을 추가합니다. 전송 전에 수정할 수 있습니다.</p>
        <pre>{citation}</pre>
        {error && <p role="alert">{error}</p>}
        <div className="web-actions">
          <button type="button" disabled={pending} onClick={cancel}>취소</button>
          <button type="button" className="primary" disabled={pending}
            onClick={() => void addExcerpt(comparison.link, citation)}>초안에 추가</button>
        </div>
      </ChatDialog>}
    </>;
  }
  return <ChatDialog title="웹 작업공간" className="web-workspace" pending={pending} close={close}>
    <div ref={active}>
      <div className="web-heading">
        <strong>{session.sectionLabel}</strong>
        {!page && links && <button type="button" className="primary" onClick={() => setPage({kind:"edit"})}>링크 추가</button>}
      </div>
      {!page ? <>
        <p>링크는 브라우저에서 열립니다. GitHub 문서는 대조 화면에서 바로 발췌할 수 있습니다.</p>
        {!links && !error && <output>링크를 불러오는 중…</output>}
        {links?.length === 0 && <div className="web-empty">아직 등록한 링크가 없습니다. 기획 대화나 검토 페이지를 추가해 보세요.</div>}
        <ul>{links?.map(link => {
          const doc = githubDocument(link.url);
          return <li key={link.id}>
            <a href={link.url} target="_blank" rel="noopener noreferrer">
              <strong>{link.name} <span aria-hidden="true">↗</span></strong>
              <small>{doc ? `${doc.repository} / ${doc.path} · ${doc.commit.slice(0, 10)}` : link.url}</small>
              {doc && link.github && <small className="github-status">{accessLabels[link.github]}
                {link.githubAccount && ` · @${link.githubAccount.login}`}</small>}
            </a>
            <div className="web-actions">
              {doc && (!link.github || connected(link)) && <button type="button" title="GitHub에서 고정본과 기본 브랜치의 문서를 읽습니다"
                onClick={() => setComparison({link, document:doc})}>최신본 대조</button>}
              {doc && <button type="button" onClick={() => setPage({kind:"github",link})}>
                {connected(link) ? "연결 관리" : "비공개 연결"}</button>}
              <button type="button" onClick={() => setPage({kind:"excerpt", link})}>발췌 가져오기</button>
              <button type="button" onClick={() => setPage({kind:"edit", link})}>수정</button>
              <button type="button" onClick={() => setPage({kind:"delete", link})}>삭제</button>
            </div>
          </li>;
        })}</ul>
      </> : page.kind === "github" ? <GitHubConnection token={token} path={path} link={page.link}
        back={back} pending={pending} setPending={setPending} /> : <form autoComplete="off" onSubmit={event => { event.preventDefault(); void submit(event.currentTarget); }}>
        <fieldset disabled={pending}>
          {page.kind === "edit" ? <>
            <label>링크 이름<input name="name" required maxLength={80} defaultValue={source?.name} placeholder="예시 · 교정 검토" /></label>
            <label>HTTPS 주소<input name="url" type="url" required maxLength={2048} defaultValue={source?.url}
              placeholder="https://" autoComplete="off" spellCheck={false} /></label>
            <p>주소는 작업실과 백업에 저장됩니다. 인증 정보와 비공개 접근 키가 든 링크는 넣지 마세요.</p>
            <p>GitHub 문서에서 <kbd>y</kbd>를 눌러 고정 링크를 등록하세요. 비공개 문서는 등록 후 ‘비공개 연결’을 선택하세요.</p>
            {source?.github && <p>주소를 변경하면 비공개 연결이 해제됩니다.</p>}
          </> : page.kind === "preview" ? <>
            <p>‘{session.title}’ 초안 끝에 아래 내용을 추가합니다. 전송 전에 수정할 수 있습니다.</p>
            <pre>{preview}</pre>
          </> : <>
            <p><strong>{page.link.name}</strong><small>{page.link.url}</small></p>
            {page.kind === "delete" ? <p>이 섹션의 목록에서 링크를 삭제할까요? 기존 초안과 원본 페이지에는 영향이 없습니다.</p>
              : <label>선택한 발췌<textarea required rows={7} value={excerpt} onChange={event => setExcerpt(event.target.value)}
                placeholder="브라우저에서 직접 고른 문장을 붙여 넣으세요." /></label>}
          </>}
          <div className="web-actions">
            <button type="button" onClick={() => {
              if (page.kind === "preview") { setPage({kind:"excerpt", link:page.link}); setError(""); }
              else back();
            }}>{page.kind === "preview" ? "발췌 수정" : "취소"}</button>
            <button type="submit" className="primary" disabled={page.kind === "excerpt" && !excerpt.trim()}>
              {{edit:"저장", delete:"삭제 확인", excerpt:"미리보기", preview:"초안에 추가"}[page.kind]}
            </button>
          </div>
        </fieldset>
      </form>}
      {error && <p role="alert">{error}</p>}
    </div>
  </ChatDialog>;
}
