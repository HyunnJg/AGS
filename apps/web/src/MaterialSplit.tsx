import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

// Keep both scroll containers mounted when a narrow window shows only one of them.
export function MaterialSplit({ label, list, detail, previous }: {
  label: string;
  previous?: {selected: string; top: number} | undefined;
  list: (selected: string, select: (id: string) => number) => ReactNode;
  detail: (id: string) => ReactNode;
}) {
  const [selected, setSelected] = useState(previous?.selected ?? "");
  const [reading, setReading] = useState(false);
  const items = useRef<HTMLElement>(null);
  const reader = useRef<HTMLElement>(null);
  const content = selected && detail(selected);
  const showing = content && reading ? selected : "";
  const wasReading = useRef(!!previous);
  const initial = useRef(previous);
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
    <section className="material-list" ref={items} aria-label={`${label} 목록`} tabIndex={-1}>
      {list(selected, id => {
        const top = items.current?.scrollTop ?? 0;
        setSelected(id);
        setReading(!!id);
        return top;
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
