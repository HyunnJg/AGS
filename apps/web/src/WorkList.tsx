import { useEffect, useRef, useState } from "react";
import type { PendingWorkflowApproval } from "../../../packages/contracts/src/extensions.ts";
import type { ArrivedReview } from "../../../packages/contracts/src/reviews.ts";
import { api } from "./api.ts";
import { ChatDialog } from "./ChatDialog.tsx";
import { WorkflowPanel } from "./WorkflowPanel.tsx";

type OpenReview = (item: ArrivedReview, signal: AbortSignal) => Promise<void>;

function TaskItems({token, open, openReview}: {token: string; open: (item: PendingWorkflowApproval) => void; openReview: OpenReview}) {
  const [rows, setRows] = useState<{approvals:PendingWorkflowApproval[]; reviews:ArrivedReview[]}>();
  const [error, setError] = useState("");
  const [openError, setOpenError] = useState("");
  const navigation = useRef<AbortController | null>(null);
  useEffect(() => () => navigation.current?.abort(), []);
  async function selectReview(item: ArrivedReview) {
    navigation.current?.abort();
    const controller = new AbortController();
    navigation.current = controller;
    setOpenError("");
    try { await openReview(item, controller.signal); }
    catch (e) { if (!controller.signal.aborted) setOpenError(e instanceof Error ? e.message : "요청 대화를 열지 못했습니다."); }
  }
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await api(token, "/api/tasks", "GET", undefined, controller.signal);
        const next = await response.json();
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
  if (!rows) return <output>작업 목록을 불러오는 중…</output>;
  return <>{!rows.approvals.length ? <p>승인 대기 중인 작업이 없습니다.</p> : <ul className="approval-list">{rows.approvals.map(row =>
    <li key={row.runId + "/" + row.stepId}><button type="button" onClick={() => open(row)}>
      <strong>{row.title}</strong><span>{row.index + 1} / {row.stepCount}단계 · {row.stepId}</span>
    </button></li>
  )}</ul>}
    <h3>도착한 독립 검토</h3>
    {rows.reviews.length ? <ul className="approval-list" aria-label="도착한 독립 검토">{rows.reviews.map(item =>
      <li key={item.id}><button type="button" onClick={() => void selectReview(item)}>
        <strong>{item.title}</strong><span>{item.sessionTitle}</span>
      </button></li>
    )}</ul> : <p>새로 확인할 검토 결과가 없습니다.</p>}
    {openError && <p role="alert">{openError}</p>}
  </>;
}

function focusHeading(element: HTMLHeadingElement | null) { element?.focus(); }

export function WorkList({token, close, openReview}: {token: string; close: () => void; openReview: OpenReview}) {
  const [selected, setSelected] = useState<PendingWorkflowApproval>();
  return <ChatDialog title="작업 목록" close={close} className="work-list">
    <h3 key={selected?.runId ?? "list"} ref={focusHeading} tabIndex={-1}>{selected?.title ?? "승인 대기"}</h3>
    {selected ? <>
      <button type="button" onClick={() => setSelected(undefined)}>작업 목록으로</button>
      <WorkflowPanel key={selected.runId + "/" + selected.stepId} token={token} path={selected.workflowPath}
        approval={selected} onApproved={() => setSelected(current => current === selected ? undefined : current)}/>
    </> : <TaskItems token={token} open={setSelected} openReview={openReview}/>}
  </ChatDialog>;
}
