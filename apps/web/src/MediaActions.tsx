import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isRetiredMediaModel, mediaOutput, mediaTypes, type MediaJob, type MediaKind, type MediaMark, type MediaSettings } from "../../../packages/contracts/src/media.ts";
import { api } from "./api.ts";
import { downloadBlob } from "./download.ts";
import { readMediaDraft } from "./media-draft.ts";

function validName(name: string) {
  return !!name && !/[<>:"/\\|?*\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[.]$/u.test(name) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) && new TextEncoder().encode(name).length <= 240;
}

export function MediaActions({kind,token,job,session,saved,canReuse,pending,mark,reuse}: {
  kind: MediaKind;
  token: string;
  job: MediaJob;
  session: string;
  saved: boolean;
  canReuse: boolean;
  pending: boolean;
  mark: (field: MediaMark) => Promise<void>;
  reuse: (settings: MediaSettings) => void;
}) {
  const url = mediaTypes[kind].path + "/" + job.id;
  const ext = kind === "image" ? ".png" : ".mp4";
  const original = "AGS-" + kind + "-" + job.id;
  const [name,setName] = useState(original);
  const [rename,setRename] = useState(false);
  const [settings,setSettings] = useState<MediaSettings>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [requested,setRequested] = useState(false);
  const active = useRef<AbortController | null>(null);
  const filename = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (rename) {
      filename.current?.focus();
      filename.current?.select();
    }
    if (settings) {
      confirmation.current?.focus({preventScroll:true});
      confirmation.current?.scrollIntoView({block:"nearest"});
    }
  }, [rename,settings]);
  useEffect(() => () => active.current?.abort(), []);
  const locked = pending || busy;
  const same = !!session && session === job.sessionId;
  const base = name.trim().replace(kind === "image" ? /\.png$/i : /\.mp4$/i,"").trim();
  async function run(action: (signal: AbortSignal) => Promise<void>, failure: string) {
    if (locked || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setError(""); setRequested(false);
    try { await action(controller.signal); }
    catch { if (!controller.signal.aborted) setError(failure); }
    finally { setBusy(false); active.current = null; }
  }
  function save(filename: string) {
    // Read the original again, not a resized thumbnail or an earlier preview of a missing file.
    void run(async signal => {
      const blob = await (await api(token,url+"/result","GET",undefined,signal)).blob();
      if (signal.aborted) return;
      if (blob.type !== (kind === "image" ? "image/png" : "video/mp4") || !blob.size) throw new Error();
      downloadBlob(blob,filename+ext);
      setRequested(true); setRename(false);
    },"저장할 원본을 읽지 못했습니다. 파일과 연결 상태를 확인하세요.");
  }
  function prepare() {
    void run(async signal => {
      const raw = await (await api(token,url+"/settings","GET",undefined,signal)).json();
      const parsed = readMediaDraft(kind, JSON.stringify({...raw,revision:null}));
      if (!parsed || !parsed.prompt.trim()) throw new Error();
      setSettings(parsed);
    },"생성 설정을 읽지 못했습니다. 현재 초안은 유지됩니다.");
  }
  return <div className="media-actions">
    <div className="media-row-actions">
      {(["favorite","adopted"] as const).map(field => <button key={field} type="button" disabled={locked}
        aria-pressed={job[field]} onClick={() => void run(() => mark(field),"표시를 저장하지 못했습니다. 다시 시도하세요.")}>
        <span aria-hidden="true">{field === "favorite" ? (job.favorite ? "★ " : "☆ ") : (job.adopted ? "✓ " : "○ ")}</span>{field === "favorite" ? "즐겨찾기" : "최종 채택"}
      </button>)}
    </div>
    {rename ? <form className="studio-review" onSubmit={event => {
      event.preventDefault();
      if (validName(base)) save(base);
    }}>
      <label>파일 이름<input ref={filename} aria-label="파일 이름" maxLength={200} value={name} onChange={e => setName(e.target.value)} /></label>
      <small>{validName(base) ? base + ext : "경로와 특수 문자를 빼고 짧은 이름을 입력하세요."}</small>
      <button type="button" disabled={locked} onClick={() => {setRename(false); setError("");}}>취소</button>
      <button type="submit" className="primary" disabled={locked || !validName(base)}>파일 저장</button>
    </form> : settings ? <div ref={confirmation} tabIndex={-1} className="image-preview studio-review">
      <strong>{saved ? "작성 중인 초안을 바꿀까요?" : "이 설정을 새 초안에 넣을까요?"}</strong>
      <small>{settings.model} · {mediaOutput(kind,settings)?.summary ?? settings.format}</small>
      {isRetiredMediaModel(kind,settings.model) && <p>지원이 종료된 모델입니다. 적용 후 초안에서 새 이미지 모델을 선택하세요.</p>}
      <pre>{settings.prompt}</pre>
      {settings.referenceImage && <p>참조 이미지 1장 · 적용 후 원본과 현재 섹션을 다시 확인합니다.</p>}
      {settings.references.length > 0 && <p>{same ? "발췌 "+settings.references.length+"개를 현재 대화에서 다시 확인합니다." : "다른 대화의 발췌는 가져오지 않습니다."}</p>}
      <small>적용해도 생성 요청을 보내지 않습니다.</small>
      <div><button type="button" onClick={() => setSettings(undefined)}>취소</button>
        <button type="button" className="primary" disabled={locked || !canReuse}
          onClick={() => {
            reuse({...settings,references:same ? settings.references : []});
            setSettings(undefined);
          }}>{saved ? "초안 교체" : "초안에 적용"}</button>
      </div>
    </div> : <>
      <div className="media-row-actions">
        <button type="button" disabled={locked} onClick={() => save(original)}>원본 저장</button>
        <button type="button" disabled={locked} onClick={() => {
          setRename(true); setName(original); setRequested(false); setError("");
        }}>다른 이름으로 저장</button>
        {job.hasSettings && <button type="button" disabled={locked || !canReuse} onClick={prepare}>설정 불러오기</button>}
      </div>
      {!job.hasSettings && <small>저장된 설정이 없습니다. 이전 기록의 제목은 그대로 유지합니다.</small>}
    </>}
    {requested && <output><small>다운로드를 요청했습니다. 저장 위치에서 확인하세요.</small></output>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
