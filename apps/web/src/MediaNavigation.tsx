import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { MediaJob, MediaKind } from "../../../packages/contracts/src/media.ts";
import type { StudioView } from "./MediaHistory.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

export type GalleryPositions = Partial<Record<MediaKind,{id:string;offset:number;top:number}>>;
export type GalleryNavigation = ReturnType<typeof useGalleryNavigation>;
type FocusTarget = "card" | "result" | "previous" | "next";

export function useGalleryNavigation(kind:MediaKind,visible:{job:MediaJob}[],view:StudioView,
  change:(patch:Partial<StudioView>)=>void,positions:{current:GalleryPositions}) {
  const {opened,selecting,comparing,pane} = view;
  const list = useRef<HTMLUListElement>(null);
  const result = useRef<HTMLElement>(null);
  const [clip,setClip] = useState("");
  const jump = useRef<FocusTarget | null>(null);
  const reveal = useRef(false);
  const index = visible.findIndex(row=>row.job.id===opened);
  const first = visible[0]?.job.id;

  function reset() {
    delete positions.current[kind];
    if (list.current) list.current.scrollTop = 0;
    setClip("");
  }
  // New jobs arrive at the front. Anchor the reader to a card, even if it changes grid rows.
  function remember() {
    const el = list.current;
    if (!el?.clientHeight) return;
    const top = el.getBoundingClientRect().top;
    const focused = document.activeElement?.closest("li");
    const bounds = focused?.parentElement===el && focused.getBoundingClientRect();
    const anchor = bounds && bounds.bottom>top && bounds.top<top+el.clientHeight
      ? focused : firstVisible(el,top);
    const id = anchor?.getAttribute("data-id");
    if (anchor && id) positions.current[kind] = {id,offset:anchor.getBoundingClientRect().top-top,top:el.scrollTop};
  }
  useLayoutEffect(()=>{
    const el = list.current;
    if (!first || !el?.clientHeight) return;
    const position = positions.current[kind];
    if (position) {
      const row = Array.from(el.children).find(item=>item.getAttribute("data-id")===position.id);
      el.scrollTop = row ? el.scrollTop+row.getBoundingClientRect().top-el.getBoundingClientRect().top-position.offset : position.top;
    }
  },[first,kind,positions]);
  // Focusing a visible gallery must not move a card between pointer down and click.
  useLayoutEffect(()=>{
    const el = list.current;
    if (!el?.clientHeight || pane!=="history" || !reveal.current) return;
    reveal.current = false;
    el.querySelector("li[aria-current=true]")?.scrollIntoView({block:"nearest"});
  },[pane]);

  function open(id:string,pair=false,target:FocusTarget="card") {
    setClip("");
    jump.current = target;
    change({opened:id,comparing:pair,pane:"result"});
  }
  useLayoutEffect(()=>{
    const target = jump.current;
    const panel = result.current;
    if (!target || !panel) return;
    jump.current = null;
    panel.scrollTop = 0;
    const card = list.current?.querySelector<HTMLButtonElement>("li[aria-current=true] .gallery-card");
    reveal.current = !comparing && !card?.clientHeight && target!=="card";
    if (!comparing && card?.clientHeight) card.scrollIntoView({block:"nearest"});
    if (target==="card" && card?.clientHeight && !comparing) card.focus({preventScroll:true});
    else {
      const control = panel.querySelector<HTMLButtonElement>(`[data-step="${target}"]:enabled`);
      (control ?? panel).focus({preventScroll:true});
    }
  });

  function step(from:number,delta:number,target:FocusTarget) {
    const row = visible[from+delta];
    if (from>=0 && row) open(row.job.id,false,target);
  }
  function keyDown(event:KeyboardEvent<HTMLElement>) {
    if (selecting || comparing || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      event.nativeEvent.isComposing || event.nativeEvent.keyCode===229 ||
      (event.key!=="ArrowLeft" && event.key!=="ArrowRight")) return;
    const el = event.target;
    if (!(el instanceof HTMLElement) || el.isContentEditable ||
      el.closest("textarea,input,select,video,[popover]")) return;
    const card = el.closest(".gallery-card");
    if (!card && !result.current?.contains(el)) return;
    const id = card?.closest("li")?.getAttribute("data-id");
    const from = card ? visible.findIndex(row=>row.job.id===id) : index;
    if (from<0) return;
    event.preventDefault();
    step(from,event.key==="ArrowRight" ? 1 : -1,card ? "card" : "result");
  }
  const pager = !opened || comparing || selecting || (index===0 && visible.length===1) ? null :
    <div className="gallery-pager" data-outside={index<0}>
      <button type="button" aria-label="이전 결과" title="이전 결과 (←)" data-step="previous" disabled={index<=0}
        onClick={()=>step(index,-1,"previous")}><WorkspaceIcon name="left" size={17}/></button>
      <small aria-live="polite">{index<0 ? "필터 밖" : `${index+1} / ${visible.length}`}</small>
      <button type="button" aria-label="다음 결과" title="다음 결과 (→)" data-step="next"
        disabled={index<0 || index>=visible.length-1} onClick={()=>step(index,1,"next")}>
        <WorkspaceIcon name="right" size={17}/>
      </button>
    </div>;
  return {list,result,open,reset,remember,keyDown,pager,clip,setClip};
}

// Cards in one grid row share a bottom edge. Avoid walking a long gallery on every scroll.
function firstVisible(list:HTMLUListElement,top:number) {
  let low = 0, high = list.children.length;
  while (low < high) {
    const mid = Math.floor((low+high)/2);
    const card = list.children[mid];
    if (card && card.getBoundingClientRect().bottom<=top) low = mid+1;
    else high = mid;
  }
  return list.children[low];
}
