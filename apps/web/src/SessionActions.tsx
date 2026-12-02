import { useState } from "react";
import type { Session } from "../../../packages/contracts/src/sessions.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { ConversationTitle } from "./ConversationTitle.tsx";
import { DeleteConversation } from "./DeleteConversation.tsx";

export function SessionActions({
  token,
  session,
  close,
  running,
  update,
  deleted,
}: {
  token: string;
  session: Session;
  close: () => void;
  running: boolean;
  update: (patch: Partial<Session>) => void;
  deleted: (id: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function archive() {
    setSaving(true);
    try {
      const archived = !session.archived;
      await api(token, `/api/sessions/${session.id}/archive`, "PUT", { archived });
      update({ archived });
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "보관 상태를 변경하지 못했습니다.");
      try {
        const data = await (await api(token, `/api/sessions/${session.id}`)).json();
        update({ archived: data.session.archived });
      } catch {
        /* Keep the original failure visible. */
      }
    } finally {
      setSaving(false);
    }
  }
  return (
    <ChatDialog title="대화 관리" close={close} pending={saving}>
      <ConversationTitle
        token={token}
        id={session.id}
        title={session.title}
        onTitle={(title) => update({ title })}
      />
      <div className="session-operations">
        <button type="button" disabled={running || saving} onClick={() => void archive()}>
          {session.archived ? "보관함에서 복원" : "대화 보관"}
        </button>
        <DeleteConversation
          token={token}
          id={session.id}
          disabled={running || saving}
          onDeleted={deleted}
          onRestored={() => update({ archived: false })}
        />
      </div>
      {error && <p role="alert">{error}</p>}
    </ChatDialog>
  );
}
