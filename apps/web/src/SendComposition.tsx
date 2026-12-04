import { useEffect, useRef, useState } from "react";
import { blockNames, type ContextSummary, type ContextPreview } from "../../../packages/contracts/src/context.ts";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { ContextPreviewDetails } from "./ContextPreviewDetails.tsx";

function summaryLine(preview: ContextSummary) {
  const parts = preview.blockUsage.filter(row => row.includedMessages > 0).map(row => {
    if (row.block === "system") return "고정 지침";
    if (row.block === "history") return `${blockNames.history} ${preview.includedTurns}턴`;
    if (row.block === "input") return blockNames.input;
    if (row.block === "tool") return "폴더 읽기";
    return `${blockNames[row.block]} ${row.includedMessages}건`;
  });
  parts.push(`약 ${preview.estimatedInput.toLocaleString()}토큰`);
  if (!preview.fits) parts.push("입력 한도 초과");
  return parts.join(" · ");
}

export function SendComposition({ token, session, draft, folderRead }: {
  token: string; session: Session; draft: string; folderRead: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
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

  return <>
    <button ref={trigger} className="send-composition" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <strong>이번 전송 구성</strong> · {error ? "다시 확인" : summary ? summaryLine(summary) : "계산 중…"}
      {folderRead && " · 폴더 읽기 별도"}
    </button>
    {open && <ChatDialog title="이번 전송 구성" close={() => {
      setOpen(false);
      requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
    }}>
      {folderRead && <p>폴더 읽기가 켜져 있습니다. 아래 추정치는 폴더 도구와 조회 결과를 추가하기 전의 입력입니다.</p>}
      {error ? <><p role="alert">{error}</p><button type="button" onClick={() => setRevision(value => value + 1)}>다시 확인</button></>
        : details ? <ContextPreviewDetails preview={details} token={token} session={session} />
        : <output>전송 구성을 확인하는 중…</output>}
    </ChatDialog>}
  </>;
}
