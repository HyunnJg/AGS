import { useEffect, useRef, useState } from "react";
import { maxSpeechText, speechModels, speechVoices, type SpeechSettings } from "../../../packages/contracts/src/speech.ts";
import type { ProviderOption } from "../../../packages/contracts/src/providers.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { ProviderActions, ProviderConnection, ProviderPicker, type OpenProviderHistory } from "./ProviderConnection.tsx";

const path = "/api/settings/speech";
function useSpeechSettings(token: string) {
  const [view, setView] = useState<SpeechSettings>();
  const [error, setError] = useState("");
  const [version, refresh] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh after a shared connection changes or the user retries.
  useEffect(() => {
    const controller = new AbortController();
    setView(undefined);
    setError("");
    api(token, path, "GET", undefined, controller.signal).then(r => r.json()).then(value => {
      if (!controller.signal.aborted) setView(value);
    }).catch(() => {
      if (!controller.signal.aborted) setError("음성 설정을 읽지 못했습니다.");
    });
    return () => controller.abort();
  }, [token, version]);
  return { view, setView, error, setError, reload: () => refresh(n => n + 1) };
}

export function SpeechOptions({ token, onOptions, openHistory, onBusy }: {
  token:string; onOptions:(options:ProviderOption[])=>void; openHistory:OpenProviderHistory; onBusy:(value:boolean)=>void;
}) {
  const { view, setView, error, setError, reload } = useSpeechSettings(token);
  const [busy, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  function setBusy(value:boolean) { setPending(value); onBusy(value); }
  return <section className="provider-setup" aria-label="OpenAI 음성 설정">
    <ProviderPicker value="openai" />
    {view ? <ProviderConnection key={`connection:${view.revision}`} token={token} provider="openai" enabled={view.hasKey} locked={busy}
      openHistory={openHistory} onBusy={setBusy} onSave={options => { onOptions(options); setSaved(false); reload(); }} />
      : <ProviderActions provider="openai" status={error ? "상태 확인 필요" : "확인 중…"} openHistory={openHistory} disabled={!error} />}
    {error && <p role="alert">{error} <button type="button" onClick={reload}>다시 읽기</button></p>}
    {view &&
      <form key={view.revision} onChange={() => setSaved(false)} onSubmit={async e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        setBusy(true); setError(""); setSaved(false);
        try {
          setView(await (await api(token, path, "PUT", { revision: view.revision, model: data.get("model"), voice: data.get("voice") })).json());
          setSaved(true);
        } catch (err) { setError(err instanceof Error ? err.message : "음성 설정을 저장하지 못했습니다."); }
        finally { setBusy(false); }
      }}>
        <fieldset disabled={busy}><label>음성 모델<select aria-label="음성 모델" name="model" defaultValue={view.model}>
          {speechModels.map(model => <option key={model}>{model}</option>)}</select></label>
          <label>목소리<select aria-label="목소리" name="voice" defaultValue={view.voice}>
            {speechVoices.map(voice => <option key={voice}>{voice}</option>)}</select></label>
          <button type="submit">음성 설정 저장</button>
        </fieldset>
        {saved && <output>음성 설정을 저장했습니다.</output>}
      </form>
    }
  </section>;
}

export function AnswerSpeech({ token, session, turn, reply, close }: {
  token: string; session: string; turn: string; reply: string; close: () => void;
}) {
  const { view, error: settingsError, reload } = useSpeechSettings(token);
  const [text, setText] = useState(reply);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  const [playing, setPlaying] = useState(false);
  const source = useRef<HTMLTextAreaElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!url) return;
    const player = audio.current;
    void player?.play().catch(() => {});
    return () => {
      player?.pause();
      URL.revokeObjectURL(url);
    };
  }, [url]);
  useEffect(() => {
    const area = source.current;
    if (!area) return;
    function selectRange() {
      if (area) setText(area.value.slice(area.selectionStart, area.selectionEnd) || reply);
    }
    area.addEventListener("selectionchange", selectRange);
    area.addEventListener("select", selectRange);
    return () => {
      area.removeEventListener("selectionchange", selectRange);
      area.removeEventListener("select", selectRange);
    };
  }, [reply]);
  async function generate() {
    if (!view?.hasKey || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError("");
    try {
      const response = await api(token, `/api/sessions/${session}/turns/${turn}/speech`, "POST",
        { text, revision: view.revision }, controller.signal);
      const blob = await response.blob();
      if (!controller.signal.aborted) setUrl(URL.createObjectURL(blob));
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "음성을 생성하지 못했습니다.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <ChatDialog title="답변 읽어주기" close={close}>
    <p>OpenAI가 생성한 AI 음성입니다. 원문에서 구간을 선택하면 그 부분만 보냅니다.</p>
    <label>답변 원문<textarea aria-label="답변 원문" ref={source} readOnly value={reply} rows={6} disabled={!!url || busy} /></label>
    {text !== reply && <blockquote>{text}</blockquote>}
    <p>{text.length.toLocaleString()}자 선택 · 최대 {maxSpeechText.toLocaleString()}자</p>
    {view && <p>OpenAI · {view.model} · {view.voice}</p>}
    {view && !view.hasKey && <p>설정 → AI 제공자 → 음성 모델에서 OpenAI 키를 등록하세요.</p>}
    {(settingsError || error) && <p role="alert">{settingsError || error} <button type="button" onClick={() => { setError(""); reload(); }}>설정 다시 읽기</button></p>}
    {url ? <>
      {/* biome-ignore lint/a11y/useMediaCaption: The read-only transcript above contains the selected source passage. */}
      <audio ref={audio} src={url} onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)} onError={() => setError("생성된 음성을 재생하지 못했습니다.")} />
      <button type="button" onClick={() => {
        if (playing && audio.current) { audio.current.pause(); audio.current.currentTime = 0; }
        else void audio.current?.play().catch(() => setError("음성을 재생하지 못했습니다."));
      }}>{playing ? "재생 정지" : "다시 듣기"}</button>
      <button type="button" onClick={() => { source.current?.setSelectionRange(0, 0); setUrl(""); setPlaying(false); setError(""); setText(reply); }}>다른 구간 선택</button>
    </> : <button type="button" disabled={busy || !view?.hasKey || !text.trim() || text.length > maxSpeechText}
      onClick={() => void generate()}>{busy ? "음성 생성 중…" : "선택한 원문 보내고 재생"}</button>}
  </ChatDialog>;
}
