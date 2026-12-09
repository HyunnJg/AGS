import { useId, useRef } from "react";

const actions = { folder: "폴더 연결", section: "섹션 추가", presets: "작업 템플릿", files: "프로젝트 파일 열기" } as const;
export type ProjectAction = keyof typeof actions;

export function ProjectActions({ name, open }: {
  name: string;
  open: (action: ProjectAction, opener: HTMLButtonElement) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDialogElement>(null);
  return <>
    <button type="button" ref={trigger} className="project-actions" aria-label={`${name} 프로젝트 관리`}
      title="프로젝트 관리" aria-haspopup="dialog" popoverTarget={id}>⋯</button>
    <dialog ref={menu} id={id} popover="auto" className="sidebar-action-menu" aria-label={`${name} 프로젝트 관리`}
      onToggle={e => {
        if (e.currentTarget.matches(":popover-open")) e.currentTarget.querySelector("button")?.focus({preventScroll:true});
      }}>
      {(Object.keys(actions) as ProjectAction[]).map(action =>
        <button type="button" key={action} onClick={() => {
          menu.current?.hidePopover();
          if (trigger.current) open(action, trigger.current);
        }}>{actions[action]}</button>)}
    </dialog>
  </>;
}
