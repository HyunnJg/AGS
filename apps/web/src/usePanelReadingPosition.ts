import { useLayoutEffect, useRef } from "react";

type ReadingPage = "references" | "handoff";
type Position = { item: string; fraction: number; revision: number };
const keyFor = (session: string, page: ReadingPage) => `ags-reading:${session}:${page}`;
// Scroll events update memory. Write to browser storage only when scrolling or reading ends.
const pending = new Map<string, Position | null>();

function flush(key: string) {
  if (!pending.has(key)) return;
  const position = pending.get(key);
  try {
    if (position) sessionStorage.setItem(key, JSON.stringify(position));
    else sessionStorage.removeItem(key);
  } catch { /* Reading the list does not require browser storage. */ }
  pending.delete(key);
}

function read(key: string, revision: number): Position | null {
  try {
    const p = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (p?.revision === revision && typeof p.item === "string" && Number.isFinite(p.fraction)
      && p.fraction >= 0 && p.fraction <= 1) return p;
    if (p !== null) sessionStorage.removeItem(key);
  } catch { /* Ignore unavailable storage and obsolete records. */ }
  return null;
}

export function forgetReadingPositions(session: string) {
  for (const page of ["references", "handoff"] as const) {
    const key = keyFor(session, page);
    pending.set(key, null);
    flush(key);
  }
}

export function usePanelReadingPosition<T extends HTMLElement>(
  session: string, page: ReadingPage, ready: boolean, revision = 0,
) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const list = ref.current;
    if (!ready || !list) return;
    const key = keyFor(session, page);
    const rows = () => list.querySelectorAll<HTMLElement>("[data-reading-item]");
    function capture() {
      if (!list || !list.clientHeight) return;
      const top = list.getBoundingClientRect().top;
      let position: Position | null = null;
      if (list.scrollTop > 0) {
        const items = rows();
        for (const row of items) {
          const item = row.dataset.readingItem;
          const box = row.getBoundingClientRect();
          if (!item || !box.height || (box.bottom <= top && row !== items[items.length - 1])) continue;
          const fraction = Math.max(0, Math.min(1, (top - box.top) / box.height));
          position = { item, fraction, revision };
          break;
        }
      }
      pending.set(key, position);
    }
    const save = () => flush(key);
    const leavingPage = () => { capture(); save(); };
    // The enclosing dialog is shown by its parent's layout effect after the list mounts.
    const frame = requestAnimationFrame(() => {
      const position = read(key, revision);
      if (position) {
        const row = Array.from(rows()).find(item => item.dataset.readingItem === position.item);
        if (row) {
          const box = row.getBoundingClientRect();
          list.scrollTop += box.top - list.getBoundingClientRect().top + box.height * position.fraction;
        } else {
          pending.set(key, null);
          save();
        }
      }
      list.addEventListener("scroll", capture, { passive: true });
      list.addEventListener("scrollend", save);
      window.addEventListener("pagehide", leavingPage);
    });
    return () => {
      cancelAnimationFrame(frame);
      list.removeEventListener("scroll", capture);
      list.removeEventListener("scrollend", save);
      window.removeEventListener("pagehide", leavingPage);
      save();
    };
  }, [session, page, ready, revision]);
  return ref;
}
