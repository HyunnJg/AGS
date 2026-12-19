import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { EmbeddingProvider, EmbeddingTarget, SearchComparison } from "../../../packages/contracts/src/embeddings.ts";
import { embeddingProviders, voyageTextModels } from "../../../packages/contracts/src/embeddings.ts";
import { providerNames, type CatalogModel, type ProviderOption } from "../../../packages/contracts/src/providers.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import { api, SettingsConflict } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { SourceDialog } from "./GroundingSources.tsx";
import { RankerActions } from "./LocalExtensions.tsx";
import { ProviderActions, ProviderConnection, ProviderPicker, type OpenProviderHistory } from "./ProviderConnection.tsx";

const settingsPath = "/api/settings/embeddings";
export function useTargets(token: string, paused = false) {
  const [targets, setTargets] = useState<EmbeddingTarget[]>([]);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [requestPath, setRequestPath] = useState({ path: settingsPath });
  useEffect(() => {
    if (paused) {
      setReady(false);
      setError("");
      return;
    }
    const request = new AbortController();
    api(token, requestPath.path, "GET", undefined, request.signal).then(r => r.json()).then(rows => {
      if (request.signal.aborted) return;
      setTargets(rows);
      setReady(true);
    }).catch(e => { if (!request.signal.aborted) setError(e.message); });
    return () => request.abort();
  }, [token, requestPath, paused]);
  return { targets, setTargets, error, setError, ready, refresh: () => {
    setReady(false);
    setRequestPath({path: settingsPath});
  } };
}

export function EmbeddingSummary({ token, editing, edit }: {
  token: string; editing: boolean;
  edit: (provider: EmbeddingProvider, opener: HTMLButtonElement) => void;
}) {
  const { targets, ready, error, setError, refresh } = useTargets(token, editing);
  return <section className="embedding-summary" aria-label="의미 검색 모델">
    <h4>의미 검색 모델</h4>
    <p>이 PC에 등록한 정보입니다. 실제 요청 결과는 공급자 설정의 ‘최근 호출 보기’에서 확인하세요.</p>
    {error && <div>
      <p role="alert">{error}</p>
      <button type="button" onClick={() => { setError(""); refresh(); }}>임베딩 설정 다시 읽기</button>
    </div>}
    <ul>
      {embeddingProviders.map(provider => {
        const target = ready && targets.find(t => t.provider === provider);
        const name = providerNames[provider];
        const action = !target ? "설정" : target.model ? "변경" : "등록";
        const status = !target ? error ? "확인 필요" : "확인 중…" :
          !target.enabled ? "연결 필요" : target.hasKey ? "키 등록됨" : "키 없이 사용";
        return <li key={provider}>
          <div>
            <strong>{name}</strong> <small>{status}</small>
            <span>{target ? target.model || "모델 미등록" : "—"}</span>
          </div>
          <button type="button" aria-label={`${name} 임베딩 모델 ${action}`} onClick={e=>edit(provider,e.currentTarget)}>
            {action}
          </button>
        </li>;
      })}
    </ul>
  </section>;
}

export function EmbeddingSettings({token,onOptions,initialProvider = "openai",openHistory,onBusy,onSaved}: {
  token:string; onOptions:(options:ProviderOption[])=>void; initialProvider?:EmbeddingProvider;
  openHistory:OpenProviderHistory; onBusy:(value:boolean)=>void; onSaved?:()=>void;
}) {
  const { targets, setTargets, error, setError, ready, refresh } = useTargets(token);
  const [selected, setSelected] = useState(initialProvider);
  const target = targets.find(t => t.provider === selected);
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [models, setModels] = useState<CatalogModel[]>();
  const [savingConnection, setSavingConnection] = useState(false);
  const [connectionDirty, setConnectionDirty] = useState(false);
  const modelInput = useRef<HTMLInputElement>(null);
  function connectionSaved(options: ProviderOption[]) {
    onOptions(options);
    modelInput.current?.focus();
    setConnectionDirty(false);
    setModels(undefined);
    setError("");
    setNotice("연결 설정을 저장했습니다.");
    refresh();
  }
  const canList = selected === "openai" || selected === "gemini";
  const candidates = selected === "voyage" ? voyageTextModels.map(id => ({id, name:id})) : models;
  async function loadModels() {
    if (!target?.enabled || !canList) return;
    setBusy(true); setNotice(""); setError("");
    try {
      const response = await api(token, `/api/providers/${target.provider}/embedding-models?refresh=1`);
      setModels(await response.json());
    } catch (e) {
      setModels(undefined);
      setError(e instanceof Error ? e.message : "모델 목록을 불러오지 못했습니다.");
    } finally { setBusy(false); }
  }
  async function save() {
    if (!target || draft === undefined || connectionDirty) return;
    setBusy(true); onBusy(true); setError(""); setNotice("");
    try {
      const response = await api(token, settingsPath, "PUT", {
        provider: target.provider, revision: target.revision, model: draft.trim(),
      });
      setTargets(await response.json()); setDraft(undefined); setNotice("임베딩 모델 설정을 저장했습니다.");
      onSaved?.();
    } catch (e) {
      if (e instanceof SettingsConflict) refresh();
      setError(e instanceof Error ? e.message : "설정을 저장하지 못했습니다.");
    } finally { setBusy(false); onBusy(false); }
  }
  const picker = <ProviderPicker label="임베딩 공급자" value={selected} choices={embeddingProviders}
    disabled={busy || savingConnection || connectionDirty || !ready} select={id=>{
      setSelected(id); setDraft(undefined); setModels(undefined); setNotice(""); setError("");
    }} />;
  return <>
    <section className="provider-setup">
      {picker}
      {target && (ready || !error) ? <ProviderConnection key={`${selected}:${target.revision}`} token={token} provider={selected}
        enabled={target.enabled} locked={busy || savingConnection || !ready} openHistory={openHistory}
        onBusy={value=>{ setSavingConnection(value); onBusy(value); }}
        onDirty={setConnectionDirty} onSave={connectionSaved} />
        : <ProviderActions provider={selected} status={error ? "상태 확인 필요" : "확인 중…"} openHistory={openHistory} disabled={!error} />}
    </section>
    <section className="embedding-setting">
    <h3>임베딩 전용 모델</h3>
    <p>첨부 자료와 구간 요약의 의미 검색에 씁니다. 저장할 때는 공급자를 호출하지 않습니다.</p>
    {ready && target && <small>{target.model ? "저장된 모델 · " + target.model
      : target.enabled ? "임베딩 모델 · 모델 선택 필요" : "임베딩 모델 · 연결 필요"}</small>}
    {connectionDirty && <small>먼저 연결 변경을 저장하거나 취소하세요.</small>}
    {canList && <button type="button" disabled={!ready || !target?.enabled || busy || savingConnection || connectionDirty} onClick={() => void loadModels()}>
      임베딩 모델 목록 불러오기
    </button>}
    {candidates && (candidates.length ? <label>{selected === "voyage" ? "기본 제공 임베딩 모델" : "계정에서 조회한 임베딩 모델"}<select disabled={busy}
      value={candidates.some(m => m.id === (draft ?? target?.model)) ? (draft ?? target?.model) : ""}
      onChange={e => { setDraft(e.target.value); setNotice(""); }}>
      <option value="" disabled>모델 선택</option>
      {candidates.map(m => <option key={m.id} value={m.id}>{m.name === m.id ? m.id : `${m.name} · ${m.id}`}</option>)}
    </select></label> : <p>조회된 임베딩 모델이 없습니다. 모델 ID를 직접 입력할 수 있습니다.</p>)}
    <label>임베딩 모델 ID<input ref={modelInput} placeholder="직접 입력" value={draft ?? target?.model ?? ""} disabled={!target || busy} maxLength={256}
      onChange={e => { setDraft(e.target.value); setNotice(""); }} /></label>
    {ready && target && !target.enabled && <small>모델을 사용하려면 {providerNames[target.provider]} 연결을 등록하세요.</small>}
    <button type="button" disabled={!ready || busy || savingConnection || connectionDirty || draft === undefined || draft.trim() === target?.model} onClick={() => void save()}>임베딩 모델 저장</button>
    {ready && notice && <output>{notice}</output>}{error && <p role="alert">{error}</p>}
    {!ready && error && <button type="button" onClick={() => { setError(""); refresh(); }}>임베딩 설정 다시 읽기</button>}
    </section>
  </>;
}

export function ComparisonError({ message }: { message: string }) {
  const alert = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    alert.current?.scrollIntoView({ block: "center" });
  }, []);
  return <p ref={alert} role="alert">{message}</p>;
}

export function ComparisonResultHeading({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // 결과가 처음 나타날 때만 이동한다. 원문을 닫을 때는 읽던 결과의 초점을 유지한다.
  useLayoutEffect(() => {
    const title = heading.current;
    if (!title) return;
    title.focus({ preventScroll: true });
    if (document.activeElement === title) title.scrollIntoView({ block: "start" });
  }, []);
  return <h3 ref={heading} tabIndex={-1}>{children}</h3>;
}

export function ComparisonModel({ usable, target, select }: {
  usable: EmbeddingTarget[]; target: EmbeddingTarget | undefined; select: (provider: string) => void;
}) {
  return <>
    <label>비교에 사용할 모델<select value={target?.provider ?? ""} onChange={e => select(e.target.value)}>
      {usable.map(t => <option key={t.provider} value={t.provider}>{providerNames[t.provider]} · {t.model}</option>)}
    </select></label>
    {target ? <small>전송 주소 · {target.baseUrl}</small> : <p>설정 → AI 제공자 → 임베딩 모델에서 연결과 모델을 등록하세요.</p>}
  </>;
}

export function ComparisonView({title, close, children}: {
  title: string; close: (() => void) | undefined; children: ReactNode;
}) {
  return close ? <ChatDialog title={title} close={close}>{children}</ChatDialog>
    : <section aria-label={title} className="material-comparison">{children}</section>;
}

export function EmbeddingComparison({ token, session, refs, close }: {
  token: string; session: string; refs: FileReference[]; close?: () => void;
}) {
  const { targets, error, setError } = useTargets(token);
  const usable = targets.filter(t => t.enabled && t.model);
  const [provider, setProvider] = useState("");
  const target = usable.find(t => t.provider === provider) ?? usable[0];
  const [query, setQuery] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [result, setResult] = useState<SearchComparison>();
  const [passage, setPassage] = useState<{ id: string; start: number; end: number }>();
  const openedRef = passage && refs.find(ref => ref.id === passage.id);
  const openedSource = passage && result?.sources[passage.id];
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const selected = refs.filter(ref => !ref.paused && ids.includes(ref.id));
  // The materials window can remove an excerpt while the comparison stays mounted.
  useEffect(() => {
    const valid = ids.filter(id => refs.some(row => row.id === id && !row.paused));
    if (valid.length === ids.length) return;
    request.current?.abort();
    setIds(valid);
    setResult(undefined);
    setPassage(undefined);
  }, [refs, ids]);
  async function compare() {
    if (!target || !query.trim() || !selected.length || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setResult(undefined); setError("");
    try {
      const response = await api(token, `/api/sessions/${session}/search-comparison`, "POST", {
        approved: true, provider: target.provider, model: target.model, revision: target.revision, baseUrl: target.baseUrl,
        query: query.trim(), ids: selected.map(r => r.id),
      }, controller.signal);
      const data = await response.json();
      if (!controller.signal.aborted) setResult(data);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "비교하지 못했습니다.");
    } finally { request.current = null; setBusy(false); }
  }
  function label(id: string) {
    const ref = refs.find(item => item.id === id);
    return ref ? `${ref.project} / ${ref.path} · ${ref.start}–${ref.end}줄 · ${ref.version.slice(0, 8)}` : "제거된 발췌";
  }
  function resultRow(id: string, score?: number) {
    const ref = refs.find(item => item.id === id);
    if (!ref) return <li key={id}>제거된 발췌</li>;
    const lines = ref.text.split("\n");
    const match = lines.findIndex(line => line.toLowerCase().includes(query.trim().toLowerCase()));
    // Similarity ranks the entire excerpt; show its beginning when there is no literal match.
    const offset = Math.max(0, match);
    const preview = lines.slice(offset, offset + 3);
    const start = ref.start + offset, end = start + preview.length - 1;
    return <li key={id}>
      {label(id)}{score !== undefined && ` · 코사인 유사도 ${score.toFixed(3)}`}
      <blockquote>{preview.join("\n")}</blockquote>
      <button type="button" aria-haspopup="dialog" disabled={ref.paused}
        aria-label={`${ref.path} · ${start}–${end}줄 원문 열기`} onClick={() => setPassage({id, start, end})}>
        {start === end ? start : `${start}–${end}`}줄 원문 열기
      </button>
      {(start !== ref.start || end !== ref.end) && <button type="button" aria-haspopup="dialog" disabled={ref.paused}
        onClick={() => setPassage({id, start:ref.start, end:ref.end})}>발췌 전체 열기</button>}
    </li>;
  }
  return <><ComparisonView title="문구·의미 검색 비교" close={close}>
    <div className="embedding-compare">
      <fieldset disabled={busy}>
        <label>비교 질문<input maxLength={120} value={query} onChange={e => { setQuery(e.target.value); setResult(undefined); }} /></label>
        <ComparisonModel usable={usable} target={target} select={value => { setProvider(value); setResult(undefined); }} />
        <strong>함께 보낼 발췌</strong>
        {refs.map(ref => <div key={ref.id}>
          <label className="match-case"><input type="checkbox" checked={ids.includes(ref.id)} disabled={ref.paused}
            onChange={e => { setIds(e.target.checked ? [...ids, ref.id] : ids.filter(id => id !== ref.id)); setResult(undefined); }} />
            {label(ref.id)}{ref.paused && " · 참조 꺼짐"}</label>
          {ids.includes(ref.id) && <pre>{ref.text}</pre>}
        </div>)}
        <small>{target?.provider === "voyage" ? "승인하면 Voyage AI에 질문을 먼저 보내고, 선택한 원문을 묶어서 한 번 더 보냅니다."
          : "승인하면 질문과 선택한 원문을 임베딩 API에 한 번 보냅니다."} 사용료가 발생할 수 있습니다.</small>
        {error && <ComparisonError message={error} />}
        <button type="button" disabled={!target || !query.trim() || !selected.length || selected.length !== ids.length}
          onClick={() => void compare()}>승인하고 검색 비교</button>
      </fieldset>
      <RankerActions token={token} session={session} input={query} refs={selected} />
      {busy && <output>두 검색 결과를 비교하는 중…</output>}
      {result && <div className="comparison-results" aria-live="polite">
        <section><ComparisonResultHeading>문구 일치</ComparisonResultHeading>
        {result.literal.length ? <ul>{result.literal.map(id => resultRow(id))}</ul> : <p>질문과 일치하는 문구가 없습니다.</p>}
        </section><section><h3>의미 유사도순</h3>
        <small>선택한 모든 발췌를 질문과 가까운 순서로 표시합니다.</small>
        <ol>{result.semantic.map(hit => resultRow(hit.id, hit.score))}</ol>
        </section>
      </div>}
    </div>
  </ComparisonView>
    {openedRef && !openedRef.paused && openedSource && passage && <SourceDialog token={token} source={openedSource}
      location={{...openedRef, start:passage.start, end:passage.end}} close={() => setPassage(undefined)} />}
  </>;
}
