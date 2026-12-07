import { useLayoutEffect, useRef, useState } from "react";
import type { LocalExtension } from "../../../packages/contracts/src/extensions.ts";
import { api } from "./api.ts";

export function WorkspaceDraftAction({token, path, answer, destination, append}: {
  token:string; path:string; answer:string; destination:string; append:(text:string)=>void;
}) {
  const [phase,setPhase] = useState<"idle" | "preview" | "checking" | "added">("idle");
  const [error,setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const onAppend = useRef(append);
  useLayoutEffect(() => { onAppend.current = append; },[append]);
  // The parent keys this action by the selected record, answer and destination conversation.
  useLayoutEffect(() => () => pending.current?.abort(),[]);

  async function confirm() {
    if (pending.current || phase !== "preview") return;
    const controller = new AbortController();
    pending.current = controller;
    setPhase("checking"); setError("");
    try {
      const response = await api(token,"/api/settings/extensions","GET",undefined,
        AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]));
      const catalog: LocalExtension[] = await response.json();
      if (!catalog.some(item => item.enabled && item.available && item.workspaceRecords === path &&
          item.permissions.includes("draft:insert"))) throw new Error();
      if (controller.signal.aborted) return;
      onAppend.current(answer);
      setPhase("added");
    } catch {
      if (!controller.signal.aborted) {
        setError("초안 추가 권한을 확인하지 못했습니다. 확장 관리에서 다시 확인하세요.");
        setPhase("idle");
      }
    } finally { pending.current = null; }
  }

  return <section className="workspace-draft-action" aria-label="채택 답변 전달">
    {phase === "idle" && <button type="button" disabled={!answer.trim()} onClick={() => {
      setError(""); setPhase("preview");
    }}>대화 초안에 추가…</button>}
    {(phase === "preview" || phase === "checking") && <>
      <p><strong>{destination}</strong> 대화의 초안 끝에 추가할 문구</p><pre>{answer}</pre>
      <button type="button" disabled={phase === "checking"} onClick={() => void confirm()}>확인하고 현재 초안에 추가</button>
      <button type="button" disabled={phase === "checking"} onClick={() => setPhase("idle")}>추가 취소</button>
    </>}
    {phase === "added" && <output>{destination} 대화 초안에 추가했습니다.</output>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
