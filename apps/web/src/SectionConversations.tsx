import { useId, useRef } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import type { Section } from "../../../packages/contracts/src/workspace.ts";

export function SectionConversations({ section, sessions, current, locked, changeSection, openSession }: {
  section: Section;
  sessions: Session[];
  current: Session | undefined;
  locked: boolean;
  changeSection: (id: string | null) => void;
  openSession: (session: Session) => void;
}) {
  const id = useId();
  const picker = useRef<HTMLDialogElement>(null);
  const chats = sessions.filter(chat => chat.sectionId === section.id && !chat.archived);
  const canLink = current && !current.sectionId;
  const canUnlink = current?.sectionId === section.id;
  return <>
    <button type="button" popoverTarget={id} aria-haspopup="dialog"
      disabled={!chats.length && (locked || !(canLink || canUnlink))}>
      섹션 대화 {chats.length}개
    </button>
    <dialog ref={picker} id={id} popover="auto" className="section-conversations" aria-label={`${section.name} 섹션 대화`}
      onToggle={event => {
        if (event.currentTarget.matches(":popover-open")) event.currentTarget.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
      }}>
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
          changeSection(canUnlink ? null : section.id);
        }}>
          {canUnlink ? "현재 대화의 섹션 연결 해제" : `현재 대화를 ‘${section.name}’ 섹션에 연결`}
        </button>
      )}
    </dialog>
  </>;
}
