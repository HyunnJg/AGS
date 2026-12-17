import { type ReactNode, useLayoutEffect, useRef } from "react";

const panelPages = [
  ["프로젝트 파일", "파일"], ["지식 안내도", "지식"], ["첨부 자료", "첨부"],
  ["독립 검토", "독립 검토"], ["구간 요약", "요약"], ["인수인계 노트", "노트"],
] as const;

function SheetHandle({expanded, toggle}: {expanded: boolean; toggle: () => void}) {
  const drag = useRef<{pointer: number; y: number; height: number} | null>(null);
  const swiped = useRef(false);
  return <button type="button" className="sheet-handle"
    aria-label={expanded ? "작업 패널 반 화면으로" : "작업 패널 전체 화면으로"}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      const button = event.currentTarget;
      const sheet = button.closest("dialog");
      if (!sheet) return;
      swiped.current = false;
      drag.current = {pointer:event.pointerId, y:event.clientY, height:sheet.clientHeight};
      button.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (!start || start.pointer !== event.pointerId) return;
      const offset = start.y - event.clientY;
      if (Math.abs(offset) > 8) swiped.current = true;
      if (swiped.current) event.currentTarget.closest("dialog")?.style.setProperty("--sheet-drag-height", `${start.height + offset}px`);
    }}
    onPointerUp={event => {
      const start = drag.current;
      if (!start || start.pointer !== event.pointerId) return;
      const offset = start.y - event.clientY;
      if (Math.abs(offset) > 8) swiped.current = true;
      if ((expanded && offset < -32) || (!expanded && offset > 32)) toggle();
    }}
    onLostPointerCapture={event => {
      if (drag.current?.pointer !== event.pointerId) return;
      event.currentTarget.closest("dialog")?.style.removeProperty("--sheet-drag-height");
      drag.current = null;
    }}
    onClick={event => { if (!event.detail || !swiped.current) toggle(); }}>
    {expanded ? "반 화면으로" : "전체 화면으로"}
  </button>;
}

export function WorkspacePanel({ id, title, open, side, pages, referenceCount, toggleSide, close, children }: {
  id: string;
  title: string;
  open: boolean;
  side: boolean;
  pages?: Partial<Record<(typeof panelPages)[number][0], (() => void) | null | undefined>> | undefined;
  referenceCount: number | undefined;
  toggleSide: () => void;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    return () => el?.close();
  }, []);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (!open) { el.close(); return; }
    const media = window.matchMedia("(min-width: 1000px)");
    // Keep the editor or source dialog on top if the viewport changes while reading it.
    const nestedDialogs = new MutationObserver(() => layout());
    const layout = () => {
      const modal = !(side && media.matches);
      if (el.open && el.matches(":modal") === modal) {
        nestedDialogs.disconnect();
        return;
      }
      if (el.querySelector("dialog:modal") || document.querySelector(".command-palette:modal, .source-reader:modal, .records-center:modal, .conversation-options:modal, .web-workspace:modal, .project-materials:modal, .folder-start:modal, .installed-workspace:modal, .composition-dialog:modal, .skill-reader:modal, .skill-record-dialog:modal, .image-studio:modal")) {
        // These dialogs can open above the panel from outside its subtree.
        nestedDialogs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
        return;
      }
      nestedDialogs.disconnect();
      const focused = document.activeElement;
      const messages = window.matchMedia("(width < 768px)").matches
        ? el.closest(".layout")?.querySelector<HTMLElement>(".conversation:not([hidden]) .messages") : null;
      const atEnd = messages && messages.scrollHeight - messages.clientHeight - messages.scrollTop <= 2;
      if (el.open) el.close();
      if (modal) el.showModal();
      else el.show();
      if (messages && atEnd) messages.scrollTop = messages.scrollHeight;
      if (focused instanceof HTMLElement && el.contains(focused)) {
        const target = !modal && focused.closest(".panel-pages") ? el.querySelector("header h2") : focused;
        if (target instanceof HTMLElement) target.focus({preventScroll:true});
      }
    };
    layout();
    media.addEventListener("change", layout);
    return () => {
      nestedDialogs.disconnect();
      media.removeEventListener("change", layout);
    };
  }, [open, side]);

  return (
    <dialog id={id} ref={dialog} className="settings-center workspace-panel" aria-label={title} data-expanded={!side}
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
      <SheetHandle expanded={!side} toggle={toggleSide}/>
      <header>
        <h2 tabIndex={-1}>{title}</h2>
        <div className="workspace-actions">
          <button type="button" className="workspace-size" onClick={toggleSide}>
            {side ? "패널 확장" : "대화와 나란히 보기"}
          </button>
          <button type="button" onClick={close}>
            <span className="panel-close-label">패널 닫기</span>
            <span className="panel-return-label">대화로 돌아가기</span>
          </button>
        </div>
      </header>
      {pages && <fieldset aria-label="작업 패널 전환" className="panel-pages">
        {panelPages.map(([label, shortLabel]) => {
          if (pages[label] === undefined) return null;
          const count = label === "첨부 자료" ? referenceCount : undefined;
          return <button type="button" key={label} aria-label={label} title={label}
            aria-description={count === undefined ? undefined : `첨부 자료 ${count}개`}
            aria-current={pages[label] ? undefined : "page"} onClick={pages[label] ?? undefined}>
            {shortLabel}{count !== undefined && <span className="reference-count" aria-hidden="true">{count}</span>}
          </button>;
        })}
      </fieldset>}
      {children}
    </dialog>
  );
}
