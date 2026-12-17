import { useEffect, useState } from "react";
import type { CheckpointSource } from "../../../packages/contracts/src/checkpoints.ts";
import { api } from "./api.ts";
import { ApprovedSummary } from "./ApprovedSummary.tsx";
import { SourceReader } from "./SourceReader.tsx";

export function CheckpointSourceDialog({ token, sessionId, version, close, showSummary }: {
  token: string; sessionId: string; version: string; close: () => void;
  showSummary?: boolean;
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
  return <SourceReader title="요약의 원본 대화" close={close}>
    {error && <p role="alert">{error}</p>}
    {!source && !error && <output>원본 대화를 읽는 중…</output>}
    {showSummary && source && <section className="reader-turn">
      <h3>승인한 구간 요약</h3>
      <ApprovedSummary text={source.summary} />
    </section>}
    {source?.turns.map((turn, i) => <section key={turn.id} className="reader-turn">
      <h3>대화 {i + 1}</h3>
      <div className="reader-question"><h4>질문</h4><pre>{turn.message}</pre></div>
      <div className="reader-answer"><h4>답변</h4><pre>{turn.reply}</pre></div>
    </section>)}
  </SourceReader>;
}
