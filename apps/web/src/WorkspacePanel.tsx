import { type ReactNode, useLayoutEffect, useRef } from "react";

export function WorkspacePanel({ id, title, open, side, actions, close, closeLabel, children }: {
  id: string;
  title: string;
  open: boolean;
  side: boolean;
  actions: ReactNode;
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
      onCancel={event => { event.preventDefault(); close(); }}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.currentTarget.matches(":modal")) {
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
      {children}
    </dialog>
  );
}
