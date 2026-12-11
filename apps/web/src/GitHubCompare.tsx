import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GitHubComparison, GitHubDocument } from "../../../packages/contracts/src/github-document.ts";
import type { WebLink } from "../../../packages/contracts/src/web-links.ts";
import { api, GitHubAuthError } from "./api.ts";
import { FileDiff } from "./FileDiff.tsx";

function permalink(doc: GitHubDocument, commit: string) {
  return `https://github.com/${doc.repository}/blob/${commit}/${doc.encodedPath}`;
}

function selectedExcerpt(root: HTMLElement, doc: GitHubDocument, result: GitHubComparison) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return "";
  // A range is ordered even for a backwards selection. Use its location, not a text search.
  const range = selection.getRangeAt(0);
  const start = range.startContainer;
  const block = (start instanceof Element ? start : start.parentElement)?.closest("pre[data-side]");
  if (!(block instanceof HTMLElement) || !root.contains(block) || !block.contains(range.endContainer)) return "";
  const before = range.cloneRange();
  before.selectNodeContents(block);
  before.setEnd(start, range.startOffset);
  const previous = before.toString().split("\n");
  const prefix = Number(block.dataset.prefix ?? 0);
  const firstColumn = previous.at(-1)?.length ?? 0;
  // FileDiff prefixes each changed line. Preserve literal + and − signs in the document.
  const lines = range.toString().replace(/\r(?=\n|$)/g, "").split("\n").map((line, index) =>
    line.slice(index ? prefix : Math.max(0, prefix - firstColumn)));
  const first = lines.findIndex(line => line.trim());
  if (first < 0) return "";
  const last = lines.findLastIndex(line => line.trim());
  const base = Number(block.dataset.line ?? 1) + previous.length - 1;
  const from = base + first, to = base + last;
  const pinned = block.dataset.side === "before";
  const commit = (pinned ? result.pinned : result.latest).commit;
  const label = `${pinned ? "고정본" : "최신본"} · ${commit.slice(0,10)} · ${from === to ? from : `${from}–${to}`}줄`;
  const url = `${permalink(doc,commit)}#L${from}${from === to ? "" : `-L${to}`}`;
  return `${lines.slice(first,last + 1).join("\n")}\n출처 · ${doc.repository}/${doc.path} · ${label}\n${url}`;
}

export function GitHubCompare({ token, path, link, document, back, preview }: {
  token: string; path: string; link: WebLink; document: GitHubDocument; back: () => void;
  preview: (value: string) => void;
}) {
  const [result, setResult] = useState<GitHubComparison>();
  const [error, setError] = useState<Error>();
  const request = useRef<AbortController | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const pointerText = useRef("");
  const [invalid, setInvalid] = useState(false);
  const compare = useCallback(() => {
    pointerText.current = "";
    setInvalid(false);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    setResult(undefined);
    const { signal } = controller;
    api(token, `${path}/${link.id}/compare`, "POST", { revision:link.revision, approved:true }, signal)
      .then(r => r.json())
      .then(value => { if (!signal.aborted) setResult(value); })
      .catch(e => { if (!signal.aborted) setError(e); });
  }, [token, path, link]);
  useEffect(() => {
    compare();
    return () => request.current?.abort();
  }, [compare]);

  const changed = result && result.pinned.blob !== result.latest.blob;
  const diff = useMemo(() => result && changed ? {
    first: 1, removed: result.pinned.text.split("\n"), added: result.latest.text.split("\n"),
  } : undefined, [result, changed]);
  const readSelection = () => root.current && result ? selectedExcerpt(root.current, document, result) : "";
  return <div className="github-compare" ref={root}>
    <div className="web-heading">
      <button type="button" onClick={back}>목록으로</button>
      {!(error instanceof GitHubAuthError) && <button type="button" disabled={!result && !error} onClick={compare}>다시 대조</button>}
    </div>
    <h3>{link.name}</h3>
    <small>{document.repository} / {document.path}</small>
    {error ? <p role="alert">{error.message}
      {error instanceof GitHubAuthError && " 목록으로 돌아가 ‘비공개 연결’을 선택하세요."}</p> : !result ? <p><output>GitHub 기본 브랜치와 대조 중…</output></p> : <>
      <p><strong>{changed ? "문서 변경됨" : "문서 내용 동일"}</strong>
        {result.pinned.commit === result.latest.commit && " · 고정한 커밋이 최신입니다."}</p>
      <div className="github-versions">
        {([["고정본", result.pinned], ["최신본", result.latest]] as const).map(([name, file]) => (
          <a key={name} href={permalink(document,file.commit)}
            target="_blank" rel="noopener noreferrer" title={file.commit}>
            {name} <code>{file.commit.slice(0, 10)}</code> ↗
          </a>
        ))}
      </div>
      <div className="github-excerpt">
        {invalid ? <span role="alert">고정본이나 최신본 중 한 곳에서만 문장을 선택하세요.</span>
          : <span>변경 구간이나 전체 원문에서 문장을 선택하세요.</span>}
        <button type="button" aria-haspopup="dialog"
          onPointerDown={() => { pointerText.current = readSelection(); }}
          onPointerCancel={() => { pointerText.current = ""; }}
          onClick={event => {
            const text = (event.detail > 0 && pointerText.current) || readSelection();
            pointerText.current = "";
            setInvalid(!text);
            if (text) preview(text);
          }}>발췌 미리보기</button>
      </div>
      {diff && <FileDiff before="고정본" after="최신본" preview={diff} />}
      <details><summary>고정본 전체 보기</summary><pre data-side="before">{result.pinned.text}</pre></details>
      <details><summary>최신본 전체 보기</summary><pre data-side="after">{result.latest.text}</pre></details>
    </>}
  </div>;
}
