import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { blockNames, type ContextSummary, type ContextPreview } from "../../../packages/contracts/src/context.ts";
import type { Session, Turn } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { ContextPreviewDetails } from "./ContextPreviewDetails.tsx";
import { FolderReadControl, grantLabel, type FolderAction, type ReadGrant } from "./FolderReadControl.tsx";

function summaryLine(preview: ContextSummary) {
  const parts = preview.blockUsage.filter(row => row.includedMessages > 0).map(row => {
    if (row.block === "system") return "고정 지침";
    if (row.block === "history") return `${blockNames.history} ${preview.includedTurns}턴`;
    if (row.block === "input") return blockNames.input;
    if (row.block === "tool") return "폴더 읽기";
    return `${blockNames[row.block]} ${row.includedMessages}건`;
  });
  if (preview.foldedLogLines) parts.push(`반복 로그 ${preview.foldedLogLines.toLocaleString()}줄 접음`);
  parts.push(`약 ${preview.estimatedInput.toLocaleString()}토큰`);
  if (!preview.fits) parts.push("입력 한도 초과");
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
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const badge = useRef<HTMLButtonElement>(null);
  const openedFromBadge = useRef(false);
  const [revision, setRevision] = useState(0);
  const [summary, setSummary] = useState<ContextSummary>();
  const [details, setDetails] = useState<ContextPreview>();
  const [error, setError] = useState("");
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

  function show(fromBadge: boolean) {
    openedFromBadge.current = fromBadge;
    setOpen(true);
  }
  function confirm(value: ReadGrant | undefined) {
    flushSync(() => setOpen(false));
    apply(value);
  }
  const usage = details?.referenceUsage;
  const label = grant ? "이번 전송 · " + grantLabel(session.provider, grant) : "";
  return <>
    <button ref={trigger} className="send-composition" type="button" aria-haspopup="dialog" onClick={() => show(false)}>
      <strong>이번 전송 구성</strong> · {error ? "다시 확인" : summary ? summaryLine(summary) : "계산 중…"}
    </button>
    {grant && <div className="folder-grant">
      <button type="button" ref={badge} aria-label={label} aria-description={grant.folder} aria-haspopup="dialog"
        title={grant.folder} onClick={() => show(true)}>{label} · {grant.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? grant.folder}</button>
      <button type="button" aria-label="이번 전송 허용 해제" onClick={() => confirm(undefined)}>해제</button>
    </div>}
    {open && <ChatDialog title="이번 전송 구성" className="composition-dialog" close={() => {
      flushSync(() => setOpen(false));
      (openedFromBadge.current ? badge.current : trigger.current)?.focus({ preventScroll: true });
    }}>
      <div className="composition-grid">
        <div className="composition-summary">
          {usage && <strong>저장한 첨부 {usage.saved}개 · 이번 입력 {usage.included}개</strong>}
          {usage && (usage.paused > 0 || usage.omitted > 0) && <p>
            {[usage.paused && `참조 중지 ${usage.paused}개`, usage.omitted && `예산으로 제외 ${usage.omitted}개`].filter(Boolean).join(" · ")}
          </p>}
          <small>이번 전송의 폴더 도구와 이후 조회 결과는 추정치에서 제외합니다.</small>
        </div>
        <FolderReadControl session={session} token={token} folder={folder} grant={grant} connected={connected} apply={confirm}
          navigate={action => {
            setOpen(false);
            if (trigger.current) navigate(action, trigger.current);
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
