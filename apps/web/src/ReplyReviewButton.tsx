import { useRef } from "react";

function selectedReply(button: HTMLButtonElement) {
  const reply = button.closest("article")?.querySelector(".reply");
  const selection = window.getSelection();
  if (!reply || !selection || selection.isCollapsed ||
      !reply.contains(selection.anchorNode) || !reply.contains(selection.focusNode)) return "";
  return selection.toString().trim();
}

export function ReplyReviewButton({ open }: { open: (excerpt: string, opener: HTMLButtonElement) => void }) {
  const pointerSelection = useRef("");
  return <button type="button" className="reply-review-button" aria-haspopup="dialog"
    onPointerDown={event => { pointerSelection.current = selectedReply(event.currentTarget); }}
    onPointerCancel={() => { pointerSelection.current = ""; }}
    onClick={event => {
      const excerpt = (event.detail > 0 && pointerSelection.current) || selectedReply(event.currentTarget);
      pointerSelection.current = "";
      open(excerpt, event.currentTarget);
    }}>문장 검토</button>;
}
