import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { inMediaScope, mediaInputLimit, mediaOutput, mediaOutputs, mediaTypes, mediaPrompt, maxMediaPrompt, supportsReferenceImage,
  type ReferenceImage, type MediaModel, type MediaJob, type MediaKind, type MediaRequest, type MediaMark } from "../../../packages/contracts/src/media.ts";
import { providerNames, type ConnectionView, type ProviderOption } from "../../../packages/contracts/src/providers.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { FileReference, WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { ProviderConnection } from "./ProviderConnection.tsx";
import { desktop } from "./desktop.ts";
import { emptyMediaDraft, readMediaDraft, type MediaDraft } from "./media-draft.ts";
import { MediaAsset, type AssetFingerprint } from "./MediaAsset.tsx";
import { MediaReviews } from "./MediaReviews.tsx";
import type { ReviewMedia } from "../../../packages/contracts/src/reviews.ts";
import { ReferenceImagePreview } from "./ReferenceImagePreview.tsx";
import { MediaActions } from "./MediaActions.tsx";
import { MediaRetry } from "./MediaRetry.tsx";
import { MediaHistory, createdAt, statusText, initialView, type StudioView } from "./MediaHistory.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

type StudioProps = {
  attachImage: (kind:MediaKind, image:ReferenceImage) => boolean;
  reviewMedia: (media:ReviewMedia) => void;
  kind: MediaKind;
  token: string;
  current?: Session;
  sessions: Session[];
  catalog?: WorkspaceCatalog;
  saved: string;
  unsaved: boolean;
  save: (value: string) => void;
  onOptions: (items: ProviderOption[]) => void;
};

export function MediaStudio({changeKind, close, initialResult, ...props}: StudioProps & {
  initialResult: string | undefined;
  changeKind: (kind: MediaKind) => void;
  close: () => void;
}) {
  const [pending, setPending] = useState(false);
  const {kind, current} = props;
  const [views,setViews] = useState(() => {
    const start = {image:initialView, video:initialView};
    if (initialResult) start[kind] = {...initialView,opened:initialResult,pane:"result"};
    return start;
  });
  const positions = useRef({image:0,video:0});
  function change(patch: Partial<StudioView>) {
    setViews(all => ({...all, [kind]:{...all[kind],...patch}}));
  }
  return <ChatDialog title="미디어 작업실"
    close={close} pending={pending} className="image-studio">
    <div className="studio-bar">
      <div role="tablist" aria-label="미디어 종류">
        {(["image","video"] as const).map(item =>
          <button type="button" role="tab" key={item} disabled={pending} id={`studio-${item}`}
            aria-controls="studio-panel" aria-selected={kind === item} tabIndex={kind === item ? 0 : -1}
            onClick={() => changeKind(item)} onKeyDown={event => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const next = item === "image" ? "video" : "image";
              changeKind(next);
              document.getElementById(`studio-${next}`)?.focus();
            }}>{mediaTypes[item].label}</button>)}
      </div>
      <span>{current ? [current.sectionLabel,current.title].filter(Boolean).join(" / ") : "대화 없이 작성"}</span>
    </div>
    <StudioPanel key={`${kind}:${current?.id ?? ""}`} {...props} pending={pending} setPending={setPending}
      attachImage={(target,source)=>{
        if (!props.attachImage(target,source)) return false;
        setViews(all=>({...all,[target]:{...all[target],pane:"draft",comparing:false}}));
        return true;
      }}
      view={views[kind]} change={change} positions={positions} />
  </ChatDialog>;
}

function StudioPanel({kind, token, current, sessions, catalog, saved, unsaved, save, onOptions, pending, setPending, view, change:updateView, positions, reviewMedia, attachImage}: StudioProps & {
  view: StudioView;
  change: (patch: Partial<StudioView>) => void;
  positions: {current: Record<MediaKind,number>};
  pending: boolean; setPending: (value: boolean) => void;
}) {
  const session = current?.id ?? "";
  const {pane,opened,picks,comparing} = view;
  const draftArea = useRef<HTMLElement>(null);
  const [clearing, setClearing] = useState(false);
  const restored = readMediaDraft(kind, saved);
  const draft = restored ?? emptyMediaDraft(kind);
  const output = mediaOutput(kind,draft.aspectRatio) ?? mediaOutputs[kind][0];
  const format = output.format;
  const {model, prompt, references:selected} = draft;
  const { provider, models, label, path } = mediaTypes[kind];
  const providerName = providerNames[provider];
  const connectionPath = `/api/settings/connections/${provider}`;
  const [connection, setConnection] = useState<ConnectionView>();
  const [setup, setSetup] = useState(false);
  const [refs, setRefs] = useState<FileReference[]>([]);
  const [preview, setPreview] = useState<MediaRequest>();
  const approval = preview && mediaOutput(kind,preview.aspectRatio);
  useLayoutEffect(()=>{
    const area = draftArea.current;
    if (!area || !preview) return;
    area.scrollTop = 0;
    area.querySelector("h3")?.focus({preventScroll:true});
  },[preview]);
  const [stopError, setStopError] = useState("");
  const lock = useRef(false);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [asset,setAsset] = useState<AssetFingerprint>();
  const [verifiedImage,setVerifiedImage] = useState("");
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState(false);
  const [generation, refresh] = useState(0);
  const result = jobs.find(job => job.id === opened);
  const source = draft.referenceImage;
  const retired = model === "gpt-image-1-mini";
  const retry = preview?.approvedRetryOf;
  function change(patch:Partial<StudioView>) {
    // A retry preview belongs to one result. Leaving it must not arm another job.
    if (retry && !lock.current && ((patch.pane && patch.pane !== "draft") || (patch.opened && patch.opened !== retry))) {
      setPreview(undefined); setError("");
    }
    updateView(patch);
  }
  const checking = preview ? preview.approvedImage : source;
  const blocked = (!preview && retired) || (!!checking &&
    (!supportsReferenceImage(kind,preview?.model ?? model) || verifiedImage !== checking.id+checking.sha256));
  const canAttach = !!asset?.sha256 && asset.id === opened && asset.size <= mediaInputLimit && !pending;
  const [attachError,setAttachError] = useState<{id:string;message:string}>();
  const pair = comparing ? picks.flatMap(id => jobs.filter(j => j.id === id)) : [];
  const comparingPair = pair.length === 2;
  const running = jobs.find(job => job.status === "running");
  const busy = !!running;
  useEffect(() => {
    const c = new AbortController();
    Promise.all([api(token, connectionPath, "GET", undefined, c.signal).then(r => r.json()),
      session ? api(token, `/api/sessions/${session}/references`, "GET", undefined, c.signal).then(r => r.json()) : []])
      .then(([view, items]) => { if (!c.signal.aborted) { setConnection(view); setRefs(items); } })
      .catch(() => { if (!c.signal.aborted) setError("연결 또는 참조 자료를 읽지 못했습니다. 작업실을 다시 여세요."); });
    return () => c.abort();
  }, [token, session, connectionPath]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new submission or manual refresh starts a fresh status read.
  useEffect(() => {
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const rows: MediaJob[] = await (await api(token, path, "GET", undefined, c.signal)).json();
        if (c.signal.aborted) return;
        setJobs(rows); setHistoryError(false);
        if (rows.some(job => job.status === "running")) timer = setTimeout(read, 1000);
      } catch { if (!c.signal.aborted) setHistoryError(true); }
    }
    void read();
    return () => { c.abort(); clearTimeout(timer); };
  }, [token, generation, path]);
  const chosen = refs.filter(ref => selected.includes(ref.id) && !ref.paused);
  const missing = connection ? selected.length - chosen.length : 0;
  const changed = !!connection && draft.revision !== null && draft.revision !== connection.revision;
  const review = changed || missing > 0 || draft.format !== format;
  const outgoing = mediaPrompt(prompt, chosen.map(ref => ref.text));
  function edit(patch: Partial<MediaDraft>) {
    const next = { ...draft, format, ...patch, revision:connection?.revision ?? null };
    setClearing(false);
    save(JSON.stringify(next));
  }
  function prepare() {
    if (!connection?.hasKey || retired || review || blocked || !prompt.trim() || outgoing.length > maxMediaPrompt) return;
    setError("");
    setVerifiedImage("");
    setPreview({ id: crypto.randomUUID(), model, prompt, aspectRatio:output.aspectRatio, preview: outgoing, revision: connection.revision,
      session, references: chosen.map(ref => ref.id), approvedImage:source });
  }
  function attach(target:MediaKind) {
    if (!asset || !canAttach) return;
    setAttachError(undefined);
    try {
      if (!attachImage(target,{id:asset.id,sha256:asset.sha256})) return;
      setPreview(undefined); setClearing(false); setSetup(false); setError("");
      requestAnimationFrame(()=>{
        const area = document.querySelector<HTMLElement>(".image-studio .studio-draft");
        if (!area) return;
        area.scrollTop = 0;
        area.querySelector<HTMLElement>("textarea:enabled,button:enabled")?.focus({preventScroll:true});
      });
    } catch (e) { setAttachError({id:asset.id,message:e instanceof Error ? e.message : "초안을 확인하세요."}); }
  }
  async function mark(field: MediaMark) {
    if (!result) return;
    const flags = await (await api(token,`${path}/${result.id}/selection`,"PATCH",{[field]:!result[field]})).json();
    setJobs(rows => rows.map(row=>row.id === result.id ? {...row,...flags} : row));
    refresh(n=>n+1);
  }
  async function submit(request: MediaRequest) {
    if (lock.current || blocked) return;
    lock.current = true; setPending(true); setError("");
    try {
      await api(token, path, "POST", request);
      if (!request.approvedRetryOf) save("");
      setPreview(undefined);
      change({opened:request.id, pane:"result", comparing:false});
      refresh(v => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "생성을 시작하지 못했습니다.");
      refresh(v => v + 1);
    } finally { setPending(false); lock.current = false; }
  }
  async function stop(id: string) {
    if (lock.current) return;
    lock.current = true; setPending(true); setStopError("");
    try { await api(token, `${path}/${id}/stop`, "POST"); }
    catch (err) { setStopError(err instanceof Error ? err.message : "수신을 중단하지 못했습니다."); }
    finally { lock.current = false; setPending(false); }
    refresh(n => n + 1);
  }
  return <div role="tabpanel" id="studio-panel" aria-labelledby={`studio-${kind}`}>
    <div className="studio-panes">
      {([["draft","초안"], ["result","결과"], ["history","기록"]] as const).map(([item,name]) =>
        <button type="button" key={item} aria-pressed={pane === item} onClick={() => change({pane:item,comparing:item !== "draft" && comparing})}>{name}</button>)}
    </div>
    {running && <div className="studio-progress">
      <strong title={running.title}>생성 중 · {running.title}</strong>
      <small>작업실을 닫아도 계속됩니다. 수신을 중단해도 공급자의 생성과 과금은 계속될 수 있습니다.</small>
      <button type="button" disabled={pending} aria-description={running.title} onClick={()=>void stop(running.id)}>수신 중단</button>
    </div>}
    {stopError && <p role="alert">{stopError}</p>}
    <div className="image-columns" data-pane={pane} data-compare={comparingPair || undefined}>
      <section ref={draftArea} className="studio-draft" aria-label={`${label} 초안`}>
        <h3 tabIndex={-1}>{preview ? providerName+(retry ? " 재실행 확인" : "로 보낼 내용") : "새 "+label+" 초안"}</h3>
        {preview ? <section className="image-preview">
          {approval && <strong>{approval.label}{kind === "image" && ` ${approval.aspectRatio}`} · {approval.format}</strong>}
          {kind === "video" && <small>영상 저장은 64 MiB까지, 원본 독립 검토는 12 MiB까지 가능합니다.</small>}
          <p>{preview.model} · 발췌 {preview.references.length}개 · {preview.preview.length.toLocaleString()}자</p>
          {preview.approvedImage && <ReferenceImagePreview key={preview.id} source={preview.approvedImage}
            current={current} token={token} verified={setVerifiedImage}/>}
          <pre>{preview.preview}</pre>
          <p>{retry ? "이전 요청과 별도로 한 번 더 결제될 수 있습니다. 작성 중인 초안은 유지됩니다." : "확인하면 유료로 한 번 생성합니다."}</p>
          <div className="media-row-actions">
            <button type="button" disabled={pending} onClick={() => {
              setPreview(undefined); setError("");
              if (retry) change({opened:retry,pane:"result",comparing:false});
            }}>{retry ? "재실행 취소" : "다시 편집"}</button>
            <button type="button" className="primary" disabled={pending || busy || blocked} onClick={() => void submit(preview)}>확인하고 {label} {retry ? "재실행" : "생성"}</button>
          </div>
          <small>접수 시 프롬프트와 설정을 저장합니다. 발췌와 참조 이미지는 식별 정보만 남깁니다.</small>
        </section> : <>
          <button type="button" className="studio-connect" disabled={pending || !connection} aria-expanded={setup}
            onClick={() => setSetup(!setup)}>{providerName} 연결 설정{connection && (connection.hasKey ? " · 키 등록됨" : connection.needsKey ? " · 키 재입력 필요" : " · 키 미등록")}</button>
          {setup && <ProviderConnection provider={provider} token={token} enabled={!!connection?.hasKey} locked={pending}
            onBusy={setPending} onSave={async items => {
              onOptions(items);
              try { setConnection(await (await api(token, connectionPath)).json()); setSetup(false); }
              catch { setConnection(undefined); setError("연결 상태를 다시 읽지 못했습니다."); }
            }} />}
          {!restored && <p role="alert">초안을 읽을 수 없습니다. 지운 뒤 다시 작성하세요.</p>}
          {review && <div className="studio-review">
            {changed && <p>{providerName} 연결이 바뀌었습니다. 사용할 연결을 확인하세요.</p>}
            {draft.format !== format && <p>생성 설정이 바뀌었습니다. {format} 형식을 확인하세요.</p>}
            {missing > 0 && <p>발췌 {missing}개를 사용할 수 없습니다. 확인하면 해당 항목을 선택에서 뺍니다.</p>}
            <button type="button" disabled={!connection || pending} onClick={() => edit({references:chosen.map(ref => ref.id)})}>변경 확인</button>
          </div>}
          <fieldset className="studio-fields" disabled={!connection || pending || !restored || review}>
            <label>{label} 모델<select aria-label={`${label} 모델`} value={model} onChange={e => edit({model:e.target.value as MediaModel})}>
              {retired && <option value={model} disabled>{model} · 지원 종료</option>}
              {models.map(m => <option key={m}>{m}</option>)}</select></label>
            {retired && <p role="alert">이 모델의 지원이 종료됐습니다. 문구를 유지한 채 새 모델을 선택하세요.</p>}
            <fieldset>
              <legend>{label} 비율</legend>
              <div className="studio-ratios">
                {mediaOutputs[kind].map(option=>
                  <label key={option.aspectRatio} data-ratio={option.aspectRatio}>
                    <input type="radio" name="media-ratio" value={option.aspectRatio}
                      aria-label={`${option.label} ${option.aspectRatio}`} checked={output.aspectRatio === option.aspectRatio}
                      onChange={()=>edit({aspectRatio:option.aspectRatio,format:option.format})} />
                    {option.label} <span>{option.aspectRatio}</span>
                  </label>)}
              </div>
              <small>{format}</small>
            </fieldset>
            {source && <ReferenceImagePreview key={source.id+source.sha256+(current?.sectionId ?? "")}
              token={token} current={current} source={source} verified={setVerifiedImage}
              remove={()=>edit({referenceImage:undefined})}/>}
            <label>프롬프트<textarea aria-label={`${label} 프롬프트`} rows={6} maxLength={maxMediaPrompt} value={prompt}
              placeholder={kind === "image" ? "그릴 장면과 구도를 설명하세요." : "장면과 움직임을 설명하세요."}
              onChange={e => edit({prompt:e.target.value})} /></label>
            {refs.length > 0 && <fieldset><legend>현재 대화에서 보낼 발췌</legend>{refs.map(ref =>
              <label key={ref.id}><input type="checkbox" disabled={ref.paused} checked={selected.includes(ref.id) && !ref.paused}
                onChange={e => edit({references:e.target.checked ? [...selected, ref.id] : selected.filter(id => id !== ref.id)})} />
                {ref.path} · {ref.start}–{ref.end}줄{ref.paused && " · 참조 중지"}</label>)}</fieldset>}
          </fieldset>
          <div className="studio-meter"><small>발췌 {chosen.length}개 포함 · {outgoing.length.toLocaleString()} / 8,000자</small>
            {saved && !clearing && <button type="button" disabled={pending} onClick={() => setClearing(true)}>초안 지우기</button>}
          </div>
          {clearing && <div className="studio-review">
            <p>이 {label} 초안만 지울까요? 생성 기록은 유지됩니다.</p>
            <button type="button" onClick={() => setClearing(false)}>취소</button>
            <button type="button" onClick={() => { save(""); setClearing(false); }}>지우기 확인</button>
          </div>}
          {outgoing.length > maxMediaPrompt && <p role="alert">프롬프트와 발췌를 합해 8,000자 이내로 줄이세요.</p>}
          <button type="button" className="primary" disabled={!connection?.hasKey || review || blocked || pending || busy || clearing || !prompt.trim() || outgoing.length > maxMediaPrompt}
            onClick={prepare}>보낼 내용 확인</button>
          <small>{desktop ? "앱을 정상 종료하면 이 PC에서 초안을 복원합니다." : "같은 탭에서 작업실을 다시 열거나 새로고침해도 초안이 남습니다."} 생성 요청이 접수되면 이 초안을 비웁니다.</small>
          {unsaved && <p role="alert">초안을 저장하지 못했습니다. 새로고침 전에 복사하세요.</p>}
        </>}
        {error && <p role="alert">{error}</p>}
      </section>
      <section className="studio-result" aria-label="결과 미리보기">
        {comparingPair ? <>
          <div className="studio-meter"><h3>두 결과 비교</h3>
            <button type="button" onClick={() => change({comparing:false})}>비교 닫기</button>
          </div>
          <div className="media-pair">{pair.map((job,i) =>
            <div key={job.id} data-selected={opened === job.id}>
              <div className="studio-canvas">
                <MediaAsset kind={kind} token={token} job={job} />
              </div>
              <button type="button" aria-pressed={opened === job.id} onClick={() => change({opened:job.id})}>
                {i === 0 ? "A 선택" : "B 선택"}
              </button>
              <strong title={job.title}>{job.title}</strong>
              <small>{job.aspectRatio ? mediaOutput(kind,job.aspectRatio)?.format : "규격 기록 없음"}</small>
              <small>{job.model}<span>{createdAt(job)}</span></small>
            </div>)}</div>
          <strong>선택한 {picks[0] === opened ? "A" : "B"}에 적용</strong>
        </> : <>
        <h3>결과 미리보기</h3>
        <div className="studio-canvas">
          {result?.status === "completed" ? <MediaAsset kind={kind} key={result.id} token={token} job={result} fingerprint={setAsset} />
            : result?.status === "failed" ? <p role="alert">{label}{kind === "image" ? "를" : "을"} 받지 못했습니다. 모델 접근 권한과 프롬프트를 확인하세요.</p>
            : result ? <output>{statusText[result.status]}</output>
            : <div><WorkspaceIcon name={kind} size={44} /><p>생성 기록에서 결과를 열면<br />여기에 표시됩니다.</p></div>}
        </div>
        {result && <div className="studio-caption"><strong>{result.title}</strong>
          {result.aspectRatio && <small>요청 규격 · {mediaOutput(kind,result.aspectRatio)?.format}</small>}
          <small>{result.model} · {createdAt(result)}</small></div>}
        </>}
        {result && (result.status === "failed" || result.status === "interrupted") && !comparingPair &&
          <MediaRetry key={result.id} kind={kind} token={token} job={result} current={current}
            connection={connection} refs={refs} disabled={pending || busy || !!retry}
            prepare={request=>{
              if (lock.current) return;
              setError(""); setVerifiedImage(""); setPreview(request);
              change({pane:"draft",comparing:false});
            }}/>}
        {result?.status === "completed" && <MediaActions key={result.id} kind={kind} token={token} job={result}
          session={session} saved={!!saved} pending={pending} canReuse={!!connection} mark={mark}
          reuse={settings=>{
            edit({...settings,aspectRatio:settings.aspectRatio,referenceImage:settings.referenceImage});
            setPreview(undefined); setError(""); setSetup(false);
            change({comparing:false,pane:"draft"});
            requestAnimationFrame(() => {
              const area = draftArea.current;
              if (!area) return;
              area.scrollTop = 0;
              area.querySelector<HTMLElement>(".studio-review button, textarea:enabled")?.focus({preventScroll:true});
            });
          }} />}
        {kind === "image" && result?.status === "completed" && !comparingPair && current && inMediaScope(result,current) &&
          <div className="media-row-actions">
            <button type="button" disabled={!canAttach || !supportsReferenceImage(kind,model)} onClick={()=>attach("image")}>참조 이미지로 사용</button>
            <button type="button" disabled={!canAttach} onClick={()=>attach("video")}>영상으로 만들기</button>
            {attachError?.id === opened && <p role="alert">{attachError.message}</p>}
            <small>{asset?.id === opened && asset.size > mediaInputLimit ? "12 MiB 이하의 PNG만 참조할 수 있습니다." :
              "이 PNG만 초안에 추가합니다. 생성 전에 대상과 내용을 확인하세요."}</small>
          </div>}
        {result?.status === "completed" && !comparingPair &&
          <MediaReviews key={`reviews-${result.id}`} kind={kind} job={result} current={current} token={token} pending={pending}
            asset={asset?.id === result.id ? asset : undefined} review={reviewMedia} />}
      </section>
      <section className="studio-history" aria-label="생성 기록">
        <MediaHistory jobs={jobs} sessions={sessions} catalog={catalog} token={token} kind={kind} section={current?.sectionId}
          view={view} change={change} positions={positions}
          retry={() => refresh(v => v + 1)} failed={historyError} />
      </section>
    </div>
  </div>;
}
