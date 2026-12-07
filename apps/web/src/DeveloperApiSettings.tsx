import { useEffect, useRef, useState } from "react";
import { developerExcerptsPath, type DeveloperKey } from "../../../packages/contracts/src/developer-api.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { useFileReferences } from "./FileReferences.tsx";
import { ProjectExcerptPicker } from "./ProjectWorkspace.tsx";
import { CopyText } from "./CopyText.tsx";

const keysPath = "/api/settings/developer-keys";
function locationLabel(ref: Pick<FileReference, "project" | "path" | "start" | "end">) {
  return `${ref.project} / ${ref.path} · ${ref.start}–${ref.end}줄`;
}

export function DeveloperApiSettings({ token, session }: { token: string; session?: Session }) {
  const [keys, setKeys] = useState<DeveloperKey[]>();
  const { refs, error: refsError } = useFileReferences(token, session?.id);
  const [picking, setPicking] = useState(false);
  const [attached, setAttached] = useState(false);
  const attachButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (!picking && restoreFocus.current) {
      attachButton.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [picking]);
  function closePicker(didAttach: boolean) {
    restoreFocus.current = true;
    setAttached(didAttach);
    setPicking(false);
  }
  const [ids, setIds] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<{ id: string; secret: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectedIds = ids.filter(id => refs.some(ref => ref.id === id && !ref.paused));
  useEffect(() => {
    const controller = new AbortController();
    api(token, keysPath, "GET", undefined, controller.signal).then(response => response.json())
      .then(rows => { if (!controller.signal.aborted) setKeys(rows); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [token]);
  async function issue() {
    if (!session || !selectedIds.length || !name.trim()) return;
    setBusy(true); setError("");
    try {
      const response = await api(token, keysPath, "POST", { name: name.trim(), session: session.id, ids: selectedIds, approved: true });
      const key = await response.json();
      setIssued(key); setAttached(false); setIds([]); setName("");
      setKeys(await (await api(token, keysPath)).json());
    } catch (e) { setError(e instanceof Error ? e.message : "키를 발급하지 못했습니다."); }
    finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setBusy(true); setError("");
    try {
      await api(token, `${keysPath}/${id}`, "DELETE");
      setKeys(rows => rows?.filter(key => key.id !== id));
      if (issued?.id === id) setIssued(undefined);
    } catch (e) { setError(e instanceof Error ? e.message : "키를 회수하지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <><div className="developer-api">
    <p>외부 앱이 현재 대화에서 고른 발췌의 저장본을 읽을 수 있습니다. 키마다 공유할 범위를 선택하세요.</p>
    <details><summary>외부 앱 연결 방법</summary>
      <p>외부 앱에서 아래 주소로 GET 요청을 보내세요. Authorization 헤더에 Bearer와 발급한 키를 공백으로 구분해 넣습니다.</p>
      <code>{window.location.origin}{developerExcerptsPath}</code>
      <p>응답의 excerpts 배열에는 발췌 ID와 본문이 들어 있습니다. 첨부를 제거하면 공유가 끝나고, 지식 참조를 끄면 해당 지식 발췌도 일시 중지됩니다.</p>
    </details>
    <h4>읽기 전용 키 발급</h4>
    {session && <button ref={attachButton} type="button" aria-haspopup="dialog" disabled={busy} onClick={() => setPicking(true)}>
      프로젝트 파일 발췌 첨부
    </button>}
    {attached && <output>현재 대화에 첨부했습니다. 외부 앱에 공유할 발췌를 선택하세요.</output>}
    {refsError && <p role="alert">{refsError}</p>}
    {refs.length > 0 ? <fieldset disabled={busy || !keys}>
      <legend>{session?.title || "현재 대화"}의 첨부 자료</legend>
      <label>외부 앱 이름<input maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
      {refs.map(ref => <div key={ref.id}>
        <label className="match-case"><input type="checkbox" disabled={ref.paused} checked={selectedIds.includes(ref.id)}
          onChange={e => setIds(e.target.checked ? [...ids, ref.id] : ids.filter(id => id !== ref.id))} />
          {locationLabel(ref)} · {ref.version.slice(0, 8)}{ref.paused && " · 참조 꺼짐"}</label>
        {selectedIds.includes(ref.id) && <pre>{ref.text}</pre>}
      </div>)}
      <button type="button" disabled={!selectedIds.length || !name.trim()} onClick={() => void issue()}>선택한 발췌 읽기 승인 및 키 발급</button>
    </fieldset> : <p>{session ? "현재 대화에 공유할 파일 구간을 첨부하세요." : "대화를 시작하면 파일 발췌를 첨부하고 키를 발급할 수 있습니다."}</p>}
    {issued && <section>
      <label>새 개발자 키<input readOnly value={issued.secret} onFocus={e => e.target.select()} spellCheck={false} /></label>
      <small>이 화면을 닫기 전에 외부 앱에 키를 복사하세요.</small>
      <CopyText label="개발자 키 복사" text={issued.secret} />
      <button type="button" onClick={() => setIssued(undefined)}>키 표시 닫기</button>
    </section>}
    <h4>발급한 키</h4>
    {keys?.length === 0 && <p>발급한 키가 없습니다.</p>}
    {keys?.map(key => <section key={key.id}>
      <strong>{key.name}</strong><small>{key.sessionTitle || "새 대화"} · {new Date(key.createdAt).toLocaleString()}</small>
      <details><summary>읽기 범위 · 발췌 {key.excerpts.length}개</summary>
        <ul>{key.excerpts.map(ref => <li key={ref.id}>{locationLabel(ref)}{ref.paused && " · 참조 꺼짐"}</li>)}</ul>
      </details>
      <button type="button" disabled={busy} onClick={() => void revoke(key.id)}>{key.name} 키 회수</button>
    </section>)}
    {error && <p role="alert">{error}</p>}
  </div>
    {picking && session && <ProjectExcerptPicker token={token} session={session} close={closePicker} />}
  </>;
}
