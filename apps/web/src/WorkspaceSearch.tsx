import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type {
  Project,
  SearchHit,
  WorkspaceSearch as SearchData,
} from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";

type SearchPage = { query: string; caseSensitive: boolean; result: SearchData };
export function fileSearchScope(session: Pick<Session, "id" | "sectionId" | "sectionRevision" | "projectId">, rootKey?: string) {
  return JSON.stringify([session.id,session.sectionId,session.sectionRevision,session.projectId,rootKey]);
}

export type SearchBookmark = SearchPage & { scope: string; selected: string; top: number };
export type SearchReturn = {
  previous: SearchBookmark | undefined;
  clear: () => void;
  finish: (bookmark?: SearchBookmark) => void;
};

export function searchResultKey(hit: SearchHit, end: number) {
  return JSON.stringify([hit.path, hit.version, hit.line, end]);
}

export function WorkspaceSearch({
  inline,
  project,
  token,
  folder,
  open,
}: {
  inline?: { selected: string; clear: () => void; previous: SearchPage | undefined; browse: ReactNode; restoring: boolean; opened: boolean };
  project: Project;
  token: string;
  folder: string;
  open: (hit: SearchHit, end: number, page: SearchPage) => void;
}) {
  const previous = inline?.previous;
  const [query, setQuery] = useState(previous?.query ?? "");
  const [caseSensitive, setCaseSensitive] = useState(previous?.caseSensitive ?? false);
  const [scope, setScope] = useState("");
  const [result, setResult] = useState(previous?.result);
  const input = useRef<HTMLInputElement>(null);
  const initialFocus = useRef(inline && !previous && !inline.restoring);
  useLayoutEffect(() => {
    if (initialFocus.current) input.current?.focus({preventScroll:true});
  }, []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => () => request.current?.abort(), []);
  function reset() {
    request.current?.abort();
    request.current = null;
    inline?.clear();
    setBusy(false);
    setResult(undefined);
    setError("");
  }
  function openHit(hit: SearchHit, end = hit.line) {
    if (!result) return;
    open(hit, end, {query, caseSensitive, result});
    if (details.current) details.current.open = false;
  }
  async function search(e: FormEvent) {
    e.preventDefault();
    reset();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const response = await api(
        token,
        `/api/projects/${project.id}/search`,
        "POST",
        { path: scope, root: project.root, rootKey: project.rootKey, query, caseSensitive },
        controller.signal,
      );
      const data: SearchData = await response.json();
      if (request.current === controller) setResult(data);
    } catch (e) {
      if (request.current === controller && !controller.signal.aborted)
        setError(e instanceof Error ? e.message : "검색을 완료하지 못했습니다.");
    } finally {
      if (request.current === controller) setBusy(false);
    }
  }
  const content = (
    <>
      <form onSubmit={search}>
        <label>
          검색 문구
          <input
            ref={input}
            value={query}
            placeholder={inline ? "결정이나 근거에 쓰인 문구" : undefined}
            maxLength={120}
            required
            onChange={(e) => {
              reset();
              setQuery(e.target.value);
            }}
          />
        </label>
        {(folder || scope) && (
          <label>
            검색 범위
            <select
              value={scope}
              onChange={(e) => {
                reset();
                setScope(e.target.value);
              }}
            >
              <option value="">작업 폴더 전체</option>
              {[...new Set([folder, scope].filter(Boolean))].map((path) => (
                <option key={path} value={path}>
                  {path}/
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="match-case">
          <input
            type="checkbox"
            checked={caseSensitive}
            onChange={(e) => {
              reset();
              setCaseSensitive(e.target.checked);
            }}
          />
          대소문자 구분
        </label>
        <button type="submit" disabled={busy || !query.trim()}>
          {inline ? "파일 검색" : "검색"}
        </button>
        {inline && (result || error) && <button type="button" onClick={() => {
          reset();
          setQuery("");
          input.current?.focus();
        }}>검색 지우기</button>}
        {busy && (
          <button type="button" onClick={reset}>
            검색 중단
          </button>
        )}
      </form>
      {busy && <output>검색 중…</output>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <output>
            {result === previous?.result && "이전 검색 결과 · "}
            일치한 줄 {result.hits.length}개 · 확인한 파일 {result.files}개
            {result.skipped > 0 && ` · 건너뛴 항목 ${result.skipped}개`}
          </output>
          {result.limited && <p>검색 한도에 도달했습니다. 하위 폴더나 더 구체적인 문구로 다시 검색하세요.</p>}
          <ul>
            {result.hits.map((hit) => (
              <li key={`${hit.path}:${hit.line}`}>
                <button
                  type="button"
                  aria-current={inline?.selected === searchResultKey(hit,hit.line) || undefined}
                  onClick={() => openHit(hit)}
                >
                  <strong>
                    {hit.path} · {hit.line}줄
                  </strong>
                  <span>{hit.excerpt}</span>
                </button>
                {hit.following && <div className="search-heading-context">
                  <p>{hit.following.line}줄 · {hit.following.excerpt}</p>
                  <button type="button" aria-current={inline?.selected === searchResultKey(hit,hit.following.line) || undefined}
                    onClick={() => openHit(hit, hit.following?.line)}>
                    {hit.line}–{hit.following.line}줄 함께 열기
                  </button>
                </div>}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
  return inline ? <>
      <div className="workspace-search" data-start={!result && !inline.opened || undefined}
        data-search-results={!!result || busy || undefined}>
        {!result && <h3>작업 폴더에서 찾기</h3>}
        {content}
      </div>
      <div hidden={!!result || busy}>{inline.browse}</div>
    </>
    : <details ref={details} className="workspace-search">
        <summary>파일 내용 검색</summary>
        {content}
      </details>;
}
