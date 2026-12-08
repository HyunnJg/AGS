import { useEffect, useState } from "react";
import type { PendingWorkflowApproval } from "../../../packages/contracts/src/extensions.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { WorkflowPanel } from "./WorkflowPanel.tsx";

function PendingApprovals({token, open}: {token: string; open: (item: PendingWorkflowApproval) => void}) {
  const [rows, setRows] = useState<PendingWorkflowApproval[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await api(token, "/api/tasks/approvals", "GET", undefined, controller.signal);
        const next: PendingWorkflowApproval[] = await response.json();
        if (!controller.signal.aborted) { setRows(next); setError(""); }
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "작업 목록을 읽지 못했습니다.");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 2000);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [token]);
  if (error) return <p role="alert">{error}</p>;
  if (!rows) return <output>승인 대기 항목을 불러오는 중…</output>;
  if (!rows.length) return <p>승인 대기 중인 작업이 없습니다.</p>;
  return <ul className="approval-list">{rows.map(row =>
    <li key={row.runId + "/" + row.stepId}><button type="button" onClick={() => open(row)}>
      <strong>{row.title}</strong><span>{row.index + 1} / {row.stepCount}단계 · {row.stepId}</span>
    </button></li>
  )}</ul>;
}

function focusHeading(element: HTMLHeadingElement | null) { element?.focus(); }

export function WorkList({token, close}: {token: string; close: () => void}) {
  const [selected, setSelected] = useState<PendingWorkflowApproval>();
  return <ChatDialog title="작업 목록" close={close} className="work-list">
    <h3 key={selected?.runId ?? "list"} ref={focusHeading} tabIndex={-1}>{selected?.title ?? "승인 대기"}</h3>
    {selected ? <>
      <button type="button" onClick={() => setSelected(undefined)}>작업 목록으로</button>
      <WorkflowPanel key={selected.runId + "/" + selected.stepId} token={token} path={selected.workflowPath}
        approval={selected} onApproved={() => setSelected(current => current === selected ? undefined : current)}/>
    </> : <PendingApprovals token={token} open={setSelected}/>}
  </ChatDialog>;
}
