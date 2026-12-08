import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChatDialog } from "./ChatDialog.tsx";

export function SourceReader({ title, heading = title, close, children }: {
  title: string; heading?: string; close: () => void; children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  function dismiss() {
    // Closing the native dialog while mounted restores focus in the underlying workspace or dialog.
    content.current?.closest("dialog")?.close();
    close();
  }
  return createPortal(
    <ChatDialog title={title} heading={heading} close={dismiss} className="source-reader">
      <div ref={content} className="reader-scroll"><div className="reader-body">{children}</div></div>
    </ChatDialog>,
    document.body,
  );
}
