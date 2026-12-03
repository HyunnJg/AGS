import { useEffect, useRef, useState } from "react";
import type { ExtensionResult, LocalExtension } from "../../../packages/contracts/src/extensions.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";

const path = "/api/settings/extensions";
export function useLocalExtensions(token: string) {
  const [items, setItems] = useState<LocalExtension[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api(token, path, "GET", undefined, controller.signal).then(r => r.json()).then(rows => {
      if (!controller.signal.aborted) setItems(rows);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [token]);
  return {items, setItems, error, setError};
}

export function ExtensionManager({ token, catalog }: {
  token: string; catalog: ReturnType<typeof useLocalExtensions>;
}) {
  const [busy, setBusy] = useState(false);
  async function toggle(item: LocalExtension) {
    setBusy(true); catalog.setError("");
    try {
      const response = await api(token, `${path}/${item.id}`, "PUT", {
        enabled: !item.enabled, approved: !item.enabled, digest: item.digest,
      });
      catalog.setItems(await response.json());
    } catch (e) { catalog.setError(e instanceof Error ? e.message : "설정을 저장하지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <div className="developer-api">
    <p>사용할 확장을 켜면 설정 메뉴 아래에 추가됩니다. 실행할 때마다 전달할 발췌를 직접 고릅니다.</p>
    {catalog.items.map(item => <section key={item.id}>
      <h4>{item.title} · {item.runtime}</h4>
      <p>{item.id === "citation" ? "인용문이 첨부한 원문에 그대로 있는지 찾아 첫 일치 줄을 표시합니다." :
        "질문에 쓴 낱말이 얼마나 들어 있는지에 따라 발췌를 정렬합니다."}</p>
      <details><summary>배포본 확인 정보</summary><p>AGS 동봉본 · 실행 전 SHA-256 대조</p><code>{item.digest}</code></details>
      <p>허용 범위 · 이번에 입력한 문구와 선택한 발췌의 ID·본문 읽기</p>
      {!item.available && <output>배포 파일을 확인하세요.{item.runtime === "Python" && " 서버의 AGS_EXTENSION_PYTHON에 Python 3 실행 파일의 절대 경로가 필요합니다."}</output>}
      <button type="button" disabled={busy || (!item.available && !item.enabled)} onClick={() => void toggle(item)}>
        {item.title} {item.enabled ? "끄기" : "권한 확인하고 켜기"}
      </button>
    </section>)}
    {catalog.error && <p role="alert">{catalog.error}</p>}
  </div>;
}

export function ExtensionRun({token, session, item, input, refs}: {
  token: string; session: string; item: LocalExtension; input: string; refs: FileReference[];
}) {
  const [result, setResult] = useState<ExtensionResult>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function run() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError(""); setResult(undefined);
    try {
      const response = await api(token, `/api/sessions/${session}/extensions/${item.id}`, "POST",
        {approved: true, digest: item.digest, input, ids: refs.map(r => r.id)}, controller.signal);
      const data = await response.json();
      if (!controller.signal.aborted) setResult(data);
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "실행하지 못했습니다."); }
    finally { if (!controller.signal.aborted) setBusy(false); request.current = null; }
  }
  return <section>
    <button type="button" disabled={busy || !input.trim() || !refs.length || !item.available} onClick={() => void run()}>
      {busy ? "실행 중…" : `선택한 발췌로 ${item.title} 실행`}
    </button>
    {error && <p role="alert">{error}</p>}
    {result && <div aria-live="polite">
      {item.id === "citation" && <strong>{result.rows.length ? "원문과 일치" : "선택한 발췌에 일치하는 문구가 없습니다."}</strong>}
      <ol>{result.rows.map(row => {
        const ref = refs.find(r => r.id === row.id);
        return ref && <li key={row.id}>{ref.project} / {ref.path} · {item.id === "citation" ?
          `${ref.start + row.value}줄` : `낱말 일치 ${Math.round(row.value * 100)}%`}</li>;
      })}</ol>
    </div>}
  </section>;
}

export function ExtensionPage({token, session, item}: {token: string; session: string | undefined; item: LocalExtension}) {
  const [refs, setRefs] = useState<FileReference[]>([]);
  const [ids, setIds] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    api(token, `/api/sessions/${session}/references`, "GET", undefined, controller.signal).then(r => r.json())
      .then(data => { if (!controller.signal.aborted) setRefs(data); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [session, token]);
  return <div className="developer-api">
    <label>{item.id === "citation" ? "확인할 인용문" : "검색할 낱말"}<textarea value={input} maxLength={2000}
      onChange={e => setInput(e.target.value)} /></label>
    {refs.length ? <fieldset><legend>검사할 발췌</legend>{refs.map(ref => <div key={ref.id}>
      <label className="match-case"><input type="checkbox" checked={ids.includes(ref.id)} disabled={ref.paused}
        onChange={e => setIds(e.target.checked ? [...ids,ref.id] : ids.filter(id => id !== ref.id))} />
        {ref.project} / {ref.path} · {ref.start}–{ref.end}줄{ref.paused && " · 참조 꺼짐"}</label>
      {ids.includes(ref.id) && <pre>{ref.text}</pre>}
    </div>)}</fieldset> : <p>현재 대화에 검사할 파일 구간을 첨부하세요.</p>}
    {session && <ExtensionRun key={JSON.stringify([input,ids])} token={token} session={session} item={item}
      input={input} refs={refs.filter(ref => !ref.paused && ids.includes(ref.id))} />}
    {error && <p role="alert">{error}</p>}
  </div>;
}
