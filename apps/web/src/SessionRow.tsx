import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { ConversationTitle } from "./ConversationTitle.tsx";
import { DeleteConversation } from "./DeleteConversation.tsx";

export function SessionRow({ token, session, running, update, trackRename, move, deleted, children }: {
  token: string;
  session: Session;
  running: boolean;
  update: (patch: Partial<Session>, leaving?: HTMLButtonElement) => void;
  trackRename: (id: string, title: string) => (restoreFocus: boolean) => void;
  move: () => void;
  deleted: (id: string) => void;
  children: ReactNode;
}) {
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [originalTitle, setOriginalTitle] = useState<string | null>(null);
  const restoreAfterEdit = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    if (originalTitle === null) return;
    // Release the search match even if changing the filter unmounts this row.
    const finish = trackRename(session.id, originalTitle);
    return () => {
      finish(restoreAfterEdit.current);
      restoreAfterEdit.current = false;
    };
  }, [originalTitle, session.id, trackRename]);

  useLayoutEffect(() => {
    const panel = menu.current;
    const button = trigger.current;
    if (!open || !panel || !button) return;
    function position() {
      if (!panel || !button) return;
      const anchor = button.getBoundingClientRect();
      const list = button.closest("nav")?.getBoundingClientRect();
      if (list && (anchor.right <= list.left || anchor.left >= list.right || anchor.bottom <= list.top || anchor.top >= list.bottom)) {
        panel.hidePopover();
        return;
      }
      const width = document.documentElement.clientWidth;
      const height = document.documentElement.clientHeight;
      const left = Math.min(width - panel.offsetWidth - 4, anchor.right - panel.offsetWidth);
      const below = anchor.bottom + 4;
      const top = below + panel.offsetHeight <= height - 4 ? below : anchor.top - panel.offsetHeight - 4;
      panel.style.left = `${Math.max(4, left)}px`;
      panel.style.top = `${Math.max(4, top)}px`;
    }
    position();
    // The popover can receive focus before its asynchronous toggle event arrives.
    if (!panel.contains(document.activeElement)) {
      panel.querySelector<HTMLButtonElement>('[role="menuitem"]:enabled')?.focus({preventScroll:true});
    }
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    observer.observe(button);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [open]);

  function closeMenu() {
    menu.current?.hidePopover();
    trigger.current?.focus({preventScroll:true});
  }
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") e.preventDefault();
      closeMenu();
      return;
    }
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled'));
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    switch (e.key) {
      case "ArrowDown": next = index + 1; break;
      case "ArrowUp": next = index - 1; break;
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      default: return;
    }
    e.preventDefault();
    items[(next + items.length) % items.length]?.focus();
  }

  function applyArchive(archived: boolean) {
    const button = trigger.current;
    const ownsFocus = button && (button === document.activeElement || menu.current?.contains(document.activeElement));
    update({ archived }, ownsFocus && archived !== Boolean(session.archived) ? button : undefined);
  }

  async function archive() {
    // Keep the pending menu item focusable so a failed request can be retried in place.
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const archived = !session.archived;
      await api(token, `/api/sessions/${session.id}/archive`, "PUT", { archived });
      applyArchive(archived);
    } catch (e) {
      setError(e instanceof Error ? e.message : "보관 상태를 변경하지 못했습니다.");
      try {
        const data = await (await api(token, `/api/sessions/${session.id}`)).json();
        applyArchive(data.session.archived);
      } catch { /* Preserve the original error if the session cannot be refreshed. */ }
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="session-row">
      {originalTitle !== null ? <ConversationTitle token={token} id={session.id} title={originalTitle}
        onTitle={title => update({title})} close={restore => {
          restoreAfterEdit.current = restore;
          setOriginalTitle(null);
        }} /> : children}
      <button id={`manage-session-${session.id}`} ref={trigger} hidden={originalTitle !== null} type="button" className="manage-session" aria-label="대화 관리"
        title={`${session.title} 관리`} aria-description={session.title} aria-haspopup="menu"
        popoverTarget={menuId} aria-expanded={open}
        onKeyDown={e => {
          if (e.key === "ArrowDown") { e.preventDefault(); menu.current?.showPopover(); }
        }}>⋯</button>
      <div id={menuId} ref={menu} popover="auto" role="menu" aria-label="대화 관리" className="session-menu"
        onToggle={e => setOpen(e.currentTarget.matches(":popover-open"))} onKeyDown={navigate}>
        <button type="button" role="menuitem" tabIndex={-1} disabled={saving} onClick={() => {
          closeMenu();
          setOriginalTitle(session.title);
        }}>이름 변경</button>
        <button type="button" role="menuitem" tabIndex={-1} aria-haspopup="dialog" disabled={running || saving}
          onClick={() => { closeMenu(); move(); }}>섹션으로 이동…</button>
        <button type="button" role="menuitem" tabIndex={-1} disabled={running} aria-disabled={saving || undefined}
          onClick={() => void archive()}>
          {session.archived ? "보관함에서 복원" : "대화 보관"}
        </button>
        <DeleteConversation token={token} id={session.id} disabled={running || saving} closeMenu={closeMenu}
          onDeleted={deleted} onRestored={() => update({ archived: false })} />
        {error && <small role="alert">{error}</small>}
      </div>
    </div>
  );
}
