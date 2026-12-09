import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { SectionResume, SectionStateWelcome } from "../../../packages/contracts/src/checkpoints.ts";
import { renderReplyMarkdown } from "./MarkdownReply.tsx";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { CheckpointSourceDialog } from "./CheckpointSourceDialog.tsx";
import { SourceDialog } from "./GroundingSources.tsx";

function useResume(token: string, session: string, watch: boolean) {
  const [record, setRecord] = useState<SectionResume | SectionStateWelcome | null>();
  const [error, setError] = useState("");
  useEffect(() => {
    let controller: AbortController;
    function refresh() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      api(token, `/api/sessions/${session}/resume${watch ? "?include=state" : ""}`, "GET", undefined, signal)
        .then(response => response.json())
        .then(data => { if (!signal.aborted) { setRecord(data); setError(""); } })
        .catch(e => { if (!signal.aborted) { setRecord(null); setError(e.message); } });
    }
    refresh();
    if (watch) {
      window.addEventListener("ags-context-changed", refresh);
      window.addEventListener("focus", refresh);
    }
    return () => {
      controller.abort();
      window.removeEventListener("ags-context-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [token, session, watch]);
  return { record, error };
}

type Location = { path: string; version: string; start: number; end?: number };

export function ResumeWelcome({ token, session, children }: { token: string; session: string; children: ReactNode }) {
  const { record, error } = useResume(token, session, true);
  const [dialog, setDialog] = useState<{ checkpoint: string; location?: Location }>();
  const opener = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!dialog && opener.current) {
      opener.current.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [dialog]);
  if (!record) return <>{children}{error && <p role="alert">{error}</p>}</>;
  if ("stateFile" in record) {
    const { path, text } = record.stateFile;
    return <section className="resume-welcome" aria-label="섹션 현재 상태">
      <h1>섹션 현재 상태</h1><small>{path}</small>
      {text === null ? <p>지정한 버전의 파일을 확인할 수 없습니다. 섹션 파일에서 원본을 다시 확인하세요.</p>
        : <div className="markdown-reply">{(/\.md$/i.test(path) ? renderReplyMarkdown(text) : null) ?? <p className="resume-text">{text}</p>}</div>}
    </section>;
  }
  const { checkpoint, completed, state } = record;
  function open(button: HTMLButtonElement, location?: Location) {
    opener.current = button;
    setDialog({ checkpoint: checkpoint.version, ...(location && { location }) });
  }
  const location = dialog?.location;
  return <section className="resume-welcome" aria-label="이전 작업 이어가기">
    <h1>이전 작업 이어가기</h1>
    <h2>마지막 승인 요약</h2>
    {checkpoint.summary !== null ? <>
      <p className="resume-text">{checkpoint.summary.length > 240 ? `${checkpoint.summary.slice(0, 240)}…` : checkpoint.summary}</p>
      {checkpoint.summary.length > 240 && <details><summary>요약 전체 보기</summary><p className="resume-text">{checkpoint.summary}</p></details>}
      <button type="button" aria-haspopup="dialog" onClick={e => open(e.currentTarget)}>요약의 원본 대화 열기</button>
    </> : <p>승인한 버전의 요약 파일을 확인할 수 없습니다.</p>}
    <h2>그 뒤에 끝난 일</h2>
    {completed.length ? <ul>{completed.map(item => <li key={JSON.stringify([item.text,item.path,item.version,item.start,item.end])}>
      <strong>{item.text}</strong>
      <blockquote>{item.excerpt}</blockquote>
      <button type="button" aria-haspopup="dialog" onClick={e => open(e.currentTarget, item)}>
        {item.path} · {item.start === item.end ? item.start : `${item.start}–${item.end}`}줄 원문 열기
      </button>
    </li>)}</ul> : <p>이 요약 이후에 기록한 완료 항목이 없습니다.</p>}
    {state && <button type="button" aria-haspopup="dialog" onClick={e => open(e.currentTarget, { ...state, start: 1 })}>
      섹션 상태 원문 열기 · {state.path}
    </button>}
    {dialog?.checkpoint === checkpoint.version && (location
      ? <SourceDialog token={token} source={record.source} location={location}
          resume={{ session, checkpoint: checkpoint.version }} close={() => setDialog(undefined)} />
      : <CheckpointSourceDialog token={token} sessionId={session} version={checkpoint.version} close={() => setDialog(undefined)} />)}
  </section>;
}

export function RecordCompletion({ token, session, root, location, excerpt, close, saved }: {
  token: string; session: Session; root: string | null; location: Location & { end: number }; excerpt: string;
  close: () => void; saved: () => void;
}) {
  const { record, error: loadError } = useResume(token, session.id, false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!record || !("checkpoint" in record) || busy) return;
    setBusy(true);
    try {
      await api(token, `/api/sessions/${session.id}/resume`, "POST", {
        checkpoint: record.checkpoint.version, root, rootKey: record.source.rootKey, revision: session.sectionRevision,
        ...location, text: text.trim(),
      });
      saved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "완료 기록을 저장하지 못했습니다.");
    } finally { setBusy(false); }
  }
  return <ChatDialog title="완료한 일 기록" close={close} pending={busy}>
    {loadError ? <p role="alert">{loadError}</p> : record === undefined ? <output>구간 요약 확인 중…</output>
      : !record || !("checkpoint" in record) || !record.checkpoint.summary ? <p>섹션 기억 참조를 켜고 확인 가능한 구간 요약을 먼저 승인하세요.</p>
      : <form onSubmit={e => { e.preventDefault(); void save(); }}>
        <label>완료한 일<input required maxLength={240} value={text} onChange={e => setText(e.target.value)} /></label>
        <strong>{location.path} · {location.start}–{location.end}줄</strong>
        <pre>{excerpt}</pre>
        <button type="submit" disabled={busy || !text.trim()}>근거와 함께 저장</button>
      </form>}
    {error && <p role="alert">{error}</p>}
  </ChatDialog>;
}
