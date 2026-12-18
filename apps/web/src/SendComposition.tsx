import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { blockNames, type ContextSummary, type ContextPreview } from "../../../packages/contracts/src/context.ts";
import type { Session, Turn } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { ContextPreviewDetails } from "./ContextPreviewDetails.tsx";
import { FolderReadControl, grantLabel, readStatus, type FolderAction, type ReadGrant } from "./FolderReadControl.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

function summaryParts(preview: ContextSummary) {
  const parts = preview.blockUsage.filter(row => row.includedMessages > 0).map(row => {
    if (row.block === "system") return "고정 지침";
    if (row.block === "history") return `${blockNames.history} ${preview.includedTurns}턴`;
    if (row.block === "input") return blockNames.input;
    if (row.block === "tool") return "폴더 읽기";
    return `${blockNames[row.block]} ${row.includedMessages}건`;
  });
  if (preview.foldedLogLines) parts.push(`반복 로그 ${preview.foldedLogLines.toLocaleString()}줄 접음`);
  return parts.join(" · ");
}

export function SendComposition({ token, session, turns, draft, folder, connected, grant, apply, navigate }: {
  token: string; session: Session; draft: string;
  turns: Turn[];
  folder: string | null | undefined;
  connected: boolean;
  grant: ReadGrant | undefined;
  apply: (grant: ReadGrant | undefined) => void;
  navigate: (action: FolderAction, opener: HTMLButtonElement) => void;
}) {
  const [view, setView] = useState<"summary" | "folder">();
  const open = view !== undefined;
  const trigger = useRef<HTMLButtonElement>(null);
  const badge = useRef<HTMLButtonElement>(null);
  const permission = useRef<HTMLElement>(null);
  const opener = view === "folder" ? badge : trigger;
  const [revision, setRevision] = useState(0);
  const [summary, setSummary] = useState<ContextSummary>();
  const [details, setDetails] = useState<ContextPreview>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (view === "folder") permission.current?.focus({preventScroll:true});
  }, [view]);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener("ags-context-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("ags-context-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revisions invalidate context stored on the server.
  useEffect(() => {
    const controller = new AbortController();
    setSummary(undefined);
    setDetails(undefined);
    setError("");
    async function read() {
      try {
        const response = await api(token, `/api/sessions/${session.id}/context-preview`, "POST",
          { message: draft.trim(), summaryOnly: !open }, controller.signal);
        const data = await response.json();
        if (controller.signal.aborted) return;
        setSummary(data);
        if (open) setDetails(data);
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "전송 구성을 확인하지 못했습니다.");
      }
    }
    const timer = window.setTimeout(() => void read(), open ? 0 : 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [token, session.id, draft, open, revision]);

  function confirm(value: ReadGrant | undefined) {
    flushSync(() => setView(undefined));
    apply(value);
  }
  const usage = details?.referenceUsage;
  const status = grant ? "1회 허용" : readStatus(session.provider,connected,folder);
  const scope = grant && grantLabel(session.provider,grant);
  const estimate = summary && `약 ${summary.estimatedInput.toLocaleString()}토큰`;
  const warning = error ? "다시 확인" : summary?.fits === false ? "입력 한도 초과" : undefined;
  const parts = summary && [summaryParts(summary),warning && estimate].filter(Boolean).join(" · ");
  const total = warning ?? estimate ?? "계산 중…";
  return <>
    <div className="send-controls">
      <button ref={trigger} className="send-composition" type="button" aria-haspopup="dialog" onClick={() => setView("summary")}
        aria-label={["이번 전송 구성",parts,total].filter(Boolean).join(" · ")}>
        <WorkspaceIcon name="adjust" size={17}/>
        <strong>이번 전송 구성</strong>
        <span className="send-parts">{parts}</span>
        <span className="send-total" data-warning={warning}>{total}</span>
        <WorkspaceIcon name="right" size={15}/>
      </button>
      <div className="folder-grant" data-approved={!!grant || undefined}>
        <button type="button" ref={badge} aria-label={["폴더 읽기",status,scope].filter(Boolean).join(" · ")}
          aria-description={grant?.folder} aria-haspopup="dialog" title={grant?.folder} onClick={() => setView("folder")}>
          <span className="read-label"><WorkspaceIcon name="files" size={17}/>폴더 읽기
            <strong>{status}</strong>
          </span>
          {grant && <span className="read-scope">{scope}
            <span>· {grant.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? grant.folder}</span>
          </span>}
        </button>
        {grant && <button type="button" aria-label="이번 전송 허용 해제" onClick={() => confirm(undefined)}>해제</button>}
      </div>
    </div>
    {open && <ChatDialog title="이번 전송 구성" className="composition-dialog" close={() => {
      flushSync(() => setView(undefined));
      opener.current?.focus({ preventScroll: true });
    }}>
      <div className="composition-grid" data-view={view}>
        <div className="composition-summary">
          {usage && <strong>저장한 첨부 {usage.saved}개 · 이번 입력 {usage.included}개</strong>}
          {usage && (usage.paused > 0 || usage.omitted > 0) && <p>
            {[usage.paused && `참조 중지 ${usage.paused}개`, usage.omitted && `예산으로 제외 ${usage.omitted}개`].filter(Boolean).join(" · ")}
          </p>}
          <small>이번 전송의 폴더 도구와 이후 조회 결과는 추정치에서 제외합니다.</small>
        </div>
        <FolderReadControl ref={permission} session={session} token={token} folder={folder} grant={grant} connected={connected} apply={confirm}
          navigate={action => {
            setView(undefined);
            if (opener.current) navigate(action, opener.current);
          }} />
        <div className="composition-preview">
          {error ? <><p role="alert">{error}</p><button type="button" onClick={() => setRevision(value => value + 1)}>다시 확인</button></>
            : details ? <ContextPreviewDetails preview={details} token={token} session={session} turns={turns}
              expandBudget={window.matchMedia("(min-width: 768px)").matches} />
            : <output>전송 구성을 확인하는 중…</output>}
        </div>
      </div>
    </ChatDialog>}
  </>;
}
