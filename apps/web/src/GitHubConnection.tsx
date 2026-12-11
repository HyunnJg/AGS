import { useEffect, useState } from "react";
import type { GitHubAccount, WebLink } from "../../../packages/contracts/src/web-links.ts";
import { githubDocument } from "../../../packages/contracts/src/github-document.ts";
import { api } from "./api.ts";

export function GitHubConnection({token,path,link,back,pending,setPending}: {
  token:string; path:string; link:WebLink; back:()=>void; pending:boolean; setPending:(value:boolean)=>void;
}) {
  const document = githubDocument(link.url);
  const endpoint = `${path}/${link.id}/github`;
  const [account,setAccount] = useState<GitHubAccount>();
  const [lookupError,setLookupError] = useState("");
  const [error,setError] = useState("");
  const [attempt,setAttempt] = useState(0);
  const connected = link.github === "cli" || link.github === "connected" || link.github === "temporary";
  const current = link.githubAccount;
  const same = current && account && current.id === account.id && current.login === account.login;

  useEffect(()=>{
    const controller = new AbortController();
    const {signal} = controller;
    setAccount(undefined);
    setLookupError("");
    if (attempt > 0) setError("");
    api(token,endpoint,"GET",undefined,signal).then(r=>r.json())
      .then(value=>{ if (!signal.aborted) setAccount(value); })
      .catch(e=>{ if (!signal.aborted) setLookupError(e.message); });
    return ()=>controller.abort();
  },[token,endpoint,attempt]);

  async function save(auth?: {cli:GitHubAccount} | {key:string}) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await api(token,endpoint,auth ? "PUT" : "DELETE",{revision:link.revision,approved:true,...auth});
      back();
    } catch (e) {
      setError(e instanceof Error ? e.message : "연결을 변경하지 못했습니다.");
    } finally {setPending(false);}
  }
  return <fieldset className="github-connection" disabled={pending}>
    <h3>{connected ? "비공개 연결 관리" : "비공개 저장소 연결"}</h3>
    <strong>{document?.repository}</strong>
    <small>{document?.path} · {document?.commit.slice(0,10)}</small>
    <div className="github-account">
      <strong>GitHub CLI</strong>
      {account ? <>
        <strong className="github-login">@{account.login}</strong>
        {same ? <p>이 계정으로 연결된 문서입니다.</p> : <>
          <p>{current ? `기존 @${current.login} 연결을 바꿉니다. ` : connected ? "기존 토큰 연결을 바꿉니다. " : ""}
            연결할 때 최신 커밋을 확인하고, 대조할 때만 이 문서의 두 버전을 읽습니다.</p>
          <button type="button" className="primary" onClick={()=>void save({cli:account})}>
            {connected ? "현재 계정으로 변경" : "현재 계정으로 연결"}
          </button>
        </>}
      </> : lookupError ? <>
        <p>{lookupError}</p>
        <button type="button" onClick={()=>setAttempt(n=>n+1)}>계정 다시 확인</button>
      </> : <p><output>로그인 계정 확인 중…</output></p>}
    </div>
    <details onToggle={event=>{ if (!event.currentTarget.open) event.currentTarget.querySelector("form")?.reset(); }}>
      <summary>고급 옵션 · 토큰 직접 입력</summary>
      <form autoComplete="off" onSubmit={event=>{
        event.preventDefault();
        const key=String(new FormData(event.currentTarget).get("key") ?? "").trim();
        event.currentTarget.reset();
        void save({key});
      }}>
        <p>위 저장소의 Contents 읽기 권한만 허용한 토큰을 사용하세요. 이 링크에만 적용됩니다.</p>
        <label>GitHub 세분화 토큰<input name="key" type="password" required maxLength={512}
          autoComplete="off" placeholder="github_pat_…" spellCheck={false} /></label>
        <small>Windows에서는 현재 사용자 계정으로 암호화하고, 다른 환경에서는 서버 종료 시 지웁니다. 백업에는 포함하지 않습니다.</small>
        <button type="submit">{current ? "토큰으로 변경" : connected ? "토큰 교체" : "확인 후 연결"}</button>
      </form>
    </details>
    {connected && <small>연결을 해제해도 GitHub CLI 로그인과 GitHub에서 발급한 토큰은 유지됩니다.</small>}
    {error && <p role="alert">{error}</p>}
    <div className="web-actions">
      {connected && <button type="button" onClick={()=>void save()}>연결 해제</button>}
      <button type="button" onClick={back}>{connected ? "목록으로" : "취소"}</button>
    </div>
  </fieldset>;
}
