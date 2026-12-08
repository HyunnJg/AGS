import { type ReactNode, useLayoutEffect, useRef } from "react";

const panelPages = ["프로젝트 파일", "지식 안내도", "첨부 자료", "독립 검토", "구간 요약", "인수인계 노트"] as const;

export function WorkspacePanel({ id, title, open, side, pages, toggleSide, close, closeLabel, children }: {
  id: string;
  title: string;
  open: boolean;
  side: boolean;
  pages?: Partial<Record<(typeof panelPages)[number], (() => void) | null | undefined>> | undefined;
  toggleSide: () => void;
  close: () => void;
  closeLabel: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    const media = window.matchMedia("(min-width: 1000px)");
    // Keep the editor or source dialog on top if the viewport changes while reading it.
    const nestedDialogs = new MutationObserver(() => layout());
    const layout = () => {
      const modal = !(side && media.matches);
      if (el.open && el.matches(":modal") === modal) {
        nestedDialogs.disconnect();
        return;
      }
      if (el.querySelector("dialog:modal") || document.querySelector(".source-reader:modal")) {
        // The source reader lives in a body portal, outside the panel's DOM subtree.
        nestedDialogs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
        return;
      }
      nestedDialogs.disconnect();
      const focused = document.activeElement;
      if (el.open) el.close();
      if (modal) el.showModal();
      else el.show();
      if (focused instanceof HTMLElement && el.contains(focused)) focused.focus({ preventScroll: true });
    };
    layout();
    media.addEventListener("change", layout);
    return () => {
      nestedDialogs.disconnect();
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
          <button type="button" className="workspace-size" onClick={toggleSide}>
            {side ? "넓게 보기" : "대화와 나란히 보기"}
          </button>
          <button type="button" aria-label={closeLabel} onClick={close}>대화로 돌아가기</button>
        </div>
      </header>
      {pages && <fieldset aria-label="작업 패널 전환" className="panel-pages">
        {panelPages.map(label => pages[label] !== undefined && (
          <button type="button" key={label} aria-current={pages[label] ? undefined : "page"}
            onClick={pages[label] ?? undefined}>{label}</button>
        ))}
      </fieldset>}
      {children}
    </dialog>
  );
}
