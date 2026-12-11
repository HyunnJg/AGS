import { useCallback, useEffect, useRef, useState } from "react";
import type { GitHubComparison, GitHubDocument } from "../../../packages/contracts/src/github-document.ts";
import type { WebLink } from "../../../packages/contracts/src/web-links.ts";
import { api, GitHubAuthError } from "./api.ts";
import { FileDiff } from "./FileDiff.tsx";

export function GitHubCompare({ token, path, link, document, back }: {
  token: string; path: string; link: WebLink; document: GitHubDocument; back: () => void;
}) {
  const [result, setResult] = useState<GitHubComparison>();
  const [error, setError] = useState<Error>();
  const request = useRef<AbortController | null>(null);
  const compare = useCallback(() => {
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
  return <div className="github-compare">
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
          <a key={name} href={`https://github.com/${document.repository}/blob/${file.commit}/${document.encodedPath}`}
            target="_blank" rel="noopener noreferrer" title={file.commit}>
            {name} <code>{file.commit.slice(0, 10)}</code> ↗
          </a>
        ))}
      </div>
      {changed && <FileDiff before="고정본" after="최신본"
        preview={{first:1, removed:result.pinned.text.split("\n"), added:result.latest.text.split("\n")}} />}
      <details><summary>고정본 전체 보기</summary><pre>{result.pinned.text}</pre></details>
      <details><summary>최신본 전체 보기</summary><pre>{result.latest.text}</pre></details>
    </>}
  </div>;
}
