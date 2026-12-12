import { useEffect, useRef, useState } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { FolderPreview, FolderTarget, RecentRoot } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

export type FolderDrop = { name: string; path: string };

export function FolderDropNotice({ drop }: { drop: FolderDrop }) {
  return <p className="folder-drop-notice">놓은 폴더 · {drop.name}
    {!drop.path && " — 브라우저에서는 전체 경로를 알 수 없습니다. 같은 폴더를 선택하거나 경로를 입력하세요."}</p>;
}

export function FolderStart({ token, session, picker, close, linked, drop }: {
  drop?: FolderDrop;
  token: string;
  session: Session;
  picker: boolean;
  close: () => void;
  linked: (session: Session) => void;
}) {
  const [path, setPath] = useState(drop?.path ?? "");
  const [recent, setRecent] = useState<RecentRoot[]>([]);
  useEffect(() => {
    if (drop) return;
    const controller = new AbortController();
    api(token,"/api/projects/recent-folders","GET",undefined,controller.signal)
      .then(r => r.json()).then(rows => { if (!controller.signal.aborted) setRecent(rows); })
      .catch(() => {}); // An optional shortcut must not block manual entry.
    return () => controller.abort();
  }, [token,drop]);
  const [revision] = useState(session.sectionRevision ?? 0);
  const [preview, setPreview] = useState<FolderPreview>();
  const [name, setName] = useState("");
  const [writable, setWritable] = useState(false);
  const [section, setSection] = useState("");
  const [pending, setPending] = useState<"select" | "save">();
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (preview) target.current?.querySelector<HTMLElement>("input, select")?.focus();
    else field.current?.focus();
  }, [preview]);
  const match = preview?.matches.find(m => m.sectionId === section);
  async function check(browse: boolean, recentRoot?: string) {
    const controller = new AbortController();
    request.current = controller;
    setPending("select");
    setError("");
    try {
      let selected = path.trim().replace(/^"(.*)"$/, "$1");
      if (recentRoot) {
        selected = recentRoot;
        setPath(selected);
      } else if (browse) {
        const response = await api(token, "/api/projects/pick-folder", "POST", undefined, controller.signal);
        const result: { path: string | null } = await response.json();
        if (!result.path) return;
        selected = result.path;
        setPath(selected);
      }
      const response = await api(token, "/api/projects/folder-preview", "POST", {path:selected}, controller.signal);
      const data: FolderPreview = await response.json();
      if (recentRoot && !data.matches.length) throw new Error("기존 연결이 바뀌었습니다. 폴더를 다시 확인하세요.");
      setName(data.name.slice(0,100));
      setWritable(false);
      setSection(data.matches[0]?.sectionId ?? "");
      setPreview(data);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "폴더를 확인하지 못했습니다.");
    } finally {
      if (!controller.signal.aborted) setPending(undefined);
    }
  }
  async function connect() {
    if (!preview || pending) return;
    const choice: FolderTarget = match ? {sectionId:match.sectionId, writable:match.writable} : {name:name.trim(),writable};
    setPending("save");
    setError("");
    try {
      const response = await api(token, "/api/projects/connect-folder", "POST", {
        sessionId:session.id, sectionRevision:revision,
        path:preview.path, key:preview.key, approved:true, ...choice,
      });
      linked(await response.json());
    } catch (e) {
      setError(e instanceof Error && !(e instanceof TypeError || e instanceof SyntaxError) ? e.message :
        "연결 결과를 확인하지 못했습니다. 새로고침해 대화 소속을 확인하세요.");
      setPending(undefined);
    }
  }
  return <ChatDialog title="작업 폴더 연결" className="folder-start" close={close} pending={pending === "save"}>
    {!preview ? <form onSubmit={event => { event.preventDefault(); void check(false); }}>
      <p>‘{session.title}’에서 사용할 폴더를 고르세요. 다음 화면에서 연결 범위를 확인합니다.</p>
      {drop && <FolderDropNotice drop={drop} />}
      {picker && <button type="button" className="folder-browse" disabled={!!pending} onClick={() => void check(true)}>
        <WorkspaceIcon name="folder" size={22} />폴더 찾아보기…
      </button>}
      <label>작업 폴더 절대 경로
        <input ref={field} value={path} maxLength={4096} required disabled={!!pending}
          placeholder="서버 PC의 폴더 경로" onChange={e => { setPath(e.target.value); setError(""); }} />
      </label>
      {pending && <output>폴더를 확인하는 중…</output>}
      {recent.length > 0 && <details className="recent-roots">
        <summary>최근 작업 폴더</summary>
        {recent.map(row => <button type="button" key={row.root} disabled={!!pending}
          onClick={() => void check(false,row.root)}>{row.name}<small>{row.root}</small></button>)}
      </details>}
      <footer><button type="button" onClick={close}>취소</button>
        <button className="primary" type="submit" disabled={!!pending || !path.trim()}>폴더 확인</button>
      </footer>
    </form> : <div ref={target} className="folder-confirm">
      <div className="folder-path"><WorkspaceIcon name="files" size={20} /><strong>{preview.path}</strong></div>
      {preview.matches.length ? <>
        <p>이미 연결된 폴더입니다. 기존 프로젝트의 섹션을 선택하세요.</p>
        <label>프로젝트와 섹션
          <select value={section} disabled={!!pending} onChange={e => setSection(e.target.value)}>
            {preview.matches.map(m => <option key={m.sectionId} value={m.sectionId}>{m.label}</option>)}
          </select>
        </label>
      </> : <>
        <label>프로젝트 이름
          <input value={name} maxLength={100} disabled={!!pending} onChange={e => setName(e.target.value)} />
        </label>
        <label className="folder-write-option"><input type="checkbox" checked={writable} disabled={!!pending}
          onChange={e => setWritable(e.target.checked)} />승인형 저장 허용</label>
      </>}
      <div className="folder-scope">
        <p>‘{session.title}’ 대화를 <strong>{match?.label ?? `${name.trim() || "새 프로젝트"} / 일반`}</strong>에 연결합니다.</p>
        <p>{(match?.writable ?? writable) ? "승인형 저장 · 변경안을 확인하고 승인해야 파일에 저장됩니다." : "읽기 전용 · 원본 파일을 변경할 수 없습니다."}</p>
        <p>모델의 폴더 읽기는 전송할 때 별도로 허용합니다.</p>
      </div>
      <footer>
        <button type="button" disabled={!!pending} onClick={() => {setPreview(undefined); setError("");}}>다시 선택</button>
        <button type="button" className="primary" disabled={!!pending || (!match && !name.trim())}
          onClick={() => void connect()}>{match ? "이 섹션에 연결" : "만들고 대화 연결"}</button>
      </footer>
    </div>}
    {error && <p role="alert">{error}</p>}
  </ChatDialog>;
}
