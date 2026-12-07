import { useLayoutEffect, useRef, useState } from "react";
import type { LocalExtension } from "../../../packages/contracts/src/extensions.ts";
import { isPanelText } from "../../../packages/contracts/src/plugin-panel.ts";
import { runUserPlugin } from "./run-user-plugin.ts";

export function PluginPanel({item, insert}: {item:LocalExtension; insert:(text:string)=>void}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [proposal,setProposal] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const onInsert = useRef(insert);
  useLayoutEffect(() => { onInsert.current = insert; }, [insert]);
  const {panelFrame, panelScript} = item;
  // The parent keys this panel by the approved source, settings revision and session.
  const [values] = useState(item.values);
  const granted = item.enabled && item.available && item.slots.includes("panel") && item.permissions.includes("draft:insert");

  useLayoutEffect(() => {
    const el = frame.current;
    if (!granted || !el || !panelFrame || !panelScript) return;
    const channel = new MessageChannel();
    let ready = false;
    const timeout = setTimeout(() => {
      channel.port1.close();
      setError("도구 화면을 열지 못했습니다. 설정 메뉴에서 도구를 다시 여세요.");
    }, 5000);
    channel.port1.onmessage = async ({data}) => {
      if (!ready && data?.type === "ready") {
        ready = true;
        clearTimeout(timeout);
        return;
      }
      if (!ready || data?.type !== "draft:insert" || !isPanelText(data.input)) return;
      if (operation.current) { channel.port1.postMessage({type:"settled"}); return; }
      const controller = new AbortController();
      operation.current = controller;
      setProposal(""); setError(""); setBusy(true);
      try {
        const text = await runUserPlugin(panelScript,data.input,values,controller.signal,"panel");
        if (!isPanelText(text)) throw new Error();
        if (!controller.signal.aborted) setProposal(text);
      } catch {
        if (!controller.signal.aborted) setError("도구가 유효한 문구를 반환하지 못했습니다. 입력을 바꾸거나 확장 설정을 확인하세요.");
      } finally {
        if (!controller.signal.aborted) {
          operation.current = null; setBusy(false);
          channel.port1.postMessage({type:"settled"});
        }
      }
    };
    el.onload = () => {
      el.onload = null;
      el.contentWindow?.postMessage(null,"*",[channel.port2]);
    };
    el.src = panelFrame;
    return () => {
      clearTimeout(timeout);
      el.onload = null;
      channel.port1.close(); channel.port2.close();
      operation.current?.abort();
      operation.current = null;
    };
  }, [panelFrame,panelScript,values,granted]);

  async function confirm() {
    if (!granted || !panelScript || !isPanelText(proposal) || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true); setError("");
    try {
      // Recheck the server's current approval, including revocation outside this browser.
      const response = await fetch(panelScript,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]),
        redirect:"error",referrerPolicy:"no-referrer",cache:"no-store"});
      if (!response.ok) throw new Error();
      if (!controller.signal.aborted) onInsert.current(proposal);
    } catch {
      if (!controller.signal.aborted) { setProposal(""); setError("도구 권한을 확인하지 못했습니다. 확장 관리에서 다시 확인하세요."); }
    } finally {
      if (!controller.signal.aborted) { operation.current = null; setBusy(false); }
    }
  }

  return <section className="plugin-panel"><p>{item.description}</p>
    <iframe ref={frame} title={item.name + " 도구 입력"} sandbox="allow-scripts" referrerPolicy="no-referrer" />
    {busy && <output>도구 요청 처리 중…</output>}
    {error && <p role="alert">{error}</p>}
    {proposal && <section aria-label="제안한 초안 문구"><h4>제안한 초안 문구</h4><pre>{proposal}</pre>
      <button type="button" disabled={busy} className="primary" onClick={() => void confirm()}>확인하고 현재 초안에 추가</button>
      <button type="button" disabled={busy} onClick={() => setProposal("")}>제안 취소</button>
    </section>}
  </section>;
}
