import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isRetiredMediaModel, mediaOutput, mediaTypes, mediaPrompt, maxMediaPrompt, supportsReferenceImage,
  type ReferenceImage, type MediaJob, type MediaKind, type MediaRequest, type MediaMark } from "../../../packages/contracts/src/media.ts";
import { providerNames, type ConnectionView, type ProviderOption } from "../../../packages/contracts/src/providers.ts";
import { defaultSessionTitle, type Session } from "../../../packages/contracts/src/sessions.ts";
import type { FileReference, WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { ProviderConnection } from "./ProviderConnection.tsx";
import { desktop } from "./desktop.ts";
import { emptyMediaDraft, readMediaDraft, recoverImageSize, type MediaDraft } from "./media-draft.ts";
import { ImageSizeButton } from "./ImageSizeDialog.tsx";
import { MediaAsset } from "./MediaAsset.tsx";
import type { ReviewMedia } from "../../../packages/contracts/src/reviews.ts";
import { ReferenceImagePreview } from "./ReferenceImagePreview.tsx";
import { MediaActions } from "./MediaActions.tsx";
import { MediaViewer } from "./MediaViewer.tsx";
import { MediaControls } from "./MediaControls.tsx";
import { MediaAttempts, MediaRetry } from "./MediaRetry.tsx";
import { MediaHistory, createdAt, statusText, initialView, galleryRows, type StudioView } from "./MediaHistory.tsx";
import { useGalleryNavigation, type GalleryPositions } from "./MediaNavigation.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

type StudioProps = {
  attachImage: (kind:MediaKind, image:ReferenceImage, sourceRatio?:MediaJob["aspectRatio"]) => boolean;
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

export function MediaStudio({changeKind, close, initialResult, fromSkill, ...props}: StudioProps & {
  fromSkill:boolean;
  initialResult: string | undefined;
  changeKind: (kind: MediaKind) => void;
  close: () => void;
}) {
  const [pending, setPending] = useState(false);
  const {kind, current} = props;
  const context = !current ? "대화 없이 작성"
    : current.title !== defaultSessionTitle ? "연결된 대화 · " + [current.sectionLabel,current.title].filter(Boolean).join(" / ")
    : current.sectionLabel ? "연결된 섹션 · " + current.sectionLabel : "";
  const [views,setViews] = useState(() => {
    const start = {image:initialView, video:initialView};
    if (initialResult) start[kind] = {...initialView,opened:initialResult,pane:"result"};
    return start;
  });
  const positions = useRef<GalleryPositions>({});
  const showHistory = views[kind].besideDraft !== "history" && !views[kind].comparing;
  function change(patch: Partial<StudioView>) {
    // A single column follows focus. Editing the draft must not replace its neighbour in two columns.
    setViews(all => {
      const besideDraft = patch.pane && patch.pane !== "draft" ? patch.pane : all[kind].besideDraft;
      return {...all, [kind]:{...all[kind],...patch,besideDraft}};
    });
  }
  return <ChatDialog title="미디어 작업실" closeLabel={fromSkill ? "작업 절차로 돌아가기" : undefined}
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
      {context && <span title={context}>{context}</span>}
      <button type="button" className="studio-swap" aria-controls="studio-panel" disabled={pending}
        onClick={() => change({pane:showHistory ? "history" : "result", comparing:false})}>
        {showHistory ? "생성 기록 보기" : views[kind].comparing ? "초안 보기" : "결과 보기"}
      </button>
    </div>
    <StudioPanel key={`${kind}:${current?.id ?? ""}`} {...props} pending={pending} setPending={setPending}
      attachImage={(target,source,sourceRatio)=>{
        if (!props.attachImage(target,source,sourceRatio)) return false;
        setViews(all=>({...all,[target]:{...all[target],pane:"draft",comparing:false}}));
        return true;
      }}
      view={views[kind]} change={change} positions={positions} />
  </ChatDialog>;
}

function StudioPanel({kind, token, current, sessions, catalog, saved, unsaved, save, onOptions, pending, setPending, view, change:updateView, positions, reviewMedia, attachImage}: StudioProps & {
  view: StudioView;
  change: (patch: Partial<StudioView>) => void;
  positions: {current: GalleryPositions};
  pending: boolean; setPending: (value: boolean) => void;
}) {
  const session = current?.id ?? "";
  const {pane,opened,picks,comparing} = view;
  const draftArea = useRef<HTMLDivElement>(null);
  const [clearing, setClearing] = useState(false);
  const restored = readMediaDraft(kind, saved);
  const repair = !restored && kind==="image" ? recoverImageSize(saved) : undefined;
  const draft = restored ?? repair?.draft ?? emptyMediaDraft(kind);
  const output = mediaOutput(kind,draft);
  const format = output?.format;
  const {model, prompt, references:selected} = draft;
  const { provider, label, path } = mediaTypes[kind];
  const providerName = providerNames[provider];
  const connectionPath = `/api/settings/connections/${provider}`;
  const [connection, setConnection] = useState<ConnectionView>();
  const [setup, setSetup] = useState(false);
  const [refs, setRefs] = useState<FileReference[]>([]);
  const [preview, setPreview] = useState<MediaRequest>();
  const approval = preview && mediaOutput(kind,preview);
  useLayoutEffect(()=>{
    const area = draftArea.current;
    if (!area || !preview) return;
    area.scrollTop = 0;
    area.querySelector("h3")?.focus({preventScroll:true});
  },[preview]);
  const [stopError, setStopError] = useState("");
  const lock = useRef(false);
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [viewer,setViewer] = useState(false);
  const [verifiedImage,setVerifiedImage] = useState("");
  const [error, setError] = useState("");
  const errorMessage = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (error) errorMessage.current?.scrollIntoView({block:"nearest"});
  }, [error]);
  const [historyError, setHistoryError] = useState(false);
  const [generation, refresh] = useState(0);
  const result = jobs.find(job => job.id === opened);
  const retryable = result?.status === "failed" || result?.status === "interrupted";
  const retiredResult = retryable && isRetiredMediaModel(kind,result.model);
  const source = draft.referenceImage;
  const retired = isRetiredMediaModel(kind,model);
  const retry = preview?.approvedRetryOf;
  function change(patch:Partial<StudioView>) {
    // A retry preview belongs to one result. Leaving it must not arm another job.
    if (retry && !lock.current && ((patch.pane && patch.pane !== "draft") || (patch.opened && patch.opened !== retry))) {
      setPreview(undefined); setError("");
    }
    updateView(patch);
  }
  const rows = useMemo(()=>galleryRows(jobs,sessions,catalog,view.filter,view.mark),
    [jobs,sessions,catalog,view.filter,view.mark]);
  const nav = useGalleryNavigation(kind,rows.visible,view,change,positions);
  const checking = preview ? preview.approvedImage : source;
  const blocked = (!preview && (retired || !restored)) || (!!checking &&
    (!supportsReferenceImage(kind,preview?.model ?? model) || verifiedImage !== checking.id+checking.sha256));
  const pair = comparing ? picks.flatMap(id => jobs.filter(j => j.id === id)) : [];
  const comparingPair = pair.length === 2;
  function rememberPane(active: StudioView["pane"]) {
    if (pane !== active) updateView({pane:active});
  }
  const attempts = !comparingPair && result?.attempt && <MediaAttempts key={result.id} jobs={jobs} job={result}
    disabled={pending} open={id=>nav.open(id,false,"result")}/>;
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
  const review = !!restored && (changed || missing > 0 || draft.format !== format);
  const outgoing = mediaPrompt(prompt, chosen.map(ref => ref.text));
  function edit(patch: Partial<MediaDraft>) {
    const next = { ...draft, ...patch, revision:connection?.revision ?? null };
    const updated = mediaOutput(kind,next);
    if (!updated) return;
    next.format = patch.format ?? updated.format;
    setClearing(false);
    save(JSON.stringify(next));
  }
  function prepare() {
    if (!output || !connection?.hasKey || retired || review || blocked || !prompt.trim() || outgoing.length > maxMediaPrompt) return;
    setError("");
    setVerifiedImage("");
    setPreview({ id: crypto.randomUUID(), model, prompt, aspectRatio:output.aspectRatio, preview: outgoing, revision: connection.revision,
      session, options:output.options, references: chosen.map(ref => ref.id), approvedImage:source });
  }
  function attach(target:MediaKind,source:ReferenceImage) {
    if (!attachImage(target,source,result?.aspectRatio)) return;
    setPreview(undefined); setClearing(false); setSetup(false); setError("");
    requestAnimationFrame(()=>{
      const area = document.querySelector<HTMLElement>(".image-studio .studio-draft");
      if (!area) return;
      area.scrollTop = 0;
      area.querySelector<HTMLElement>("textarea:enabled,button:enabled")?.focus({preventScroll:true});
    });
  }
  async function mark(job:MediaJob,field:MediaMark) {
    const flags = await (await api(token,`${path}/${job.id}/selection`,"PATCH",{[field]:!job[field]})).json();
    setJobs(rows => rows.map(row=>row.id === job.id ? {...row,...flags} : row));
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
  const expand = <button type="button" className="media-expand" aria-label="전체화면 열기" title="전체화면 열기"
    aria-haspopup="dialog" disabled={pending} onClick={()=>{
      nav.setClip("");
      for (const player of nav.result.current?.querySelectorAll("video") ?? []) player.pause();
      setViewer(true);
    }}><WorkspaceIcon name="expand" size={20}/></button>;
  return <div role="tabpanel" id="studio-panel" aria-labelledby={`studio-${kind}`} onKeyDown={nav.keyDown}>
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
    <div className="image-columns" data-pane={pane} data-beside={view.besideDraft} data-compare={comparingPair || undefined}>
      <section className="studio-editor" aria-label={`${label} 초안`} onFocusCapture={() => rememberPane("draft")}>
        <div className="studio-draft" ref={draftArea}>
          <h3 tabIndex={-1}>{preview ? providerName+(retry ? " 재실행 확인" : "로 보낼 내용") : "새 "+label+" 초안"}</h3>
          {preview ? <section className="image-preview">
            {approval && <strong>{approval.label}{kind === "image" ? " " : " · "}{approval.summary}</strong>}
            {approval && "size" in approval && approval.options.size &&
              <small>{approval.custom ? "직접 입력한 크기에 따라" : "기본보다 가로·세로가 각각 2배로,"} 생성 비용이 늘 수 있습니다. 12 MiB를 넘는 원본은 참조나 독립 검토에 쓸 수 없습니다.</small>}
            {approval && "size" in approval && approval.experimental &&
              <small>GPT Image 2에서 이 해상도는 실험적으로 지원됩니다.</small>}
            {kind === "video" && <small>영상 저장은 64 MiB까지, 원본 독립 검토는 12 MiB까지 가능합니다.</small>}
            {preview.replacesModel && <div className="studio-review studio-model-change">
              <small>지원 종료 모델 교체</small>
              <p>{preview.replacesModel} <strong>→ {preview.model}</strong></p>
            </div>}
            <p>{!preview.replacesModel && `${preview.model} · `}발췌 {preview.references.length}개 · {preview.preview.length.toLocaleString()}자</p>
            {preview.approvedImage && <ReferenceImagePreview key={preview.id} source={preview.approvedImage}
              current={current} token={token} verified={setVerifiedImage}/>}
            <pre>{preview.preview}</pre>
            {retry && <small>작성 중인 초안은 유지됩니다.</small>}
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
            {repair ? <div className="studio-review">
              <p role="alert">이전 이미지 크기({repair.size.replace("x"," × ")})와 비율을 확인할 수 없습니다. 문구를 유지하고 크기를 다시 선택하세요.</p>
              <ImageSizeButton repair model={model} initial={repair.size} apply={(size,aspectRatio)=>{
                const options = {quality:repair.quality,size};
                const fixed = mediaOutput("image",{model,aspectRatio,options});
                if (fixed) save(JSON.stringify({...draft,aspectRatio,options:fixed.options,format:fixed.format}));
              }}/>
            </div> : !restored && <p role="alert">초안을 읽을 수 없습니다. 지운 뒤 다시 작성하세요.</p>}
            {review && <div className="studio-review">
              {changed && <p>{providerName} 연결이 바뀌었습니다. 사용할 연결을 확인하세요.</p>}
              {draft.format !== format && <p>생성 설정이 바뀌었습니다. {format} 형식을 확인하세요.</p>}
              {missing > 0 && <p>발췌 {missing}개를 사용할 수 없습니다. 확인하면 해당 항목을 선택에서 뺍니다.</p>}
              <button type="button" disabled={!connection || pending} onClick={() => edit({references:chosen.map(ref => ref.id)})}>변경 확인</button>
            </div>}
            <fieldset className="studio-fields" disabled={!connection || pending || !restored || review}>
              {output && !repair && <MediaControls kind={kind} draft={draft} options={output.options} edit={edit} />}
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
            <div className="studio-meter">
              <small>{desktop ? "앱을 정상 종료하면 이 PC에서 초안을 복원합니다." : "같은 탭에서 작업실을 다시 열거나 새로고침해도 초안이 남습니다."} 생성 요청이 접수되면 이 초안을 비웁니다.</small>
              {saved && !clearing && <button type="button" disabled={pending} onClick={() => setClearing(true)}>초안 지우기</button>}
            </div>
            {clearing && <div className="studio-review">
              <p>이 {label} 초안만 지울까요? 생성 기록은 유지됩니다.</p>
              <button type="button" onClick={() => setClearing(false)}>취소</button>
              <button type="button" onClick={() => { save(""); setClearing(false); }}>지우기 확인</button>
            </div>}
            {outgoing.length > maxMediaPrompt && <p role="alert">프롬프트와 발췌를 합해 8,000자 이내로 줄이세요.</p>}
            {unsaved && <p role="alert">초안을 저장하지 못했습니다. 새로고침 전에 복사하세요.</p>}
          </>}
          {error && <p role="alert" ref={errorMessage}>{error}</p>}
        </div>
        <div className="studio-confirm">
          {preview ? <>
            <p>{retry ? "이전 요청과 별도로 한 번 더 결제될 수 있습니다." : "확인하면 유료로 한 번 생성합니다."}</p>
            <button type="button" disabled={pending} onClick={() => {
              setPreview(undefined); setError("");
              if (retry) change({opened:retry,pane:"result",comparing:false});
              else requestAnimationFrame(() => draftArea.current?.querySelector("textarea")?.focus());
            }}>{retry ? "재실행 취소" : "다시 편집"}</button>
            <button type="button" className="primary" disabled={pending || busy || blocked} onClick={() => void submit(preview)}>확인하고 {label} {retry ? "재실행" : "생성"}</button>
          </> : <>
            <button type="button" className="primary" disabled={!connection?.hasKey || review || blocked || pending || busy || clearing || !prompt.trim() || outgoing.length > maxMediaPrompt}
              onClick={prepare}>보낼 내용 확인</button>
            <small>발췌 {chosen.length}개 포함 · {outgoing.length.toLocaleString()} / 8,000자</small>
          </>}
        </div>
      </section>
      <section className="studio-result" aria-label="결과 미리보기" tabIndex={-1} ref={nav.result} onFocusCapture={() => rememberPane("result")}>
        {comparingPair ? <>
          <div className="studio-meter"><h3>두 결과 비교</h3>
            {expand}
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
              <small>{job.aspectRatio ? mediaOutput(kind,job)?.summary : "규격 기록 없음"}</small>
              <small>{job.model}<span>{createdAt(job)}</span></small>
            </div>)}</div>
        </> : result?.status === "completed" ? null : <>
        <div className="media-result-heading">{result && nav.pager}
          <h3>{retiredResult ? statusText[result.status]+" · 모델 지원 종료" : "결과 미리보기"}</h3>
        </div>
        {!retiredResult && <div className="studio-canvas">
          {result?.status === "failed" ? <p role="alert">{label}{kind === "image" ? "를" : "을"} 받지 못했습니다. 모델 접근 권한과 프롬프트를 확인하세요.</p>
            : result ? <output>{statusText[result.status]}</output>
            : <div><WorkspaceIcon name={kind} size={44} /><p>생성 기록에서 결과를 열면<br />여기에 표시됩니다.</p></div>}
        </div>}
        {result && <div className="studio-caption"><strong>{result.title}</strong>
          {result.aspectRatio && <small>요청 규격 · {mediaOutput(kind,result)?.summary}</small>}
          <small>{result.model} · {createdAt(result)}</small></div>}
        {attempts}
        </>}
        {retryable && !comparingPair &&
          <MediaRetry key={result.id} kind={kind} token={token} job={result} current={current}
            connection={connection} refs={refs} disabled={pending || busy || !!retry}
            prepare={request=>{
              if (lock.current) return;
              setError(""); setVerifiedImage(""); setPreview(request);
              change({pane:"draft",comparing:false});
            }}/>}
        {result?.status === "completed" && <MediaActions key={result.id+":"+comparingPair} kind={kind} token={token} job={result}
          pager={nav.pager} expand={expand} attempts={attempts}
          comparison={comparingPair ? (picks[0] === opened ? "A" : "B") : undefined}
          current={current} saved={!!saved} pending={pending} canReuse={!!connection} mark={field=>mark(result,field)}
          attach={attach} canReference={supportsReferenceImage(kind,model)} review={reviewMedia}
          reuse={settings=>{
            edit({...settings,aspectRatio:settings.aspectRatio,options:settings.options,referenceImage:settings.referenceImage});
            setPreview(undefined); setError(""); setSetup(false);
            change({comparing:false,pane:"draft"});
            requestAnimationFrame(() => {
              const area = draftArea.current;
              if (!area) return;
              area.scrollTop = 0;
              area.querySelector<HTMLElement>(".studio-review button, textarea:enabled")?.focus({preventScroll:true});
            });
          }} />}
      </section>
      <section className="studio-history" aria-label="생성 기록" onFocusCapture={() => rememberPane("history")}>
        <MediaHistory jobs={jobs} rows={rows} token={token} kind={kind} section={current?.sectionId}
          view={view} change={change} nav={nav}
          retry={() => refresh(v => v + 1)} failed={historyError} />
      </section>
    </div>
    {viewer && result && <MediaViewer token={token} kind={kind} jobs={jobs} initial={result}
      visible={rows.visible} pair={pair} mark={mark} close={()=>setViewer(false)}/>}
  </div>;
}
