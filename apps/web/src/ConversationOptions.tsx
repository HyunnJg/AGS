import { type ReactNode, useState } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { ContextSettings } from "./ContextSettings.tsx";
import { ConversationExport } from "./ConversationExport.tsx";

export function ConversationOptions({ token, session, draft, models, close }: {
  token: string;
  session: Session;
  draft: string;
  models: ReactNode;
  close: () => void;
}) {
  const [page, setPage] = useState("컨텍스트 제어");
  return <ChatDialog title="이 대화" className="conversation-options" close={close}>
    <div className="settings-detail">
      <fieldset className="settings-tabs" aria-label="이 대화 항목">
        {["컨텍스트 제어", "대화 모델", "내보내기"].map(item => (
          <button key={item} type="button" aria-pressed={page === item} onClick={() => setPage(item)}>{item}</button>
        ))}
      </fieldset>
      <div hidden={page !== "컨텍스트 제어"}>
        <ContextSettings token={token} session={session} draft={draft} />
      </div>
      {page === "대화 모델" && models}
      <div hidden={page !== "내보내기"}>
        <ConversationExport token={token} session={session} />
      </div>
    </div>
  </ChatDialog>;
}
