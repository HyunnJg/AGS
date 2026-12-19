import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { api, TitleConflict } from "./api.ts";

function RenameSection({ token, project, section, name, renamed, close }: {
  token: string; project: string; section: string; name: string;
  renamed: (name: string) => void; close: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [previous, setPrevious] = useState(name);
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const canSave = !saving && !!draft.trim() && draft.trim() !== previous;
  useEffect(() => { if (!saving) input.current?.select(); }, [saving]);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      const response = await api(token, `/api/projects/${project}/sections/${section}/name`, "PUT", {previous, name:draft});
      renamed((await response.json()).name);
      if (input.current) close();
    } catch (e) {
      if (e instanceof TitleConflict) {
        renamed(e.currentTitle);
        setPrevious(e.currentTitle);
      }
      setError(e instanceof Error ? e.message : "섹션 이름을 저장하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }
  return <form onSubmit={save}>
    <label>섹션 이름
      <input ref={input} value={draft} maxLength={100} disabled={saving} onChange={e => setDraft(e.target.value)} />
    </label>
    {error && <small role="alert">{error}</small>}
    <div>
      <button type="button" disabled={saving} onClick={close}>취소</button>
      <button type="submit" className="primary" disabled={!canSave}>저장</button>
    </div>
  </form>;
}

export function SectionConversations({ token, project, section, name, renamed, label, chats, current, locked, changeSection, openSession, openFiles }: {
  token: string;
  project: string;
  name: string;
  renamed: (name: string) => void;
  section: string;
  label: string;
  openFiles: (opener: HTMLButtonElement) => void;
  chats: Session[];
  current: Session | undefined;
  locked: boolean;
  changeSection: (id: string | null) => void;
  openSession: (session: Session) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState(false);
  const canLink = current && !current.sectionId;
  const canUnlink = current?.sectionId === section;
  return <>
    <button type="button" ref={trigger} className="project-actions" popoverTarget={id} aria-haspopup="dialog"
      aria-label={`${label} 섹션 관리`} title="섹션 관리 · 이름 변경, 파일 열기">⋯</button>
    <dialog ref={picker} id={id} popover="auto" className="section-conversations" aria-label={`${label} 섹션 대화`}
      onToggle={event => {
        if (event.currentTarget.matches(":popover-open")) event.currentTarget.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
        else setEditing(false);
      }}>
      {editing ? <RenameSection token={token} project={project} section={section} name={name} renamed={renamed}
        close={() => { picker.current?.hidePopover(); trigger.current?.focus({preventScroll:true}); }} /> : <>
        <button type="button" onClick={() => {
          picker.current?.hidePopover();
          if (trigger.current) openFiles(trigger.current);
        }}>섹션 파일 열기</button>
        <button type="button" onClick={() => setEditing(true)}>섹션 이름 변경</button>
        {chats.length > 0 && <ul>
          {chats.map(chat => <li key={chat.id}>
            <button type="button" aria-current={chat.id === current?.id ? "true" : undefined}
              onClick={() => {
                picker.current?.hidePopover();
                openSession(chat);
              }}>
              {chat.title}
            </button>
          </li>)}
        </ul>}
        {(canLink || canUnlink) && (
          <button type="button" disabled={locked} onClick={() => {
            picker.current?.hidePopover();
            changeSection(canUnlink ? null : section);
          }}>
            {canUnlink ? "현재 대화의 섹션 연결 해제" : "현재 대화를 이 섹션에 연결"}
          </button>
        )}
      </>}
    </dialog>
  </>;
}
