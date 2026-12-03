import { type ReactNode, useLayoutEffect, useRef } from "react";

export function WorkspacePanel({ id, title, open, side, pages, actions, close, closeLabel, children }: {
  id: string;
  title: string;
  open: boolean;
  side: boolean;
  pages?: Partial<Record<"프로젝트 파일" | "첨부 자료" | "독립 검토" | "구간 요약", (() => void) | null | undefined>> | undefined;
  actions?: ReactNode;
  close: () => void;
  closeLabel: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    const media = window.matchMedia("(min-width: 1000px)");
    const layout = () => {
      if (el.open) el.close();
      if (side && media.matches) el.show();
      else el.showModal();
    };
    layout();
    media.addEventListener("change", layout);
    return () => {
      media.removeEventListener("change", layout);
      el.close();
    };
  }, [open, side]);

  return (
    <dialog id={id} ref={dialog} className="settings-center workspace-panel" aria-label={title}
      onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        close();
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.currentTarget.matches(":modal")
          && event.target instanceof Element && event.target.closest("dialog") === event.currentTarget) {
          event.preventDefault();
          close();
        }
      }}>
      <header>
        <h2>{title}</h2>
        <div className="workspace-actions">
          {actions}
          <button type="button" aria-label={closeLabel} onClick={close}>대화로 돌아가기</button>
        </div>
      </header>
      {pages && <fieldset aria-label="작업 패널 전환" className="panel-pages">
        {(["프로젝트 파일", "첨부 자료", "독립 검토", "구간 요약"] as const).map(label => pages[label] !== undefined && (
          <button type="button" key={label} aria-current={pages[label] ? undefined : "page"}
            onClick={pages[label] ?? undefined}>{label}</button>
        ))}
      </fieldset>}
      {children}
    </dialog>
  );
}
