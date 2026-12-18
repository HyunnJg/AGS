import { useId, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import type { LocalExtension } from "../../../packages/contracts/src/extensions.ts";
import { CopyText } from "./CopyText.tsx";
import { WorkspaceIcon } from "./WorkspaceIcon.tsx";

type ExcerptAction = (excerpt: string, opener: HTMLButtonElement) => void;
export type ReplyDialog = {kind:"speech"} | {kind:"media"; excerpt:string} | {kind:"extension"; activation:string};
export type ReplyTools = {
  review: ExcerptAction;
  open: (dialog:ReplyDialog, opener:HTMLButtonElement) => void;
  extensions: LocalExtension[];
};

function selectedReply(button: HTMLButtonElement) {
  const reply = button.closest("article")?.querySelector(".reply");
  const selection = window.getSelection();
  if (!reply || !selection || selection.isCollapsed ||
      !reply.contains(selection.anchorNode) || !reply.contains(selection.focusNode)) return "";
  return selection.toString().trim();
}

// Pointer focus can collapse the selection before click. Keyboard activation uses the live selection.
function useExcerpt(open: ExcerptAction) {
  const pointerSelection = useRef("");
  return {
    onPointerDown(event: PointerEvent<HTMLButtonElement>) { pointerSelection.current = selectedReply(event.currentTarget); },
    onPointerCancel() { pointerSelection.current = ""; },
    onClick(event: MouseEvent<HTMLButtonElement>) {
      const excerpt = (event.detail > 0 && pointerSelection.current) || selectedReply(event.currentTarget);
      pointerSelection.current = "";
      open(excerpt, event.currentTarget);
    },
  };
}

export function ReplyActions({copy,tools,display}: {
  copy: string;
  tools: ReplyTools | undefined;
  display?: {label:string; toggle:()=>void} | undefined;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const selection = useRef("");
  const review = useExcerpt((text,button)=>tools?.review(text,button));
  const capture = useExcerpt(text=>{ selection.current = text; });

  function close(dialog?: ReplyDialog) {
    const button = trigger.current;
    selection.current = "";
    menu.current?.hidePopover();
    button?.focus({preventScroll:true});
    if (button && dialog) tools?.open(dialog,button);
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      close();
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll("button"));
    const index = items.findIndex(item=>item === document.activeElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = index+1; break;
      case "ArrowUp": next = index-1; break;
      case "Home": next = 0; break;
      case "End": next = items.length-1; break;
      default: return;
    }
    event.preventDefault();
    items[(next+items.length)%items.length]?.focus();
  }
  if (!copy && !tools && !display) return null;
  return <div className="reply-actions">
    {copy && <CopyText label="답변 복사" key={display?.label} text={copy}/>}
    {tools && <button type="button" aria-haspopup="dialog" {...review}>
      <WorkspaceIcon name="review" size={16}/>문장 독립 검토
    </button>}
    {(tools || display) && <>
      <button type="button" className="reply-more" ref={trigger} popoverTarget={id} aria-haspopup="menu"
        aria-label="답변 더보기" title="답변 더보기" {...capture}>
        <WorkspaceIcon name="more" size={19}/>
      </button>
      <div id={id} ref={menu} popover="auto" role="menu" className="reply-menu" aria-label="답변 더보기"
        onKeyDown={navigate} onBeforeToggle={event=>{
          // Native popover focus runs synchronously. Waiting for toggle can lose the first arrow key.
          const first = event.currentTarget.querySelector("button");
          if (first) first.autofocus = event.newState === "open";
          if (event.newState === "closed") selection.current = "";
        }}>
        {tools && <>
          <button type="button" role="menuitem" tabIndex={-1} aria-haspopup="dialog"
            onClick={()=>close({kind:"speech"})}>
            <WorkspaceIcon name="speaker" size={17}/>답변 읽어주기
          </button>
          <button type="button" role="menuitem" tabIndex={-1} aria-haspopup="dialog"
            onClick={()=>close({kind:"media",excerpt:selection.current})}>
            <WorkspaceIcon name="image" size={17}/>미디어 제작
          </button>
        </>}
        {display && <button type="button" role="menuitem" tabIndex={-1} onClick={()=>{ close(); display.toggle(); }}>
          <WorkspaceIcon name="raw" size={17}/>{display.label}
        </button>}
        {tools?.extensions.map(item=>
          <button key={item.id} type="button" role="menuitem" tabIndex={-1} aria-haspopup="dialog"
            onClick={()=>{ if (item.activation) close({kind:"extension",activation:item.activation}); }}>
            <WorkspaceIcon name="plugins" size={17}/>{item.name}
          </button>)}
      </div>
    </>}
  </div>;
}
