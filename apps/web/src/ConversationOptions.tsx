import { useState } from "react";
import type { Session, Turn } from "../../../packages/contracts/src/sessions.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import { DeveloperExcerptShare } from "./DeveloperApiSettings.tsx";
import { ContextSettings } from "./ContextSettings.tsx";
import { ConversationExport } from "./ConversationExport.tsx";

export function ConversationOptions({ token, session, turns, draft, references, close }: {
  token: string;
  session: Session;
  turns: Turn[];
  draft: string;
  references: { refs: FileReference[]; error: string };
  close: () => void;
}) {
  const [page, setPage] = useState("컨텍스트 제어");
  const [issuing, setIssuing] = useState(false);
  return <ChatDialog pending={issuing} title="이 대화 설정" className="conversation-options" close={close}>
    <div className="settings-detail">
      <fieldset disabled={issuing} className="settings-tabs" aria-label="이 대화 설정 항목">
        {["컨텍스트 제어", "내보내기", "외부 앱 공유"].map(item => (
          <button key={item} type="button" aria-pressed={page === item} onClick={() => setPage(item)}>{item}</button>
        ))}
      </fieldset>
      <div hidden={page !== "컨텍스트 제어"}>
        <ContextSettings token={token} session={session} draft={draft} turns={turns} />
      </div>
      <div hidden={page !== "내보내기"}>
        <ConversationExport token={token} session={session} />
      </div>
      <div hidden={page !== "외부 앱 공유"}>
        <DeveloperExcerptShare token={token} session={session} references={references} busy={issuing} setBusy={setIssuing} />
      </div>
    </div>
  </ChatDialog>;
}
