import { useEffect, useRef, useState, type FormEvent } from "react";
import { maxSessionTitle, validSessionTitle } from "../../../packages/contracts/src/sessions.ts";
import { api, TitleConflict } from "./api.ts";

export function ConversationTitle({ token, id, title, onTitle, close }: {
  token: string;
  id: string;
  title: string;
  onTitle: (title: string) => void;
  close: (restoreFocus: boolean) => void;
}) {
  const [previous, setPrevious] = useState(title);
  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  function finish() {
    // Saving can finish after the user has already resumed typing in the composer.
    close(!!input.current?.form?.contains(document.activeElement));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !validSessionTitle(draft)) return;
    input.current?.focus({preventScroll:true});
    setSaving(true);
    setError("");
    try {
      const res = await api(token, `/api/sessions/${id}/title`, "PUT", { title: draft, previous });
      onTitle((await res.json()).title);
      finish();
    } catch (e) {
      if (e instanceof TitleConflict) {
        onTitle(e.currentTitle);
        setPrevious(e.currentTitle);
      }
      setError(e instanceof Error ? e.message : "대화 이름을 저장하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="rename-conversation" onSubmit={save} onKeyDown={e => {
      if (saving || e.key !== "Escape" || e.nativeEvent.isComposing) return;
      e.preventDefault();
      finish();
    }}>
      <input ref={input} aria-label="대화 이름" value={draft} maxLength={maxSessionTitle} readOnly={saving}
        onChange={e => setDraft(e.target.value)} />
      <button type="submit" disabled={saving || !validSessionTitle(draft)}>저장</button>
      <button type="button" disabled={saving} onClick={finish}>취소</button>
      {error && <small role="alert">{error}</small>}
    </form>
  );
}
