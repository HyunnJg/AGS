import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";
import type { DirectoryNavigation, DirectoryPagePosition, MaterialLocation } from "./material-location.ts";

type Select = (id: string, directoryFile?: boolean) => number;
export type ChangeFolder = (path: string, offset: number) => void;

// Keep both scroll containers mounted when a narrow window shows only one of them.
export function MaterialSplit({ label, list, detail, previous, directory, tab }: {
  label: string;
  previous?: {selected: string; top: number} | undefined;
  directory?: DirectoryNavigation;
  tab?: MaterialLocation["tab"];
  list: (selected: string, select: Select, changeFolder: ChangeFolder) => ReactNode;
  detail: (id: string) => ReactNode;
}) {
  const restored = tab && directory?.restored?.tab === tab ? directory.restored : undefined;
  const [selected, setSelected] = useState(previous?.selected ?? restored?.selected ?? "");
  const [opened, setOpened] = useState(false);
  const [reading, setReading] = useState(false);
  const items = useRef<HTMLElement>(null);
  const reader = useRef<HTMLElement>(null);
  // A restored highlight is not permission to open the document.
  const content = opened && selected && detail(selected);
  const showing = content && reading ? selected : "";
  const wasReading = useRef(!!(previous || restored));
  const initial = useRef(previous ?? restored);
  const cursor = useRef<DirectoryPagePosition & { selected: string; top: number }>({
    path: restored?.path ?? "", offset: restored?.offset ?? 0,
    selected: restored?.selected ?? "", top: restored?.top ?? 0,
  });
  useLayoutEffect(() => {
    const split = items.current?.parentElement;
    return () => {
      // Hidden tabs stay mounted. Only the visible list or its narrow reader can save a place.
      if (!directory || !tab || !split?.checkVisibility()) return;
      // Search hits share the scroll container but have their own return path after attachment.
      const browsing = tab !== "search" || !split.querySelector("[data-search-results]");
      const place = cursor.current;
      directory.memory.current = browsing && (place.path || place.offset || place.selected || place.top)
        ? { scope:directory.scope, tab, ...place } : undefined;
    };
  }, [directory, tab]);
  useLayoutEffect(() => {
    if (showing && reader.current) {
      reader.current.focus({preventScroll:true});
    } else if (wasReading.current && items.current?.checkVisibility() && !items.current.contains(document.activeElement)) {
      if (initial.current) {
        items.current.scrollTop = initial.current.top;
        initial.current = undefined;
      }
      const target = items.current.querySelector<HTMLElement>('[aria-current="true"]') ?? items.current;
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"nearest"});
    }
    wasReading.current = !!showing;
  }, [showing]);
  return <div className="material-split" data-reading={showing ? true : undefined}>
    <section className="material-list" ref={items} aria-label={`${label} 목록`} tabIndex={-1}
      onScroll={event=>{
        if (directory && event.currentTarget.checkVisibility()) cursor.current.top = event.currentTarget.scrollTop;
      }}>
      {list(selected, (id, directoryFile) => {
        const top = items.current?.scrollTop ?? 0;
        cursor.current.selected = directoryFile ? id : "";
        cursor.current.top = top;
        setSelected(id);
        setOpened(!!id);
        setReading(!!id);
        return top;
      }, (path, offset) => {
        cursor.current = { path, offset, selected:"", top:0 };
      })}
    </section>
    <section className="material-detail" ref={reader} aria-label={`${label} 내용`} tabIndex={-1}>
      {content ? <>
        <button type="button" className="material-back" onClick={()=>setReading(false)}>
          <WorkspaceIcon name="left" size={16} />목록으로
        </button>
        <div className="material-reader" key={selected}>{content}</div>
      </> : <p className="material-empty">목록에서 {label} 항목을 선택하면 여기에 내용이 표시됩니다.</p>}
    </section>
  </div>;
}
