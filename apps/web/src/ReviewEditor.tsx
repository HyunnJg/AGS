import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { referenceVersionLabel } from "./reference-location.ts";
import { confirmReferenceChange } from "./FileReferences.tsx";
import { isModelSelection, providerNames, type ModelSelection } from "../../../packages/contracts/src/providers.ts";
import {
  isReviewMedia,
  reviewInputLimit,
  reviewMessage,
  type ReviewMedia,
  supportsReviewMedia,
  type ReviewHistoryItem,
  reviewOutputTokens,
  type Review,
} from "../../../packages/contracts/src/reviews.ts";
import { turnStatusLabel, type Session, type Turn } from "../../../packages/contracts/src/sessions.ts";
import type { FileReference, Project, WorkspaceCatalog } from "../../../packages/contracts/src/workspace.ts";
import { api } from "./api.ts";
import { useRetryableRead } from "./useRetryableRead.ts";
import { PartialReplyStatus } from "./PartialReplyStatus.tsx";
import { FileWrite } from "./FileWrite.tsx";
import { GroundingSources } from "./GroundingSources.tsx";
import { MediaAsset, type AssetFingerprint } from "./MediaAsset.tsx";

export interface ReviewDraftHandle {
  prepare: (text: string, turnId?: string, media?:ReviewMedia) => boolean;
  selectReferences: (ids:string[]) => boolean;
}
type ShowMedia = (media:ReviewMedia, opener:HTMLButtonElement) => void;

const states = {
  streaming: "검토 중",
  completed: "검토 완료",
  cancelled: "중단됨",
  interrupted: "서버 종료로 중단됨",
  failed: "검토 실패",
};

// A focus refresh must not reload the review or discard edits to a pending file.
function useReviewFolder(token: string, open: boolean, {sectionId, projectId, sectionRevision}: Session, reviewId?: string) {
  const [project, setProject] = useState<Project>();
  const path = open && sectionId ? "/api/projects" : null;
  const scope = JSON.stringify([projectId, sectionId, sectionRevision, reviewId]);
  const {state, retry, refresh} = useRetryableRead<WorkspaceCatalog>(token, path, catalog => {
    const parent = catalog.sections.find(s => s.id === sectionId)?.projectId;
    const next = catalog.projects.find(p => p.id === parent);
    if (!parent || parent !== projectId || !next || typeof next.writable !== "boolean" ||
      (next.root === null ? next.writable : typeof next.root !== "string" || !next.root) ||
      (next.rootKey !== undefined && typeof next.rootKey !== "string")) throw new Error();
    setProject(next);
  }, scope);
  useEffect(() => {
    if (!path) return;
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [path, refresh]);
  return {
    project: sectionId && project?.id === projectId ? project : undefined,
    state: sectionId ? state : "ready" as const,
    retry,
  };
}

type ReviewFolder = ReturnType<typeof useReviewFolder>;

function FolderStatus({project, state, retry}: ReviewFolder) {
  if (state === "loading") return <output>저장 권한을 확인하고 있습니다.</output>;
  if (state === "failed" || state === "slow") return <div className="review-read-status">
    {state === "failed" ? <span role="alert">작업 폴더의 저장 권한을 확인하지 못했습니다.</span>
      : <output>저장 권한 확인이 늦어지고 있습니다.</output>}
    <button type="button" onClick={retry}>저장 권한 다시 확인</button>
  </div>;
  if (!project?.root) return <small>프로젝트 섹션에서 작업 폴더를 승인형 저장으로 연결하면 검토 결과를 파일로 저장할 수 있습니다.</small>;
  if (!project.writable) return <small>작업 폴더가 읽기 전용입니다. 파일을 저장하려면 승인형 저장을 허용하세요.</small>;
  return null;
}

function ReviewResult({
  excerptRef,
  showMedia,
  token,
  review,
  requester,
  folder,
  insert,
}: {
  excerptRef?: Ref<HTMLTextAreaElement>;
  token: string;
  review: Review;
  showMedia: ShowMedia;
  requester: string;
  folder: ReviewFolder;
  insert: (value: string) => void;
}) {
  const {project} = folder;
  const [excerpt, setExcerpt] = useState(review.reply);
  const [notice, setNotice] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [ackError, setAckError] = useState("");
  async function acknowledge() {
    setSaving(true);
    setAckError("");
    try {
      await api(token, `/api/sessions/${requester}/review/${review.id}/acknowledge`, "PUT");
      setAcknowledged(true);
    } catch (e) { setAckError(e instanceof Error ? e.message : "확인 상태를 저장하지 못했습니다."); }
    finally { setSaving(false); }
  }
  return (
    <section>
      <small>
        {providerNames[review.provider]} {review.model}{review.finishReason !== "output_limit" && ` · ${turnStatusLabel(review, states)}`}
      </small>
      {review.finishReason === "output_limit" && <PartialReplyStatus />}
      {review.media && <button type="button" onClick={event => {if (review.media) showMedia(review.media,event.currentTarget);}}>검토한 결과 열기</button>}
      <details>
        <summary>보낸 요청</summary>
        <pre>{review.message}</pre>
      </details>
      {review.status === "completed" && (
        <>
          <label>
            반영할 검토 내용
            <textarea ref={excerptRef} rows={4} value={excerpt} onChange={(e) => setExcerpt(e.target.value)} />
          </label>
          <div className="review-result-actions">
            <button
              type="button"
              disabled={!excerpt.trim()}
              onClick={() => {
                insert(excerpt.trim());
                setNotice("현재 대화 입력창에 추가했습니다.");
              }}
            >
              입력창에 추가
            </button>
            {review.acknowledged || acknowledged ? <small>확인 완료</small> :
              <button type="button" disabled={saving} onClick={() => void acknowledge()}>확인 완료</button>}
          </div>
          {ackError && <p role="alert">{ackError}</p>}
          <FolderStatus {...folder} />
          {project?.root && project.writable && (
            <div hidden={folder.state !== "ready"}>
              <FileWrite
                key={project.rootKey ?? project.root}
                token={token}
                project={project}
                path=""
                version={null}
                session={undefined}
                initialFile={{
                  name: `AGS-검토-${review.id}.md`,
                  text: `# 검토 결과\n\n요청 ID: ${review.id}\n검토 대화: ${review.reviewer}\n모델: ${providerNames[review.provider]} ${review.model}${review.finishReason ? `\n${turnStatusLabel(review, states)}` : ""}\n\n## 요청\n\n${review.message}\n\n## 결과\n\n${review.reply}\n`,
                }}
                saved={(path) => setNotice(`작업 폴더에 저장했습니다 · ${path}`)}
              />
            </div>
          )}
        </>
      )}
      {notice && <output>{notice}</output>}
    </section>
  );
}

type SavedReviewProps = {
  showMedia: ShowMedia;
  token: string; requester: string; id: string;
  active: boolean;
  reviewer?: string;
  folder: ReviewFolder;
  insert: (value: string) => void;
};

function SavedReview({token, requester, id, reviewer, active, folder, insert, showMedia}: SavedReviewProps) {
  const [result, setResult] = useState<Review>();
  const button = useRef<HTMLButtonElement>(null);
  const excerpt = useRef<HTMLTextAreaElement>(null);
  const resume = useRef(false);
  // Only completed reviews appear in the inbox and the history's reuse action.
  const {state, retry, attempt} = useRetryableRead<Review>(
    token, active && !result ? `/api/sessions/${requester}/review/${id}` : null, data => {
      if (data?.id !== id || data.status !== "completed" || !isModelSelection(data) ||
        typeof data.reviewer !== "string" || !data.reviewer || data.reviewer === requester ||
        (reviewer !== undefined && data.reviewer !== reviewer) ||
        typeof data.message !== "string" || typeof data.reply !== "string" || !data.reply.trim() ||
        typeof data.acknowledged !== "boolean" || (data.media !== undefined && !isReviewMedia(data.media)) ||
        (data.finishReason != null && data.finishReason !== "output_limit")) throw new Error();
      resume.current = button.current?.matches(":focus") ?? false;
      setResult(data);
    });
  useLayoutEffect(() => {
    if (result && resume.current && excerpt.current) {
      excerpt.current.focus({preventScroll:true});
      excerpt.current.scrollIntoView({block:"nearest"});
    }
  }, [result]);
  if (result) return <ReviewResult token={token} requester={requester} review={result} folder={folder}
    insert={insert} showMedia={showMedia} excerptRef={excerpt} />;
  if (!active) return null;
  return <div className="review-read-status">
    {state === "failed" ? <span role="alert">검토 결과를 읽지 못했습니다.</span>
      : <output>{state === "slow" ? "검토 결과가 늦어집니다." : "검토 결과를 읽는 중…"}</output>}
    {(state !== "loading" || attempt > 0) && <button ref={button} type="button" aria-disabled={state === "loading"}
      aria-description="검토를 새로 요청하지 않고 선택한 결과만 다시 읽습니다." onClick={retry}>다시 읽기</button>}
  </div>;
}

function PastReview(props: SavedReviewProps) {
  // Mount on first use. Later collapses cancel a read but keep the edited excerpt.
  const [expanded, setExpanded] = useState<boolean>();
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>이전 검토 결과 사용</summary>
    {expanded !== undefined && <SavedReview {...props} active={expanded && props.active}/>}
  </details>;
}

function ReplyExcerpt({ turns, draft, references, insert }: {
  turns: Turn[];
  draft: string;
  references: FileReference[];
  insert: (value: string) => void;
}) {
  const replies = turns.filter(turn => turn.status === "completed" && turn.reply).reverse();
  const [sourceId, setSourceId] = useState(replies[0]?.id ?? "");
  const field = useRef<HTMLTextAreaElement>(null);
  const [notice, setNotice] = useState("");
  const source = replies.find(turn => turn.id === sourceId) ?? replies[0];
  if (!source) return <small>완료된 답변이 없습니다.</small>;
  function append() {
    if (!field.current) return;
    const { value, selectionStart, selectionEnd } = field.current;
    const excerpt = value.slice(selectionStart, selectionEnd);
    if (!excerpt.trim()) {
      setNotice("원문에서 검토할 부분을 선택하세요.");
      return;
    }
    const next = draft ? `${draft}\n\n${excerpt}` : excerpt;
    if (next.length > reviewInputLimit || reviewMessage(next, references).length > reviewInputLimit) {
      setNotice("첨부 자료를 포함해 8,000자 이내가 되도록 선택 범위나 초안을 줄이세요.");
      return;
    }
    insert(next);
    setNotice("선택한 부분을 검토 초안에 추가했습니다.");
  }
  return (
    <>
      <label>
        발췌할 답변
        <select value={source.id} onChange={e => {
          setSourceId(e.target.value);
          setNotice("");
        }}>
          {replies.map((turn, index) => (
            <option key={turn.id} value={turn.id}>
              {replies.length - index}. {turn.message.slice(0, 60)} · {providerNames[turn.provider]} {turn.model}
            </option>
          ))}
        </select>
      </label>
      <label>
        답변 원문에서 보낼 부분 선택
        <textarea key={source.id} ref={field} rows={5} readOnly value={source.reply} />
      </label>
      <button type="button" onClick={append}>선택한 부분을 검토 초안에 추가</button>
      {notice && <output>{notice}</output>}
    </>
  );
}

export function ReviewEditor({
  showMedia,
  handoffRef,
  reviewId,
  open,
  token,
  session,
  choices,
  references,
  turns,
  insert,
  onCreated,
}: {
  token: string;
  session: Session;
  choices: ModelSelection[];
  references: FileReference[];
  turns: Turn[];
  insert: (value: string, atCursor: boolean) => void;
  open: boolean;
  reviewId?: string | undefined;
  handoffRef: Ref<ReviewDraftHandle>;
  showMedia: ShowMedia;
  onCreated: (id: string, open?: boolean) => void;
}) {
  const route = `/api/sessions/${session.id}/review`;
  const resultHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (open && reviewId) resultHeading.current?.focus(); }, [open, reviewId]);
  const [excerptOpen, setExcerptOpen] = useState(false);
  const [sourceId, setSourceId] = useState<string>();
  const sourceTurnIndex = turns.findIndex(turn => turn.id === sourceId);
  const sourceTurn = turns[sourceTurnIndex];
  const sourceReply = sourceTurn?.reply;
  const sentences = useMemo(() => sourceReply
    ? Array.from(new Intl.Segmenter("ko", { granularity: "sentence" }).segment(sourceReply), part => part.segment.trim()).filter(Boolean)
    : [], [sourceReply]);
  const lastReply = turns.findLast(turn => turn.status === "completed")?.reply ?? "";
  const [enabled, setEnabled] = useState<boolean>();
  const [enabling, setEnabling] = useState(false);
  const modelPicker = useRef<HTMLSelectElement>(null);
  const focusAfterEnable = useRef(false);
  const [message, setMessage] = useState("");
  const [selection, setSelection] = useState(JSON.stringify(["mock", ""]));
  const [review, setReview] = useState<Review | null>(null);
  const [history, setHistory] = useState<ReviewHistoryItem[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [media,setMedia] = useState<ReviewMedia>();
  const [verified,setVerified] = useState<AssetFingerprint>();
  const [mediaAttempt,setMediaAttempt] = useState(0);
  const selected = selectedIds.flatMap((id) => references.filter((r) => r.id === id && !r.paused));
  const missing = selected.length !== selectedIds.length;
  const preview = reviewMessage(message, selected);
  const [busy, setBusy] = useState(false);
  const folder = useReviewFolder(token, open && !busy, session, reviewId);
  const [error, setError] = useState("");
  const [latest, refresh] = useState({ route });
  const controller = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!open || reviewId) {
      setEnabled(undefined);
      return;
    }
    const c = new AbortController();
    let settingsRead = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const [r, items] = await Promise.all([
          api(token, latest.route, "GET", undefined, c.signal).then((res) => res.json()),
          api(token, `${latest.route}/history`, "GET", undefined, c.signal).then((res) => res.json()),
        ]);
        if (!c.signal.aborted) {
          setReview(r);
          setHistory(items);
          if (r && attempt.current?.id === r.id && r.status !== "streaming") attempt.current = null;
          if (r?.status === "streaming") timer = setTimeout(load, 1000);
        }
      } catch (e) {
        if (!c.signal.aborted) setError(e instanceof Error ? e.message : "검토를 읽지 못했습니다.");
      }
    }
    async function settings() {
      const read = ++settingsRead;
      try {
        const setting = await (
          await api(token, "/api/settings/collaboration", "GET", undefined, c.signal)
        ).json();
        if (c.signal.aborted || read !== settingsRead) return;
        setEnabled(setting.enabled);
      } catch (e) {
        if (!c.signal.aborted && read === settingsRead) setError(e instanceof Error ? e.message : "설정을 읽지 못했습니다.");
      }
    }
    if (!busy) void load();
    void settings();
    window.addEventListener("ags-collaboration-setting", settings);
    window.addEventListener("focus", settings);
    return () => {
      c.abort();
      clearTimeout(timer);
      window.removeEventListener("ags-collaboration-setting", settings);
      window.removeEventListener("focus", settings);
    };
  }, [open, token, latest, busy, reviewId]);
  const target = choices.find((c) => JSON.stringify([c.provider, c.model]) === selection);
  const available = !!target;
  const supported = target && supportsReviewMedia(target);
  const mediaBlocked = media && (!supported || verified?.id !== media.id || verified.sha256 !== media.sha256);
  useEffect(() => {
    if (open && enabled && focusAfterEnable.current) modelPicker.current?.focus({ preventScroll: true });
    focusAfterEnable.current = false;
  }, [open, enabled]);
  async function enableReviews() {
    if (enabling || enabled !== false || !window.confirm("이 작업실의 모든 대화에서 독립 검토 요청을 허용할까요? 검토 내용은 각 요청을 승인할 때 전송됩니다.")) return;
    setEnabling(true);
    setError("");
    try {
      const setting = await (await api(token, "/api/settings/collaboration", "PUT", { enabled: true })).json();
      focusAfterEnable.current = true;
      setEnabled(setting.enabled);
      window.dispatchEvent(new Event("ags-collaboration-setting"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "독립 검토 요청을 허용하지 못했습니다.");
    } finally {
      setEnabling(false);
    }
  }
  async function send() {
    if (!enabled || !available || mediaBlocked || controller.current || missing || preview.length > reviewInputLimit) return;
    const [provider, model] = JSON.parse(selection);
    const key = JSON.stringify([selection, message.trim(), selectedIds,media]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const c = new AbortController();
    controller.current = c;
    setBusy(true);
    setError("");
    try {
      const result: Review = await (
        await api(
          token,
          route,
          "POST",
          {
            id: attempt.current.id,
            target: { provider, model },
            message,
            approved: true,
            referenceIds: selectedIds,
            media,
          },
          c.signal,
        )
      ).json();
      setReview(result);
      if (media) { setMedia(undefined); setMessage(""); }
      setSelectedIds([]);
      onCreated(result.reviewer);
      attempt.current = null;
    } catch (e) {
      setError(
        c.signal.aborted
          ? "검토 요청을 중단했습니다."
          : e instanceof Error
            ? e.message
            : "검토에 실패했습니다.",
      );
    } finally {
      controller.current = null;
      setBusy(false);
    }
  }
  const pending = busy || review?.status === "streaming";
  function selectReferences(ids:string[]) {
    if (pending) throw new Error("진행 중인 독립 검토가 끝나면 발췌를 전달할 수 있습니다.");
    if (!confirmReferenceChange(selectedIds,ids)) return false;
    if (ids.some(id=>!references.some(ref=>ref.id===id && !ref.paused)))
      window.dispatchEvent(new CustomEvent("ags-file-references", {detail:session.id}));
    setSelectedIds(ids);
    setError("");
    return true;
  }
  useImperativeHandle(handoffRef,()=>({selectReferences,prepare(text:string, turnId?:string, attachment?:ReviewMedia) {
    if (turnId && turnId === sourceId && !text) return true;
    if (pending) throw new Error("진행 중인 독립 검토가 끝나면 전달할 수 있습니다.");
    if ((message.trim() || selectedIds.length || media) && !window.confirm(attachment
      ? "현재 검토 초안과 선택한 첨부를 이 원본 검토로 교체할까요?" : turnId
      ? "현재 검토 초안과 선택한 첨부를 이 답변의 발췌로 교체할까요?"
      : "현재 검토 초안과 선택한 첨부를 인수인계 항목으로 교체할까요?")) return false;
    const oversized = !!turnId && text.length > reviewInputLimit;
    setMedia(attachment);
    setVerified(undefined);
    // A second handoff of the same job also needs a fresh preview and digest.
    if (attachment) setMediaAttempt(n=>n+1);
    setSourceId(turnId);
    setExcerptOpen(oversized);
    setMessage(oversized ? "" : text);
    setSelectedIds([]);
    setError(oversized ? "검토할 부분을 8,000자 이내로 다시 선택하세요." : "");
    attempt.current = null;
    return true;
  }}));
  const insertResult = (value: string) => insert(value, !!sourceTurn);
  if (open && reviewId) return <div className="review-editor">
    <h3 tabIndex={-1} ref={resultHeading}>도착한 검토 결과 · {session.title}</h3>
    <SavedReview key={reviewId} active token={token} requester={session.id} id={reviewId} showMedia={showMedia}
      folder={folder} insert={value => insert(value, false)}/>
  </div>;
  return (
    <div className="review-editor" hidden={!open}>
      {sourceTurn && <section aria-label="검토할 답변">
        <strong>{session.title} · <span className="reply-number">{sourceTurnIndex + 1}번째 답변</span></strong>
        {sourceTurn.message !== session.title && <p>{sourceTurn.message}</p>}
        {sourceTurn.workspaceReads?.length
          ? <GroundingSources key={sourceTurn.id} token={token} reads={sourceTurn.workspaceReads} source={sourceTurn.workspaceSource} />
          : <small>이 답변에 기록된 작업 폴더 근거가 없습니다.</small>}
      </section>}
      {enabled === false && <div>
        <p>독립 검토 요청이 꺼져 있습니다. 허용하면 이 작업실의 모든 대화에서 검토를 요청할 수 있습니다.</p>
        <button type="button" disabled={enabling} onClick={() => void enableReviews()}>독립 검토 요청 허용</button>
      </div>}
      <fieldset disabled={!enabled || pending}>
        {sourceTurn && <label>
          검토 초안에 추가할 문장
          <select value="" onChange={event => {
            const sentence = sentences[Number(event.target.value)];
            if (!sentence) return;
            const next = message ? `${message}\n\n${sentence}` : sentence;
            if (reviewMessage(next, selected).length > reviewInputLimit) {
              setExcerptOpen(true);
              setError("첨부 자료를 포함해 8,000자 이내가 되도록 초안이나 발췌 범위를 줄이세요.");
              return;
            }
            setMessage(next);
            setError("");
          }}>
            <option value="" disabled>답변에서 문장 고르기</option>
            {sentences.map((sentence, index) => <option key={`${sourceTurn.id}-${index}`} value={index}>
              {index + 1}. {sentence.length > 90 ? `${sentence.slice(0, 90)}…` : sentence}
            </option>)}
          </select>
        </label>}
        <label>
          검토 모델
          <select ref={modelPicker} value={available ? selection : ""} onChange={(e) => setSelection(e.target.value)}>
            {!available && <option value="" disabled>검토 모델을 다시 선택하세요</option>}
            {choices.map((c) => (
              <option
                key={JSON.stringify([c.provider, c.model])}
                value={JSON.stringify([c.provider, c.model])}
              >
                {providerNames[c.provider]} {c.model}{media && (supportsReviewMedia(c) ? " · 원본 지원" : " · 원본 미지원")}
              </option>
            ))}
          </select>
        </label>
        {media && <div className="review-media">
          <strong>{media.kind === "image" ? "PNG" : "MP4"} 원본 1개 · {target && providerNames[target.provider]} {target?.model}</strong>
          <MediaAsset key={`${media.kind}:${media.id}:${mediaAttempt}`} token={token}
            job={{id:media.id,title:"검토할 원본"}} kind={media.kind} fingerprint={setVerified} />
          {!supported && <small>원본 검토는 Gemini 3.5 Flash 또는 3 Flash Preview를 선택하세요.</small>}
          {verified && verified.sha256 !== media.sha256 && <p role="alert">원본이 변경됐습니다. 작업실에서 다시 선택하세요.</p>}
          <button type="button" onClick={()=>setMedia(undefined)}>원본 빼기</button>
        </div>}
        <label>
          검토 모델에 보낼 내용
          <textarea
            rows={4}
            maxLength={reviewInputLimit}
            value={message}
            placeholder="검토 목적, 필요한 자료와 원하는 결과를 적으세요."
            onChange={(e) => setMessage(e.target.value)}
          />
        </label>
        {!sourceTurn && <button
          type="button"
          disabled={!lastReply || message.length + lastReply.length + (message ? 2 : 0) > reviewInputLimit}
          onClick={() => setMessage((v) => (v ? `${v}\n\n${lastReply}` : lastReply))}
        >
          마지막 답변 추가
        </button>}
        <details open={excerptOpen} onToggle={e => setExcerptOpen(e.currentTarget.open)}>
          <summary>대화 답변에서 발췌</summary>
          {excerptOpen && <ReplyExcerpt key={sourceId ?? "all"} turns={sourceTurn ? [sourceTurn] : turns}
            draft={message} references={selected} insert={setMessage} />}
        </details>
        {references.length > 0 && (
          <fieldset>
            <legend>함께 보낼 첨부 자료</legend>
            {references.map((ref) => (
              <label key={ref.id}>
                <input
                  type="checkbox"
                  checked={selectedIds.includes(ref.id)}
                  disabled={ref.paused}
                  onChange={() =>
                    setSelectedIds((ids) =>
                      ids.includes(ref.id) ? ids.filter((id) => id !== ref.id) : [...ids, ref.id],
                    )
                  }
                />{" "}
                {ref.kind === "knowledge" ? "지식 발췌" : "파일"} · {ref.project} / {ref.path} · {ref.start}–
                {ref.end}줄{referenceVersionLabel(ref, references)}{ref.paused && " · 참조 꺼짐"}
              </label>
            ))}
          </fieldset>
        )}
        {missing && (
          <p role="alert">
            선택한 자료 중 사용할 수 없는 항목이 있습니다.{" "}
            <button type="button" onClick={() => setSelectedIds(selected.map((ref) => ref.id))}>
              사용 불가 항목 빼기
            </button>
          </p>
        )}
        {selected.length > 0 && (
          <details>
            <summary>보낼 내용 미리보기 · {preview.length.toLocaleString()} / 8,000자</summary>
            <pre className="review-preview">{preview}</pre>
          </details>
        )}
        {preview.length > reviewInputLimit && (
          <small>자료를 빼거나 요청을 줄여 8,000자 이내로 맞춰 주세요.</small>
        )}
        {media && supported && target && <strong>
          {providerNames[target.provider]} · {target.model}에 {media.kind === "image" ? "PNG" : "MP4(소리 포함)"} 1개와 작성한 요청{selected.length ? `, 발췌 ${selected.length}개를` : "을"} 보냅니다.
        </strong>}
        <small>
          {!media && "작성한 요청과 선택한 발췌만 독립 대화에 한 번 보냅니다. "}최대 출력 {reviewOutputTokens.toLocaleString("ko-KR")}토큰 (사고 토큰 포함)
          {selection !== JSON.stringify(["mock", ""]) ? " · API 사용료가 발생할 수 있습니다." : ""}
        </small>
        <button
          type="button"
          disabled={!available || !message.trim() || missing || mediaBlocked || preview.length > reviewInputLimit}
          onClick={() => void send()}
        >
          승인하고 검토 요청
        </button>
      </fieldset>
      {busy && (
        <button type="button" onClick={() => controller.current?.abort()}>
          검토 중단
        </button>
      )}
      {error && (
        <p role="alert">
          {error}{" "}
          <button
            type="button"
            onClick={() => {
              setError("");
              window.dispatchEvent(new CustomEvent("ags-file-references", { detail: session.id }));
              refresh({ route });
            }}
          >
            상태 다시 확인
          </button>
        </p>
      )}
      {history.length > 0 && (
        <details onToggle={event => setHistoryOpen(event.currentTarget.open)}>
          <summary>검토 이력 {history.length}건</summary>
          <ul>
            {history.map((item) => (
              <li key={item.id}>
                <button type="button" disabled={busy} onClick={() => onCreated(item.reviewer, true)}>
                  {item.title.split("\n")[0]} · {providerNames[item.provider]} {item.model} ·{" "}
                  {turnStatusLabel(item, states)} · 대화 열기
                </button>
                {item.status === "completed" && item.id !== review?.id && (
                  <PastReview token={token} requester={session.id} id={item.id} reviewer={item.reviewer}
                    active={open && historyOpen} folder={folder} insert={insertResult} showMedia={showMedia} />
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {review && (
        <ReviewResult
          showMedia={showMedia}
          key={review.id + review.status}
          token={token}
          requester={session.id}
          review={review}
          folder={folder}
          insert={insertResult}
        />
      )}
    </div>
  );
}
