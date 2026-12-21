import { useEffect, useRef, useState } from "react";
import type { ExtensionRunResponse, ExtensionValues, LocalExtension } from "../../../packages/contracts/src/extensions.ts";
import { SourceDialog } from "./GroundingSources.tsx";
import type { MemoryCandidate } from "../../../packages/contracts/src/embeddings.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { PluginRegistration } from "./PluginRegistration.tsx";

const path = "/api/settings/extensions";
const catalogChannel = "ags-extension-catalog";
export function useLocalExtensions(token: string, settingsOpen = false) {
  const [items, setItems] = useState<LocalExtension[]>([]);
  const notifications = useRef<BroadcastChannel | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: Recheck the catalog when entering or leaving settings.
  useEffect(() => {
    const load = () => {
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      api(token, path, "GET", undefined, controller.signal).then(r => r.json()).then(rows => {
        if (!controller.signal.aborted) {
          setItems(previous => JSON.stringify(previous) === JSON.stringify(rows) ? previous : rows);
          setError("");
        }
      }).catch(e => { if (!controller.signal.aborted) { setItems([]); setError(e.message); } });
    };
    const channel = new BroadcastChannel(catalogChannel);
    notifications.current = channel;
    channel.onmessage = () => { setItems([]); load(); };
    window.addEventListener("focus", load);
    load();
    return () => { pending.current?.abort(); notifications.current = null; channel.close(); window.removeEventListener("focus", load); };
  }, [token, settingsOpen]);
  function update(rows: LocalExtension[]) {
    pending.current?.abort();
    setItems(rows);
    notifications.current?.postMessage("changed");
  }
  return {items, setItems:update, error, setError};
}

export function ExtensionPreferences({item, token, update}: {
  item: LocalExtension; token: string; update: (items: LocalExtension[]) => void;
}) {
  const [values, setValues] = useState<ExtensionValues>(item.values);
  const [revision, setRevision] = useState(item.revision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  function change(key: string, value: string | number | boolean) {
    setValues(current => ({...current, [key]: value}));
    setSaved(false);
  }
  async function save() {
    setBusy(true); setError("");
    try {
      const response = await api(token, `${path}/${item.id}/args`, "PUT", {values, digest: item.digest, revision});
      const items: LocalExtension[] = await response.json();
      const current = items.find(entry => entry.id === item.id);
      if (current) setRevision(current.revision);
      update(items); setSaved(true);
    } catch (e) { setError(e instanceof Error ? e.message : "설정을 저장하지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <details><summary>{item.fields ? "작업실 바로가기 설정" : "모든 대화에 적용할 설정"}</summary>
    <form onSubmit={e => { e.preventDefault(); void save(); }}><fieldset disabled={busy}>
      <legend>{item.name} 설정</legend>
      {item.args.map(arg => <div key={arg.key}>
        <label htmlFor={`${item.id}-${arg.key}`} className={arg.type === "boolean" ? "match-case" : undefined}>{arg.label}
          {arg.type === "boolean" ? <input id={`${item.id}-${arg.key}`} type="checkbox" checked={values[arg.key] === true}
            onChange={e => change(arg.key, e.target.checked)} /> :
           arg.type === "select" ? <select id={`${item.id}-${arg.key}`} value={String(values[arg.key])} onChange={e => change(arg.key, e.target.value)}>
             {arg.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select> :
           arg.type === "number" ? <input id={`${item.id}-${arg.key}`} type="number" required min={arg.min} max={arg.max} step={1} value={String(values[arg.key])}
             onChange={e => change(arg.key, e.target.value === "" ? "" : e.target.valueAsNumber)} /> :
           <input id={`${item.id}-${arg.key}`} maxLength={arg.maxLength} value={String(values[arg.key])} onChange={e => change(arg.key, e.target.value)} />}
        </label><small>{arg.description}</small>
      </div>)}
      <button type="submit" disabled={item.args.every(arg => values[arg.key] === item.values[arg.key])}>설정 저장</button>
      {saved && <output>모든 대화에 적용했습니다.</output>}{error && <p role="alert">{error}</p>}
    </fieldset></form>
  </details>;
}

const permissionNames = {"models:invoke":"등록 모델 조회와 사용자가 확인한 문구 전송", "plugin-storage:readwrite":"이 작업실의 기록 읽기·저장·삭제", "draft:insert":"사용자가 확인한 문구를 대화 초안에 추가", "selected-replies:read":"선택한 답변 읽기", "handoff:edit":"대화별 노트 저장과 선택 항목의 초안 전달",
  "input:read": "입력한 문구 읽기", "selected-excerpts:read": "선택한 발췌 ID·본문 읽기",
  "selected-summaries:read": "선택한 구간 요약 본문 읽기", "reply-display:read": "열린 대화에서 완료된 답변의 표시문 자동 읽기"};
const slotNames = {workflow:"순차 처리", workspace:"왼쪽 메뉴 작업실", panel:"전용 도구 화면", ranker: "검색 순위", "message-action": "메시지 작업", display: "답변 표시", handoff:"작업 인수인계"};

export function ExtensionManager({ token, catalog }: {
  token: string; catalog: ReturnType<typeof useLocalExtensions>;
}) {
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState("");
  async function remove(item: LocalExtension) {
    setBusy(true); catalog.setError("");
    try {
      const response = await api(token,`/api/settings/plugins/${item.id}`,"DELETE",{digest:item.digest});
      catalog.setItems(await response.json()); setRemoving("");
    } catch (e) { catalog.setError(e instanceof Error ? e.message : "플러그인을 삭제하지 못했습니다."); }
    finally { setBusy(false); }
  }
  async function toggle(item: LocalExtension, connection = false) {
    setBusy(true); catalog.setError("");
    try {
      const response = await api(token, `${path}/${item.id}${connection ? "/connection" : ""}`, "PUT", connection ? {
        connected: !item.connection, digest:item.digest,
      } : {
        enabled: !item.enabled, approved: !item.enabled, digest: item.digest, connection:item.connection,
      });
      catalog.setItems(await response.json());
    } catch (e) { catalog.setError(e instanceof Error ? e.message : "설정을 저장하지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <div className="developer-api">
    <PluginRegistration token={token} update={catalog.setItems} />
    <p>작업실 패키지를 켜면 왼쪽 목록에 나타납니다. 작업실 바로가기 설정에서 ＋ 메뉴와 오른쪽에 표시할 이름과 순서를 정할 수 있습니다.</p>
    {catalog.items.map(item => <section key={item.id}>
      <h4>{item.title} · {item.workflow ? "순차 처리 패키지" : item.fields ? "작업실 패키지" : item.id.startsWith("user-") ? "사용자 JS" : item.runtime}</h4>
      <p>{item.description}</p>
      <details><summary>배포본 확인 정보</summary><p>{item.id.startsWith("user-") ? "사용자 파일" : "AGS 동봉본"} v{item.version} · {item.slots.map(slot => slotNames[slot]).join(", ")} · {item.id}</p>
        <p>승인 대상 SHA-256</p><code>{item.digest}</code></details>
      {item.runtime==="MCP" ? <>
        <p>{item.connection ? "허용 범위 · 이 PC에서 실행할 때마다 확인한 문구와 선택한 발췌 본문만 읽습니다." :
          "연결하면 이 PC에 동봉된 도구 목록만 확인합니다. 대화와 발췌는 읽지 않습니다."}</p>
        {item.connection && <small>연결을 해제하거나 서버를 다시 시작하면 권한이 사라집니다.</small>}
      </> : <p>허용 범위 · {item.permissions.map(permission => permissionNames[permission]).join(", ")}</p>}
      {item.slots.includes("display") && <p>켜면 기존 답변과 새로 완료된 답변에 자동 적용됩니다. 끄면 이전 표시로 돌아갑니다.</p>}
      {item.args.length > 0 && <ExtensionPreferences key={item.digest} token={token} item={item} update={catalog.setItems} />}
      {!item.available && <output>배포 파일을 확인하세요.{item.runtime === "Python" && " 서버의 AGS_EXTENSION_PYTHON에 Python 3 실행 파일의 절대 경로가 필요합니다."}</output>}
      <div className={item.runtime==="MCP" ? "mcp-controls" : undefined}>
        {(item.runtime!=="MCP" || item.connection) &&
          <button type="button" disabled={busy || (!item.available && !item.enabled)} onClick={() => void toggle(item)}>
            {item.title} {item.enabled ? "끄기" : "권한 확인하고 켜기"}
          </button>}
        {item.runtime==="MCP" && <>
          <button type="button" disabled={busy || (!item.available && !item.connection)} onClick={()=>void toggle(item,true)}>
            {item.connection ? "MCP 연결 해제" : "로컬 MCP 연결하고 도구 확인"}
          </button>
          <output>{item.connection ? item.enabled ? "연결됨 · 켜짐" : "연결됨 · 꺼짐" : "연결 안 됨"}</output>
        </>}
      </div>
      {item.id.startsWith("user-") && (removing === item.digest ? <div>
        <p>{(item.workflow || item.fields || !item.available) ? "등록 사본과 이 플러그인에 저장한 설정·기록을 모두 삭제합니다." : "작업실에 등록한 사본과 전역 설정을 삭제합니다."} 선택했던 원본 파일은 보관됩니다.</p>
        <button type="button" disabled={busy} onClick={() => void remove(item)}>등록 사본 삭제 확인</button>
        <button type="button" disabled={busy} onClick={() => setRemoving("")}>삭제 취소</button>
      </div> : <button type="button" disabled={busy} onClick={() => setRemoving(item.digest)}>{item.title} 삭제</button>)}
    </section>)}
    {catalog.error && <p role="alert">{catalog.error}</p>}
  </div>;
}

type RunSelection = {refs: FileReference[]; memory?: never} | {refs?: never; memory: {
  scope: string; candidates: MemoryCandidate[]; open: (version: string) => void;
}};
type RunProps = {token: string; session: string; input: string} & RunSelection;

export function RankerActions(props: RunProps) {
  const {items, error} = useLocalExtensions(props.token);
  const permission = props.memory ? "selected-summaries:read" : "selected-excerpts:read";
  const selected = props.memory?.candidates ?? props.refs ?? [];
  const rankers = items.filter(item => item.activation && item.slots.includes("ranker") && item.permissions.includes(permission));
  if (error) return <p role="alert">{error}</p>;
  if (!rankers.length) return null;
  return <section aria-label="로컬 확장 순위"><h3>로컬 확장 순위</h3>
    <small>선택한 자료로 이 PC에서 계산합니다. 임베딩 모델 없이 사용할 수 있습니다.</small>
    {rankers.map(item => <ExtensionRun key={JSON.stringify([item.id,item.activation,item.revision,props.session,props.input,props.memory?.scope,selected.map(r => r.id)])}
      {...props} item={item} />)}
  </section>;
}

function validToolId(value:unknown) {
  return typeof value === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

function matchesSelection(data:ExtensionRunResponse, ids:string[], refs:FileReference[], ranked:boolean) {
  if (data?.protocol !== 1 || !Array.isArray(data.rows) || !data.sources ||
    typeof data.sources !== "object" || Array.isArray(data.sources) ||
    (ranked ? data.rows.length !== ids.length : data.rows.length > ids.length)) return false;
  const seen = new Set<string>();
  for (const row of data.rows) {
    if (!ids.includes(row?.id) || seen.has(row.id) || !Number.isFinite(row.value) || row.value < 0) return false;
    seen.add(row.id);
    if (ranked) {
      if (row.value > 1) return false;
    } else {
      const ref = refs.find(r => r.id === row.id);
      if (!ref || !Number.isInteger(row.value) || row.value > ref.end - ref.start ||
        row.value >= ref.text.split("\n").length) return false;
    }
  }
  // A matching excerpt can outlive its linked folder. Only supplied links need a source.
  return Object.entries(data.sources).every(([id,source]) => seen.has(id) && refs.some(ref => ref.id === id) &&
    validToolId(source?.project) && typeof source.rootKey === "string" && /^[a-f0-9]{64}$/.test(source.rootKey));
}

export function ExtensionRun({token, session, item, input, refs = [], memory}: RunProps & {item: LocalExtension}) {
  const ids = (memory?.candidates ?? refs).map(row => row.id);
  const [result, setResult] = useState<ExtensionRunResponse>();
  const [opened, setOpened] = useState("");
  const openedRef = refs.find(ref => ref.id === opened && !ref.paused);
  const openedSource = result?.sources[opened];
  const openedHit = result?.rows.find(row => row.id === opened);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"승인 준비" | "실행" | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function run() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPhase("승인 준비"); setError(""); setResult(undefined); setOpened("");
    let stage = "승인 준비";
    try {
      const endpoint=`/api/sessions/${session}/extensions/${item.id}${memory ? "/memory-rank" : ""}`;
      const plan={digest:item.digest,activation:item.activation,input,ids,...(memory && {scope:memory.scope})};
      const prepared = await api(token,endpoint+"/prepare","POST",plan,controller.signal);
      const ticket = (await prepared.json().catch(() => null))?.ticket;
      if (controller.signal.aborted) return;
      if (!validToolId(ticket)) throw new Error("일회용 승인을 확인할 수 없어 실행하지 않았습니다.");
      stage = "실행 요청";
      setPhase("실행");
      const response = await api(token,endpoint,"POST",{...plan,ticket,approved:true},controller.signal);
      stage = "결과 확인";
      const data = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!matchesSelection(data,ids,refs,item.slots.includes("ranker")))
        throw new Error("응답 형식이나 선택한 자료와 맞지 않아 결과를 표시하지 않았습니다.");
      setResult(data);
    } catch (e) {
      if (!controller.signal.aborted) setError(stage + " 실패 · " +
        (e instanceof Error && !(e instanceof TypeError) ? e.message : "작업실 연결을 확인하세요."));
    } finally { if (!controller.signal.aborted) setPhase(null); request.current = null; }
  }
  return <section>
    {item.runtime==="MCP" && <small>실행하면 위 문구와 선택한 발췌 본문 {ids.length}건을 이 PC의 MCP 도구가 한 번 읽습니다.</small>}
    <button type="button" disabled={!!phase || !input.trim() || input.length > 2000 || !ids.length || !item.activation} onClick={() => void run()}>
      {phase ? phase + " 중…" : item.runtime==="MCP" ? "선택한 발췌로 한 번 실행" : `선택한 ${memory ? "요약으로" : "발췌로"} ${item.title} 실행`}
    </button>
    {error && <p role="alert">{error}</p>}
    {result && <div aria-live="polite">
      {item.slots.includes("message-action") && <strong>{result.rows.length ?
        (item.runtime==="MCP" ? "공백을 제외하고 일치" : "원문과 일치") : "선택한 발췌에 일치하는 문구가 없습니다."}</strong>}
      <ol>{result.rows.map(row => {
        if (memory) {
          const summary = memory.candidates.find(candidate => candidate.id === row.id);
          return summary && <li key={row.id}>{summary.summary.slice(0, 80)} · 순위 점수 {Math.round(row.value * 100)}%
            <button type="button" onClick={() => memory.open(summary.version)}>원본 대화 열기</button></li>;
        }
        const ref = refs.find(r => r.id === row.id);
        return ref && <li key={row.id}><span>{ref.project} / {ref.path} · {item.slots.includes("message-action") ?
          `${ref.start + row.value}줄` : `순위 점수 ${Math.round(row.value * 100)}%`}</span>
          {item.slots.includes("message-action") && result.sources[row.id] &&
            <button type="button" aria-haspopup="dialog" onClick={() => setOpened(row.id)}>일치한 원문 열기</button>}
        </li>;
      })}</ol>
    </div>}
    {openedRef && openedSource && openedHit && <SourceDialog token={token} source={openedSource}
      location={{...openedRef, start: openedRef.start + openedHit.value,
        end: Math.min(openedRef.end, openedRef.start + openedHit.value + input.split("\n").length - 1)}}
      close={() => setOpened("")} />}
  </section>;
}

export function ExtensionPage({token, session, item}: {token: string; session: string | undefined; item: LocalExtension}) {
  const [refs, setRefs] = useState<FileReference[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    api(token, `/api/sessions/${session}/references`, "GET", undefined, controller.signal).then(r => r.json())
      .then(data => { if (!controller.signal.aborted) setRefs(data); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [session, token]);
  return <><ExtensionForm token={token} session={session} item={item} refs={refs} />
    {error && <p role="alert">{error}</p>}</>;
}

export function ExtensionForm({token, session, item, refs, initialInput = ""}: {
  token: string; session: string | undefined; item: LocalExtension; refs: FileReference[]; initialInput?: string;
}) {
  const [ids, setIds] = useState<string[]>([]);
  const [input, setInput] = useState(initialInput);
  const selected = refs.filter(ref => !ref.paused && ids.includes(ref.id));
  const field = useRef<HTMLTextAreaElement>(null);
  const [selection, setSelection] = useState("");
  return <div className="developer-api">
    <label>{item.inputLabel}<textarea ref={field} value={input} maxLength={2000} rows={initialInput ? 4 : 2}
      onSelect={e => setSelection(e.currentTarget.value.slice(e.currentTarget.selectionStart, e.currentTarget.selectionEnd))}
      onChange={e => setInput(e.target.value)} /></label>
    {initialInput && <button type="button" disabled={!selection.trim() || selection.length > 2000}
      onClick={() => { setInput(selection); setSelection(""); field.current?.focus(); }}>선택한 문구만 사용</button>}
    {input.length > 2000 && <p>확인할 문구를 2,000자 이내로 선택하세요.</p>}
    {refs.length ? <fieldset><legend>검사할 발췌</legend>{refs.map(ref => <div key={ref.id}>
      <label className="match-case"><input type="checkbox" checked={ids.includes(ref.id)} disabled={ref.paused}
        onChange={e => setIds(e.target.checked ? [...ids,ref.id] : ids.filter(id => id !== ref.id))} />
        {ref.project} / {ref.path} · {ref.start}–{ref.end}줄{ref.paused && " · 참조 꺼짐"}</label>
      {ids.includes(ref.id) && <pre>{ref.text}</pre>}
    </div>)}</fieldset> : <p>현재 대화에 검사할 파일 구간을 첨부하세요.</p>}
    {session && <ExtensionRun key={JSON.stringify([session,item.activation,input,selected.map(ref => ref.id),item.revision])} token={token} session={session} item={item}
      input={input} refs={selected} />}
  </div>;
}
