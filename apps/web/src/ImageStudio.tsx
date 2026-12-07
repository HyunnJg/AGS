import { useEffect, useRef, useState } from "react";
import { imageModels, imagePrompt, maxImagePrompt, type ImageModel, type ImageJob, type ImageRequest } from "../../../packages/contracts/src/images.ts";
import type { ConnectionView, ProviderOption } from "../../../packages/contracts/src/providers.ts";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { ProviderConnection } from "./ProviderConnection.tsx";

const connectionPath = "/api/settings/connections/openai";
const statusText = { running: "생성 중", completed: "완료", failed: "생성 실패", interrupted: "중단됨" };

function ImageResult({ token, job }: { token: string; job: ImageJob }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = "";
    api(token, `/api/images/${job.id}/result`, "GET", undefined, controller.signal)
      .then(r => r.blob()).then(blob => {
        if (!controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        }
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [job.id, token]);
  if (failed) return <p role="alert">이미지를 열지 못했습니다.</p>;
  return url ? <img className="generated-image" src={url} alt={job.title} onError={() => setFailed(true)} />
    : <output>이미지를 여는 중…</output>;
}

export function ImageStudio({ token, session, onOptions, close }: {
  token: string; session: string; onOptions: (items: ProviderOption[]) => void; close: () => void;
}) {
  const [connection, setConnection] = useState<ConnectionView>();
  const [connecting, setConnecting] = useState(false);
  const [setup, setSetup] = useState(false);
  const [refs, setRefs] = useState<FileReference[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [model, setModel] = useState<ImageModel>(imageModels[0]);
  const [prompt, setPrompt] = useState("");
  const [preview, setPreview] = useState<ImageRequest>();
  const [sending, setSending] = useState(false);
  const lock = useRef(false);
  const [jobs, setJobs] = useState<ImageJob[]>([]);
  const [opened, setOpened] = useState("");
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState(false);
  const [generation, refresh] = useState(0);
  const result = jobs.find(job => job.id === opened);
  const busy = jobs.some(job => job.status === "running");
  useEffect(() => {
    const c = new AbortController();
    Promise.all([api(token, connectionPath, "GET", undefined, c.signal).then(r => r.json()),
      session ? api(token, `/api/sessions/${session}/references`, "GET", undefined, c.signal).then(r => r.json()) : []])
      .then(([view, items]) => { if (!c.signal.aborted) { setConnection(view); setRefs(items); } })
      .catch(() => { if (!c.signal.aborted) setError("연결 또는 참조 자료를 읽지 못했습니다. 작업실을 다시 여세요."); });
    return () => c.abort();
  }, [token, session]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new submission or manual refresh starts a fresh status read.
  useEffect(() => {
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const rows: ImageJob[] = await (await api(token, "/api/images", "GET", undefined, c.signal)).json();
        if (c.signal.aborted) return;
        setJobs(rows); setHistoryError(false);
        if (rows.some(job => job.status === "running")) timer = setTimeout(read, 1000);
      } catch { if (!c.signal.aborted) setHistoryError(true); }
    }
    void read();
    return () => { c.abort(); clearTimeout(timer); };
  }, [token, generation]);
  const chosen = refs.filter(ref => selected.includes(ref.id) && !ref.paused);
  const outgoing = imagePrompt(prompt, chosen.map(ref => ref.text));
  function prepare() {
    if (!connection?.hasKey || !prompt.trim() || outgoing.length > maxImagePrompt) return;
    setError("");
    setPreview({ id: crypto.randomUUID(), model, prompt, preview: outgoing, revision: connection.revision,
      session, references: chosen.map(ref => ref.id) });
  }
  async function submit(request: ImageRequest) {
    if (lock.current) return;
    lock.current = true; setSending(true); setError("");
    try {
      await api(token, "/api/images", "POST", request);
      setPreview(undefined); setOpened(request.id); refresh(v => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "이미지 생성을 시작하지 못했습니다.");
      refresh(v => v + 1);
    } finally { setSending(false); lock.current = false; }
  }
  return <ChatDialog title="이미지 작업실" close={close} className="image-studio">
    <div className="image-columns">
      <section><h3>새 이미지</h3>
        <p>OpenAI · 1024 × 1024 · PNG 한 장</p>
        <button type="button" disabled={!!preview || connecting} aria-expanded={setup}
          onClick={() => setSetup(!setup)}>OpenAI 연결 설정{connection && (connection.hasKey ? " · 키 등록됨" : " · 키 미등록")}</button>
        {setup && <ProviderConnection provider="openai" token={token} enabled={!!connection?.hasKey} locked={connecting}
          onBusy={setConnecting} onSave={async items => {
            onOptions(items);
            try { setConnection(await (await api(token, connectionPath)).json()); setSetup(false); }
            catch { setConnection(undefined); setError("연결 상태를 다시 읽지 못했습니다."); }
          }} />}
        <fieldset disabled={!!preview || connecting}>
          <label>이미지 모델<select aria-label="이미지 모델" value={model} onChange={e => setModel(e.target.value as ImageModel)}>
            {imageModels.map(m => <option key={m}>{m}</option>)}</select></label>
          <label>프롬프트<textarea aria-label="이미지 프롬프트" rows={6} maxLength={maxImagePrompt} value={prompt}
            onChange={e => setPrompt(e.target.value)} /></label>
          {refs.length > 0 && <fieldset><legend>현재 대화에서 보낼 발췌</legend>{refs.map(ref =>
            <label key={ref.id}><input type="checkbox" disabled={ref.paused} checked={selected.includes(ref.id)}
              onChange={e => setSelected(e.target.checked ? [...selected, ref.id] : selected.filter(id => id !== ref.id))} />
              {ref.path} · {ref.start}–{ref.end}줄</label>)}</fieldset>}
        </fieldset>
        {outgoing.length > maxImagePrompt && <p role="alert">프롬프트와 발췌를 합해 8,000자 이내로 줄이세요.</p>}
        {preview ? <section className="image-preview"><h4>OpenAI로 보낼 내용</h4>
          <p>{preview.model} · 1장</p><pre>{preview.preview}</pre>
          <button type="button" disabled={sending} onClick={() => { setPreview(undefined); setError(""); }}>다시 편집</button>
          <button type="button" className="primary" disabled={sending || busy} onClick={() => void submit(preview)}>확인하고 이미지 생성</button>
        </section> : <button type="button" disabled={!connection?.hasKey || connecting || busy || !prompt.trim() || outgoing.length > maxImagePrompt}
          onClick={prepare}>보낼 내용 확인</button>}
        {error && <p role="alert">{error}</p>}
      </section>
      <section><h3>생성 기록</h3>
        {historyError && <p role="alert">생성 기록을 읽지 못했습니다. <button type="button" onClick={() => refresh(v => v + 1)}>다시 읽기</button></p>}
        {!jobs.length && !historyError && <p>생성한 이미지가 없습니다.</p>}
        {busy && <output>생성 중입니다. 작업실을 닫아도 계속 진행됩니다.</output>}
        <ul className="image-jobs">{jobs.map(job => <li key={job.id}><div><strong>{job.title}</strong>
          <small>{job.model} · {statusText[job.status]}</small></div>
          {job.status === "completed" && <button type="button" onClick={() => setOpened(job.id)}>결과 열기</button>}</li>)}</ul>
        {result?.status === "completed" && <ImageResult key={result.id} token={token} job={result} />}
        {result?.status === "failed" && <p role="alert">이미지를 받지 못했습니다. 모델 접근 권한과 프롬프트를 확인하세요.</p>}
      </section>
    </div>
  </ChatDialog>;
}
