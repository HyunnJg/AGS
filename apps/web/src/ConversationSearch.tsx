import { useEffect, useRef, useState, type FormEvent } from "react";
import { maxTurnSearchQuery, type TurnSearchHit, type TurnSearchResponse } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";

export function ConversationSearch({ token, query, setQuery, scope, setScope, openHit }: {
  token: string;
  query: string;
  setQuery: (value: string) => void;
  scope: "title" | "body";
  setScope: (scope: "title" | "body") => void;
  openHit: (hit: TurnSearchHit, close: () => void, signal: AbortSignal) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<TurnSearchResponse>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  function close() {
    request.current?.abort();
    dialog.current?.close();
    setOpen(false);
    setBusy(false);
    input.current?.focus({ preventScroll: true });
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "대화 본문을 읽지 못했습니다.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function search(e: FormEvent) {
    e.preventDefault();
    if (scope !== "body" || !query.trim()) return;
    if (query.trim().length > maxTurnSearchQuery) {
      input.current?.setCustomValidity(`본문 검색어는 ${maxTurnSearchQuery}자까지 입력할 수 있습니다.`);
      input.current?.reportValidity();
      return;
    }
    setOpen(true);
    setData(undefined);
    void run(async signal => {
      const response = await api(token, "/api/sessions/search", "POST", { query: query.trim() }, signal);
      const result: TurnSearchResponse = await response.json();
      if (!signal.aborted) setData(result);
    });
  }

  return (
    <>
      <search aria-label="대화 검색" className="session-search">
        <form onSubmit={search}>
          <select aria-label="대화 검색 범위" value={scope} onChange={e => {
            setScope(e.target.value === "body" ? "body" : "title");
            input.current?.setCustomValidity("");
          }}>
            <option value="title">제목</option>
            <option value="body">본문</option>
          </select>
          <input ref={input} type="search" aria-label={scope === "title" ? "대화 목록 검색" : "본문 검색어"}
            placeholder={scope === "title" ? "제목 · 섹션 · 모델" : "질문 · 답변"}
            value={query} maxLength={scope === "body" ? maxTurnSearchQuery : undefined}
            onChange={e => { e.target.setCustomValidity(""); setQuery(e.target.value); }} />
          {scope === "body" && <button type="submit" aria-haspopup="dialog" disabled={!query.trim()}>찾기</button>}
        </form>
      </search>
      {open && (
        <dialog ref={dialog} aria-labelledby="body-search-title" className="body-search-dialog"
          onCancel={e => { e.preventDefault(); close(); }}>
          <h2 id="body-search-title">대화 본문 검색</h2>
          <p>검색어 “{query.trim()}”</p>
          {busy && <output>읽는 중…</output>}
          {error && <p role="alert">{error}</p>}
          {data && (
            <>
              <output>{data.truncated ? `검색 결과 중 ${data.results.length}건 표시` :
                data.results.length ? `검색 결과 ${data.results.length}건` : "일치하는 본문이 없습니다."}</output>
              <ul>
                {data.results.map(hit => (
                  <li key={`${hit.turnId}:${hit.field}`}>
                    <button type="button" disabled={busy} onClick={() => void run(signal => openHit(hit, close, signal))}>
                      <strong>{hit.title} · {hit.turnNumber}턴 · {hit.field === "message" ? "질문" : "답변"}</strong>
                      <span>{hit.snippet}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <button type="button" onClick={close}>닫기</button>
        </dialog>
      )}
    </>
  );
}
