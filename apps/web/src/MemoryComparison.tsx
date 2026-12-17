import { useEffect, useRef, useState } from "react";
import { memoryRecency, type MemoryCandidates, type MemoryComparison as Ranking } from "../../../packages/contracts/src/embeddings.ts";
import { api } from "./api.ts";
import { CheckpointSourceDialog } from "./CheckpointSourceDialog.tsx";
import { ComparisonError, ComparisonModel, ComparisonResultHeading, ComparisonView, useTargets } from "./EmbeddingSearch.tsx";
import { RankerActions } from "./LocalExtensions.tsx";

export function useMemoryCandidates(token: string, session: string) {
  const path = `/api/sessions/${session}/memory-comparison`;
  const [data, setData] = useState<MemoryCandidates>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api(token, path, "GET", undefined, controller.signal).then(r => r.json()).then(rows => {
      if (!controller.signal.aborted) setData(rows);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [token, path]);
  return {path, data, error};
}

export function MemoryComparison({ token, session, close }: { token: string; session: string; close?: () => void }) {
  const {path, data, error:loadError} = useMemoryCandidates(token, session);
  const { targets, error, setError } = useTargets(token);
  const usable = targets.filter(t => t.enabled && t.model);
  const [provider, setProvider] = useState("");
  const target = usable.find(t => t.provider === provider) ?? usable[0];
  const [query, setQuery] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [result, setResult] = useState<Ranking>();
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function compare() {
    if (!target || !data || !ids.length || !query.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setResult(undefined); setError("");
    try {
      const response = await api(token, path, "POST", { approved: true, provider: target.provider, model: target.model,
        baseUrl: target.baseUrl, revision: target.revision, scope: data.scope, ids, query: query.trim() }, controller.signal);
      const ranks = await response.json();
      if (!controller.signal.aborted) setResult(ranks);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "검색 순위를 비교하지 못했습니다.");
    } finally { request.current = null; setBusy(false); }
  }
  return <><ComparisonView title="구간 요약 검색 비교" close={close}>
    <div className="embedding-compare">
      <fieldset disabled={busy}>
        <label>비교 질문<input maxLength={120} value={query} onChange={e => { setQuery(e.target.value); setResult(undefined); }} /></label>
        <ComparisonModel usable={usable} target={target} select={value => { setProvider(value); setResult(undefined); }} />
        <h3>함께 보낼 구간 요약</h3>
        <small>이 섹션의 최근 저장 기록 최대 8건에서 원본과 일치하는 요약을 고릅니다.</small>
        {data?.candidates.map(c => <div key={c.id}>
          <label className="match-case"><input type="checkbox" checked={ids.includes(c.id)} onChange={e => {
            setIds(e.target.checked ? [...ids, c.id] : ids.filter(id => id !== c.id)); setResult(undefined);
          }} />{c.summary.slice(0, 80)} · {c.savedAt === null ? "저장 시각 미상" : new Date(c.savedAt).toLocaleString()}</label>
          {ids.includes(c.id) && <pre>{c.summary}</pre>}
        </div>)}
        {data && !data.candidates.length && <p>비교할 구간 요약이 없습니다.</p>}
        <p>{target?.provider === "voyage" ? "질문을 먼저 보내고 선택한 요약을 묶어 한 번 더 보냅니다." :
          "질문과 선택한 요약을 한 번에 보냅니다."} API 사용료가 발생할 수 있습니다.</p>
        {(loadError || error) && <ComparisonError message={loadError || error} />}
        <button type="button" disabled={!target || !ids.length || !query.trim()} onClick={() => void compare()}>승인하고 기억 비교</button>
      </fieldset>
      {data && <RankerActions token={token} session={session} input={query} memory={{scope:data.scope,
        candidates:data.candidates.filter(c => ids.includes(c.id)), open:setSource}} />}
      {busy && <output>기억을 비교하는 중…</output>}
      {result && <>
        <p>최근성 점수는 저장 시 최대 {memoryRecency.maxBonus}점이며 {memoryRecency.halfLifeDays}일마다 절반으로 줄어듭니다. 저장 시각을 모르면 0점입니다.</p>
        <div className="comparison-results" aria-live="polite">
          {(["semantic", "recent"] as const).map(kind => <section key={kind}>
            {kind === "semantic" ? <ComparisonResultHeading>의미 유사도순</ComparisonResultHeading> : <h3>최근성 반영순</h3>}
            <ol>{result[kind].map(hit => {
              const candidate = data?.candidates.find(c => c.id === hit.id);
              if (!candidate) return null;
              return <li key={hit.id}>{candidate.summary.slice(0, 80)}
                <p>{kind === "recent" ? "합계" : "코사인 유사도"} {hit.score.toFixed(3)}
                  {"bonus" in hit && ` · 최근성 +${Number(hit.bonus).toFixed(3)}`}</p>
                <button type="button" aria-haspopup="dialog" onClick={() => setSource(candidate.version)}>원본 대화 열기</button>
              </li>;
            })}</ol>
          </section>)}
        </div>
      </>}
    </div>
  </ComparisonView>
    {source && <CheckpointSourceDialog token={token} sessionId={session} version={source} close={() => setSource("")} />}
  </>;
}
