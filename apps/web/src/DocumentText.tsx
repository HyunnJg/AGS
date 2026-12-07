import { Fragment, useLayoutEffect, useRef } from "react";
import type { FilePage } from "../../../packages/contracts/src/workspace.ts";

type Position = { document: string; version: string; start: number; top: number; left: number };
export type DocumentLocation = { key: string; document: string };
const keyFor = (session: string, knowledge: boolean) => `ags-document:${session}:${knowledge ? "knowledge" : "files"}`;
const pending = new Map<string, Position>();

function flush(key: string) {
  const position = pending.get(key);
  if (!position) return;
  try { sessionStorage.setItem(key, JSON.stringify(position)); } catch { /* Storage is optional. */ }
  pending.delete(key);
}

export async function documentLocation(session: string | undefined, knowledge: boolean, identity: string[]) {
  if (!session || !crypto.subtle) return;
  const bytes = new TextEncoder().encode(JSON.stringify(identity));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return { key: keyFor(session, knowledge), document: Array.from(hash, n => n.toString(16).padStart(2, "0")).join("") };
}

export function readDocumentPosition(location?: DocumentLocation) {
  if (!location) return;
  try {
    const p = pending.get(location.key) ?? JSON.parse(sessionStorage.getItem(location.key) ?? "null");
    if (p?.document === location.document && typeof p.version === "string" && Number.isSafeInteger(p.start)
      && p.start >= 1 && Number.isFinite(p.top) && p.top >= 0 && Number.isFinite(p.left) && p.left >= 0) return p as Position;
  } catch { /* Reading also works without browser storage. */ }
}

export function forgetDocumentPositions(session: string) {
  for (const guide of [false, true]) {
    const key = keyFor(session, guide);
    pending.delete(key);
    try { sessionStorage.removeItem(key); } catch { /* Browser storage is optional. */ }
  }
}

export type DocumentReading = { location: DocumentLocation | undefined; position: Position | undefined; rememberStart: boolean };
type LineSelection = { start: number; end: number; disabled: boolean; choose: (line: number, extend: boolean) => void };

export function DocumentText({ file, location, position, rememberStart, selection }: DocumentReading & {
  file: FilePage; selection?: LineSelection;
}) {
  const ref = useRef<HTMLPreElement>(null);
  // The parent mounts a fresh preview for each navigation. Refetches of the same page keep its live scroll.
  const initial = useRef({ location, position, rememberStart });
  useLayoutEffect(() => {
    const el = ref.current;
    const { location, position, rememberStart } = initial.current;
    if (!el || !location) return;
    const current: Position = { document: location.document, version: file.version, start: file.start,
      top: position?.top ?? 0, left: position?.left ?? 0 };
    const save = () => flush(location.key);
    const restore = () => {
      if (!el.clientHeight) return;
      el.scrollTop = current.top;
      el.scrollLeft = current.left;
      observer.disconnect();
    };
    const observer = new ResizeObserver(restore);
    observer.observe(el);
    restore();
    if (rememberStart) pending.set(location.key, current);
    const capture = () => {
      if (!el.clientHeight) return;
      current.top = el.scrollTop;
      current.left = el.scrollLeft;
      pending.set(location.key, current);
    };
    el.addEventListener("scroll", capture, { passive: true });
    el.addEventListener("scrollend", save);
    window.addEventListener("pagehide", save);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", capture);
      el.removeEventListener("scrollend", save);
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [file.start, file.version]);
  if (!selection) return <pre ref={ref}>{file.text}</pre>;
  const tabLine = selection.start >= file.start && selection.start <= file.end ? selection.start : file.start;
  return <pre ref={ref}>{file.text.split("\n").map((text, index) => {
    const line = file.start + index;
    const selected = line >= selection.start && line <= selection.end;
    return <Fragment key={line}>{index > 0 && "\n"}<span className="document-line" data-selected={selected}>
      <button type="button" data-line={line} aria-label={`${line}줄 선택`} aria-pressed={selected}
        tabIndex={line === tabLine ? 0 : -1} disabled={selection.disabled}
        onClick={event => selection.choose(line, event.shiftKey)}
        onKeyDown={event => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const next = line + (event.key === "ArrowDown" ? 1 : -1);
          const button = ref.current?.querySelector<HTMLButtonElement>(`button[data-line="${next}"]`);
          if (button) {
            button.focus();
            selection.choose(next, event.shiftKey);
          }
        }} />{text}
    </span></Fragment>;
  })}</pre>;
}
