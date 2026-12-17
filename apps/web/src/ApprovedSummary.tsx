import { useState } from "react";
import { renderReplyMarkdown } from "./MarkdownReply.tsx";

export function ApprovedSummary({ text, preview }: { text: string; preview?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = preview && text.length > 240;
  // Parse the entire approved text so a preview never splits a Markdown token.
  return <>
    <div className="markdown-reply approved-summary" data-compact={collapsible && !expanded}>
      {renderReplyMarkdown(text) ?? <p className="resume-text">{text}</p>}
    </div>
    {collapsible && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? "요약 접기" : "요약 전체 보기"}
    </button>}
  </>;
}
