import { type ReactNode, useState } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import type { FileReference } from "../../../packages/contracts/src/workspace.ts";
import { DeveloperExcerptShare } from "./DeveloperApiSettings.tsx";
import { ContextSettings } from "./ContextSettings.tsx";
import { ConversationExport } from "./ConversationExport.tsx";

export function ConversationOptions({ token, session, draft, models, references, tasks, close }: {
  token: string;
  session: Session;
  draft: string;
  models: ReactNode;
  tasks: ReactNode;
  references: { refs: FileReference[]; error: string };
  close: () => void;
}) {
  const [page, setPage] = useState("컨텍스트 제어");
  const [issuing, setIssuing] = useState(false);
  return <ChatDialog pending={issuing} title="섹션 설정" className="conversation-options" close={close}>
    <div className="settings-detail">
      <fieldset className="conversation-task-options" disabled={issuing}><legend>현재 대화 작업</legend>{tasks}</fieldset>
      <fieldset disabled={issuing} className="settings-tabs" aria-label="섹션 설정 항목">
        {["컨텍스트 제어", "대화 모델", "내보내기", "외부 앱 공유"].map(item => (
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
      <div hidden={page !== "외부 앱 공유"}>
        <DeveloperExcerptShare token={token} session={session} references={references} busy={issuing} setBusy={setIssuing} />
      </div>
    </div>
  </ChatDialog>;
}
