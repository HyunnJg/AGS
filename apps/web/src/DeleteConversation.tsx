import { useState } from "react";
import { createPortal } from "react-dom";
import { ChatDialog } from "./ChatDialog.tsx";
import { api } from "./api.ts";

type Preview = { title: string; turns: number; savedSummaries: number; completions: number; confirmation: string };

export function DeleteConversation({ token, id, disabled, closeMenu, onDeleted, onRestored }: {
  token: string; id: string; disabled: boolean; closeMenu: () => void; onDeleted: (id: string) => void; onRestored: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    setBusy(true);
    setError("");
    const path = `/api/sessions/${id}`;
    try {
      if (preview) {
        await api(token, path, "DELETE", { confirmation: preview.confirmation });
        onDeleted(id);
      } else {
        setPreview(await (await api(token, `${path}/delete-preview`, "POST")).json());
      }
    } catch (e) {
      setPreview(undefined);
      setError(e instanceof Error ? e.message : "대화를 삭제하지 못했습니다.");
      try {
        const { session } = await (await api(token, path)).json();
        if (!session.archived) onRestored();
      } catch { /* Keep the original error if the server is unavailable. */ }
    } finally {
      setBusy(false);
    }
  }
  function cancel() {
    setOpen(false);
    setPreview(undefined);
    setError("");
  }
  return <>
    <button type="button" role="menuitem" tabIndex={-1} disabled={disabled} onClick={() => {
      closeMenu();
      setOpen(true);
      void submit();
    }}>대화 영구 삭제</button>
    {open && createPortal(<ChatDialog title="대화 삭제 확인" pending={busy} close={cancel}>
      {preview && <p>‘{preview.title}’의 {preview.turns}개 턴과 초안, 첨부 참조, 호출 로그, 인수인계 노트를 영구 삭제합니다.{" "}
        {preview.savedSummaries > 0 && `저장한 구간 요약 ${preview.savedSummaries}건은 섹션 기억에서 빠집니다. `}
        {preview.completions > 0 && `이 요약에 연결된 완료 기록 ${preview.completions}건도 삭제됩니다. `}
        작업 폴더의 파일과 별도 검토 대화는 유지됩니다.</p>}
      {busy && !preview && <output>삭제할 대화를 확인하는 중…</output>}
      {error && <p role="alert">{error}</p>}
      <div className="session-operations">
        <button type="button" disabled={disabled || busy} onClick={() => void submit()}>
          {preview ? "영구 삭제 확인" : "삭제 대상 다시 확인"}
        </button>
        <button type="button" disabled={busy} onClick={cancel}>삭제 취소</button>
      </div>
    </ChatDialog>, document.body)}
  </>;
}
