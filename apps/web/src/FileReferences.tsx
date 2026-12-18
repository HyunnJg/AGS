import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  maxReferenceChars,
  type FilePage,
  type FileReference,
  type ReferenceSourceCheck,
  type Project,
} from "../../../packages/contracts/src/workspace.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { api, SearchResultChanged } from "./api.ts";
import { EmbeddingComparison } from "./EmbeddingSearch.tsx";
import { MaterialSplit } from "./MaterialSplit.tsx";
import { CopyText } from "./CopyText.tsx";
import { usePanelReadingPosition } from "./usePanelReadingPosition.ts";
import { referenceLocation, referenceVersionLabel } from "./reference-location.ts";
import { DocumentText, type DocumentReading } from "./DocumentText.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import { RecordCompletion } from "./SectionResume.tsx";

const changed = "ags-file-references";

export function confirmReferenceChange(current:string[], next:string[]) {
  return !current.length || (current.length===next.length && current.every((id,i)=>id===next[i])) ||
    window.confirm(`기존 초안의 발췌 ${current.length}개를 선택한 ${next.length}개로 바꿀까요? 문구와 미디어는 유지됩니다.`);
}

export function DocumentExcerpt({
  reading,
  children,
  token,
  session,
  project,
  path,
  page,
  rangeEnd,
  reopen,
  kind = "file",
  onAttached,
  onDraftReturn,
  completionSection,
}: {
  token: string;
  session: Session | undefined;
  reading: DocumentReading;
  children: ReactNode;
  project: Project;
  path: string;
  page: FilePage;
  rangeEnd?: number | undefined;
  reopen: () => void;
  kind?: FileReference["kind"];
  onAttached?: (() => void) | undefined;
  onDraftReturn?: (() => void) | undefined;
  completionSection?: string | undefined;
}) {
  const [first, setFirst] = useState(String(page.start)),
    [last, setLast] = useState(String(Math.min(rangeEnd ?? page.end, page.end)));
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [stale, setStale] = useState(false);
  const anchor = useRef<number | undefined>(undefined);
  const [recording, setRecording] = useState(false);
  const start = Number(first),
    end = Number(last);
  const valid =
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= page.start &&
    start <= end &&
    end <= page.end;
  const selected = valid
    ? page.text
        .split("\n")
        .slice(start - page.start, end - page.start + 1)
        .join("\n")
    : "";
  const canAttach = !busy && !stale && valid && !!selected.trim() && selected.length <= maxReferenceChars;
  async function attach(e: FormEvent) {
    e.preventDefault();
    if (!session || !canAttach) return;
    const form = e.currentTarget;
    const returnToDraft = e.nativeEvent instanceof SubmitEvent && e.nativeEvent.submitter?.getAttribute("value") === "draft";
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(token, `/api/projects/${project.id}/attach`, "POST", {
        root: project.root,
        rootKey: project.rootKey,
        path,
        start,
        end,
        version: page.version,
        session: session.id,
        kind,
      });
      window.dispatchEvent(new CustomEvent(changed, { detail: session.id }));
      setNotice(`${start}–${end}줄을 첨부했습니다.`);
      if (form.isConnected) onAttached?.();
      if (returnToDraft && form.isConnected && form.checkVisibility()) onDraftReturn?.();
    } catch (e) {
      setError(
        e instanceof SearchResultChanged
          ? "파일을 열어 본 뒤 내용이 바뀌었습니다. 최신 원본에서 첨부할 줄을 다시 선택하세요."
          : e instanceof Error
            ? e.message
            : "첨부하지 못했습니다.",
      );
      setStale(e instanceof SearchResultChanged);
    } finally {
      setBusy(false);
    }
  }
  if (!session || !page.total) return <><DocumentText file={page} {...reading} />{children}</>;
  function choose(line: number, extend: boolean) {
    const manualStart = Number.isInteger(start) && start >= page.start && start <= page.end ? start : line;
    const origin = extend ? anchor.current ?? manualStart : line;
    anchor.current = origin;
    setFirst(String(Math.min(origin, line)));
    setLast(String(Math.max(origin, line)));
    setNotice("");
  }
  return <>
    <small>줄 번호를 눌러 선택하고 Shift를 누른 채 다른 줄을 선택해 범위를 늘리세요.</small>
    {rangeEnd !== undefined && rangeEnd > page.end && (
      <small>
        요청한 범위는 {rangeEnd}줄까지입니다. 현재 보이는 {page.end}줄까지 선택했습니다.
      </small>
    )}
    {page.clipped && <small>2,048자를 넘는 줄은 첨부 범위에서 빼 주세요.</small>}
    <div className="excerpt-preview">
      <DocumentText file={page} {...reading} selection={{ start: valid ? start : 0, end: valid ? end : 0, disabled: busy, choose }} />
      <form className="excerpt-toolbar" data-draft-return={onDraftReturn ? true : undefined} onSubmit={attach}>
        <details className="excerpt-range">
          <summary>{valid ? (start === end ? `${start}줄` : `${start}–${end}줄`) : "범위 확인 필요"}<span> · 범위 직접 입력</span></summary>
          <div>
            <label>
              첨부 시작 줄
              <input
                required
                disabled={busy}
                type="number"
                min={page.start}
                max={page.end}
                value={first}
                onChange={(e) => {
                  anchor.current = undefined;
                  setFirst(e.target.value);
                  setNotice("");
                }}
              />
            </label>
            <label>
              첨부 끝 줄
              <input
                required
                disabled={busy}
                type="number"
                min={start || page.start}
                max={page.end}
                value={last}
                onChange={(e) => {
                  anchor.current = undefined;
                  setLast(e.target.value);
                  setNotice("");
                }}
              />
            </label>
          </div>
        </details>
        {onDraftReturn ? <div className="excerpt-actions">
          <button type="submit" disabled={!canAttach}>첨부만</button>
          <button type="submit" value="draft" disabled={!canAttach}>첨부하고 초안으로</button>
        </div> : <button type="submit" disabled={!canAttach}>
          {kind === "knowledge" ? "지식 발췌 추가" : "현재 대화에 첨부"}
        </button>}
      </form>
      {completionSection && session.sectionId === completionSection && <button type="button" aria-haspopup="dialog"
        disabled={busy || stale || !selected.trim() || selected.length > maxReferenceChars}
        onClick={() => setRecording(true)}>이 근거로 완료한 일 기록</button>}
      {recording && <RecordCompletion token={token} session={session} root={project.root}
        location={{ path, version: page.version, start, end }} excerpt={selected}
        close={() => setRecording(false)} saved={() => { setRecording(false); setNotice("완료한 일과 근거를 섹션에 기록했습니다."); }} />}
    </div>
    <div className="attach-lines">
      <small>
        ‘{session.title}’에{" "}
        {kind === "knowledge"
          ? "외부 지식 참조가 켜져 있을 때 사용할 발췌를 저장합니다."
          : "뺄 때까지 사용할 참고 자료를 첨부합니다."}
      </small>
      {selected.length > maxReferenceChars && <p>첨부 범위를 6,000자 이내로 줄여 주세요.</p>}
      {notice && <output>{notice}</output>}
      {error && <p role="alert">{error}</p>}
      {stale && (
        <button type="button" onClick={reopen}>
          최신 파일 다시 열기
        </button>
      )}
    </div>
    {children}
  </>;
}

function ReferenceVersion({ token, route, checkOnOpen }: {
  token: string; route: string; checkOnOpen: boolean;
}) {
  const [request, setRequest] = useState<{ route: string } | undefined>(
    () => checkOnOpen ? { route } : undefined,
  );
  const [result, setResult] = useState<ReferenceSourceCheck>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    api(token, request.route, "POST", undefined, controller.signal)
      .then((r) => r.json())
      .then((data) => {
        if (!controller.signal.aborted) setResult(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "원본 확인 요청에 실패했습니다.");
      });
    return () => controller.abort();
  }, [request, token]);
  if (!request) {
    return <button type="button" onClick={() => setRequest({ route })}>원본 확인</button>;
  }
  const busy = !result && !error;
  const labels = { current: "원본 일치", changed: "원본 변경됨", unavailable: "확인 불가" };
  return (
    <details className="reference-version">
      <summary data-status={result?.status}>
        <span aria-live="polite">{result ? labels[result.status] : error ? "조회 오류" : "원본 확인 중…"}</span>
      </summary>
      {result && (
        <p>
          {new Date(result.checkedAt).toLocaleTimeString()} 확인 ·{" "}
          {result.status === "current" && "발췌 당시와 같은 버전입니다."}
          {result.status === "unavailable" && "현재 연결 폴더에서 원본을 확인할 수 없습니다."}
          {result.status === "changed" && <>
            {result.linesMatch === true && "같은 줄의 내용은 발췌와 일치합니다. "}
            {result.linesMatch === false && "같은 줄의 내용이 발췌와 다릅니다. "}
            대화에는 저장한 발췌를 사용합니다.
          </>}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setResult(undefined);
          setError("");
          setRequest({ route });
        }}
      >
        원본 다시 확인
      </button>
    </details>
  );
}

export function useFileReferences(token: string, session: string | undefined) {
  const [refs, setRefs] = useState<FileReference[]>([]),
    [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const route = `/api/sessions/${session}/references`;
  useEffect(() => {
    if (!session) {
      setRefs([]);
      setLoaded(false);
      setError("");
      return;
    }
    let pending: AbortController | undefined;
    async function load() {
      pending?.abort();
      const c = new AbortController();
      pending = c;
      try {
        const rows = await (await api(token, route, "GET", undefined, c.signal)).json();
        if (!c.signal.aborted) {
          setRefs(rows);
          setLoaded(true);
          setError("");
        }
      } catch (e) {
        if (!c.signal.aborted) setError(e instanceof Error ? e.message : "첨부 목록을 읽지 못했습니다.");
      }
    }
    const update = (e: Event) => {
      if ((e as CustomEvent).detail === session) void load();
    };
    void load();
    window.addEventListener(changed, update);
    window.addEventListener("ags-knowledge-setting", load);
    window.addEventListener("focus", load);
    return () => {
      pending?.abort();
      window.removeEventListener(changed, update);
      window.removeEventListener("ags-knowledge-setting", load);
      window.removeEventListener("focus", load);
    };
  }, [route, session, token]);
  return { refs, loaded, error, setError };
}

export function AttachmentSummary({ refs, expanded, panelId, toggle }: {
  refs: FileReference[]; expanded: boolean; panelId: string; toggle: (button: HTMLButtonElement) => void;
}) {
  const latest = refs.at(-1);
  if (!latest) return null;
  const count = `첨부 자료 ${refs.length}개`;
  const lines = latest.start === latest.end ? `${latest.start}번째 줄` : `${latest.start}–${latest.end}줄`;
  const detail = `최근 첨부 · ${latest.path} · ${lines}${latest.paused ? " · 참조 꺼짐" : ""}`;
  return <button type="button" className="attachment-chip" aria-label={count} aria-description={detail} title={detail}
    aria-haspopup="dialog" aria-expanded={expanded} aria-controls={panelId} onClick={e => toggle(e.currentTarget)}>
    <WorkspaceIcon name="attach" size={16} />
    <span>{count}</span>
    <bdi>{latest.path.split("/").pop()}</bdi>
    <span>{lines}</span>
  </button>;
}

export function AttachedReferences({ token, session, references, openFiles, split = false }: {
  token: string; session: string; references: ReturnType<typeof useFileReferences>;
  openFiles: () => void;
  split?: boolean;
}) {
  const route = `/api/sessions/${session}/references`;
  const { refs, error, setError } = references;
  const list = usePanelReadingPosition<HTMLDivElement>(session, "references", refs.length > 0);
  const [comparing, setComparing] = useState(false);
  async function remove(id: string, button: HTMLButtonElement) {
    try {
      await api(token, `${route}/${id}`, "DELETE");
      // Keep keyboard control inside the panel when the focused row disappears.
      if (document.activeElement === button) list.current?.focus({preventScroll:true});
      window.dispatchEvent(new CustomEvent(changed, { detail: session }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "첨부를 빼지 못했습니다.");
    }
  }
  function entry(r: FileReference) {
    return (
      <article key={r.id} data-reading-item={r.id}>
        <strong>
          {r.project} / {r.path} · {r.start}–{r.end}줄
          {r.kind === "file" && referenceVersionLabel(r, refs)}
        </strong>
        {r.kind === "knowledge" && (
          <small>
            지식 발췌{referenceVersionLabel(r, refs, true)}
            {r.paused ? " · 참조 꺼짐" : ""}
          </small>
        )}
        <ReferenceVersion token={token} route={`${route}/${r.id}/check`} checkOnOpen={!split && r.kind === "knowledge"} />
        {!r.paused && <CopyText label="첨부 위치 복사" text={referenceLocation(r).line} />}
        <button type="button" onClick={e => void remove(r.id, e.currentTarget)}>
          첨부 빼기
        </button>
        <pre>{r.text}</pre>
      </article>
    );
  }
  if (split) return <MaterialSplit label="첨부" list={(selected,select) => <>
    <h3>이 대화의 첨부 <small>{refs.length}개</small></h3>
    {error && <p role="alert">{error}</p>}
    {!refs.length && !error && references.loaded && <>
      <p>아직 첨부한 자료가 없습니다.</p>
      <button type="button" onClick={openFiles}>파일에서 줄 고르기</button>
    </>}
    {refs.map(r => <button key={r.id} type="button" className="material-ref" aria-current={selected===r.id || undefined}
      onClick={()=>select(r.id)}>
      <strong>{r.path}</strong>
      <small>{r.project} · {r.start}–{r.end}줄{referenceVersionLabel(r,refs)}{r.paused ? " · 참조 꺼짐" : ""}</small>
      <span>{r.text}</span>
    </button>)}
  </>} detail={id=>{
    const ref = refs.find(r=>r.id===id);
    return ref && <div className="attached-references">{entry(ref)}</div>;
  }} />;
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {comparing && <EmbeddingComparison token={token} session={session} refs={refs} close={() => setComparing(false)} />}
      <div className="attached-references" ref={list} tabIndex={-1}>
        {!refs.length && !error && references.loaded && <>
          <p>프로젝트 파일에서 필요한 줄을 골라 이 대화에 첨부하세요.</p>
          <button type="button" onClick={openFiles}>파일에서 줄 고르기</button>
        </>}
        {refs.length > 0 && <>
          <button type="button" onClick={() => setComparing(true)}>문구·의미 검색 비교</button>
          {refs.map(entry)}
        </>}
      </div>
    </>
  );
}
