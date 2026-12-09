import { useId, useRef } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";

import { ConversationTasks, type ConversationTask } from "./ConversationTasks.tsx";

export function SectionConversations({ section, label, chats, current, locked, changeSection, openSession, openFiles, runTask }: {
  section: string;
  label: string;
  runTask: (task: ConversationTask, opener: HTMLButtonElement) => void;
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
  const canLink = current && !current.sectionId;
  const canUnlink = current?.sectionId === section;
  return <>
    <button type="button" ref={trigger} className="project-actions" popoverTarget={id} aria-haspopup="dialog"
      aria-label={`${label} 섹션 관리`} title="섹션 관리">⋯</button>
    <dialog ref={picker} id={id} popover="auto" className="section-conversations" aria-label={`${label} 섹션 대화`}
      onToggle={event => {
        if (event.currentTarget.matches(":popover-open")) event.currentTarget.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
      }}>
      <button type="button" onClick={() => {
        picker.current?.hidePopover();
        if (trigger.current) openFiles(trigger.current);
      }}>섹션 파일 열기</button>
      {canUnlink && <ConversationTasks hasSection choose={task => {
        picker.current?.hidePopover();
        if (trigger.current) runTask(task, trigger.current);
      }} />}
      {!canUnlink && <p className="section-task-hint">{chats.length ? "이 섹션의 대화를 열면 폴더 읽기와 대화 작업을 사용할 수 있습니다." : "섹션 옆 ＋로 대화를 만들면 폴더 읽기와 대화 작업을 사용할 수 있습니다."}</p>}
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
    </dialog>
  </>;
}
