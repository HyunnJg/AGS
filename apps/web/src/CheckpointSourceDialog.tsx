import { useEffect, useState } from "react";
import type { CheckpointSource } from "../../../packages/contracts/src/checkpoints.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";

export function CheckpointSourceDialog({ token, sessionId, version, close }: {
  token: string; sessionId: string; version: string; close: () => void;
}) {
  const [source, setSource] = useState<CheckpointSource>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api(token, `/api/sessions/${sessionId}/checkpoint-source/${version}`, "GET", undefined, controller.signal)
      .then(response => response.json())
      .then(data => { if (!controller.signal.aborted) setSource(data); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [token, sessionId, version]);
  return <ChatDialog title="요약의 원본 대화" close={close}>
    {error && <p role="alert">{error}</p>}
    {!source && !error && <output>원본 대화를 읽는 중…</output>}
    {source?.turns.map((turn, i) => <section key={turn.id}>
      <h3>출처 [{i + 1}]</h3>
      <strong>질문</strong><pre>{turn.message}</pre>
      <strong>답변</strong><pre>{turn.reply}</pre>
    </section>)}
  </ChatDialog>;
}
