import { useId, useRef } from "react";

export function ConversationTasks({ hasSection, panelId, open, attachFile }: {
  hasSection: boolean; panelId: string;
  attachFile: (opener: HTMLButtonElement) => void;
  open: (task: "review" | "checkpoint", opener: HTMLButtonElement) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const choices = useRef<HTMLDialogElement>(null);
  function choose(task: "review" | "checkpoint") {
    choices.current?.hidePopover();
    if (!trigger.current) return;
    open(task, trigger.current);
    requestAnimationFrame(() => {
      document.getElementById(panelId)?.querySelector<HTMLButtonElement>('[aria-current="page"]')?.focus({preventScroll:true});
    });
  }
  return <>
    <button type="button" ref={trigger} aria-label="대화 작업" aria-haspopup="dialog" popoverTarget={id}>작업 ⋯</button>
    <dialog ref={choices} id={id} popover="auto" className="conversation-tasks" aria-label="대화 작업"
      onToggle={e => {
        if (e.currentTarget.matches(":popover-open")) e.currentTarget.querySelector("button")?.focus({preventScroll:true});
      }}>
      <button type="button" aria-controls={panelId} aria-haspopup="dialog" onClick={() => choose("review")}>독립 검토</button>
      {hasSection && <button type="button" aria-controls={panelId} aria-haspopup="dialog" onClick={() => choose("checkpoint")}>구간 요약</button>}
      <button type="button" aria-haspopup="dialog" onClick={() => {
        choices.current?.hidePopover();
        if (trigger.current) attachFile(trigger.current);
      }}>파일 줄 첨부</button>
    </dialog>
  </>;
}
