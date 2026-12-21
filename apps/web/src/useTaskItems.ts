import { useEffect, useRef, useState } from "react";
import type { PendingWorkflowApproval, WorkflowRecoveryTask, WorkflowResultTask } from "../../../packages/contracts/src/extensions.ts";
import { mediaTypes, type MediaTask } from "../../../packages/contracts/src/media.ts";
import { prStates, pullRequest, type PrTask } from "../../../packages/contracts/src/pr-review.ts";
import type { ArrivedReview } from "../../../packages/contracts/src/reviews.ts";
import { statusText } from "./MediaHistory.tsx";
import { api } from "./api.ts";

type TaskRows = {
  approvals: PendingWorkflowApproval[];
  reviews: ArrivedReview[];
  recoveries: WorkflowRecoveryTask[];
  workflowResults?: WorkflowResultTask[];
  media?: MediaTask[];
  prReviews?: PrTask[];
  prApprovalCount?: number;
};

function validId(value: unknown) {
  return typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
}

function validCount(value: number | undefined) {
  return value === undefined || (Number.isSafeInteger(value) && value >= 0);
}

function validStep(row: PendingWorkflowApproval) {
  return validId(row?.runId) && typeof row.title === "string" && typeof row.stepId === "string" &&
    Number.isSafeInteger(row.index) && Number.isSafeInteger(row.stepCount) && row.index >= 0 && row.index < row.stepCount &&
    typeof row.workflowPath === "string" && /^\/api\/settings\/plugins\/user-[a-z0-9-]+\/workflow\/[a-f0-9-]{36}$/.test(row.workflowPath) &&
    !("link" in row);
}

function validMedia(row: MediaTask) {
  return validId(row?.id) && (row.sessionId === null || validId(row.sessionId)) && typeof row.title === "string" &&
    typeof row.kind === "string" && Object.hasOwn(mediaTypes, row.kind) &&
    typeof row.status === "string" && Object.hasOwn(statusText, row.status) &&
    Number.isSafeInteger(row.created) && Number.isFinite(new Date(row.created).getTime());
}

function validPr(row: PrTask) {
  return validId(row?.id) && validId(row.project) && validId(row.section) && validId(row.link) &&
    (row.session === null || validId(row.session)) && typeof row.label === "string" &&
    typeof row.url === "string" && !!pullRequest(row.url) && typeof row.head === "string" &&
    typeof row.base === "string" && typeof row.digest === "string" &&
    Number.isSafeInteger(row.attemptNumber) && row.attemptNumber > 0 && validCount(row.requestCount) &&
    typeof row.status === "string" && Object.hasOwn(prStates, row.status) && Number.isFinite(row.created);
}

function validResults(results: WorkflowResultTask[] | undefined) {
  return results === undefined || (Array.isArray(results) && results.length <= 5 &&
    results.every(row => validStep(row) && row.status === "completed" &&
      Number.isSafeInteger(row.updated) && Number.isFinite(new Date(row.updated).getTime())) &&
    new Set(results.map(row => row.runId)).size === results.length);
}

function validTasks(rows: TaskRows, expanded: boolean) {
  if (!Array.isArray(rows?.approvals) || !rows.approvals.every(row => validStep(row) && !("status" in row)) ||
    !Array.isArray(rows.reviews) || !rows.reviews.every(row => validId(row?.id) && validId(row.requester) &&
      typeof row.title === "string" && typeof row.sessionTitle === "string") ||
    !Array.isArray(rows.recoveries) || !rows.recoveries.every(row => validStep(row) &&
      ["failed", "paused", "interrupted"].includes(row.status) && Number.isFinite(row.updated)) ||
    !validCount(rows.prApprovalCount)) return false;
  return !expanded || (Array.isArray(rows.media) && rows.media.every(validMedia) &&
    Array.isArray(rows.prReviews) && rows.prReviews.every(validPr) && validResults(rows.workflowResults));
}

export function useTaskItems(token: string, active: boolean, expanded: boolean) {
  const [rows, setRows] = useState<TaskRows>();
  const [issue, setIssue] = useState<"failed" | "slow" | "retrying">();
  const restart = useRef<() => void>(null);
  useEffect(() => {
    if (!active) return;
    let timer: number;
    let pending: AbortController | undefined;
    function cancel() {
      clearTimeout(timer);
      pending?.abort();
      pending = undefined;
    }
    async function refresh() {
      if (pending) return;
      clearTimeout(timer);
      if (document.hidden) return;
      const controller = new AbortController();
      pending = controller;
      timer = window.setTimeout(() => {
        setIssue("slow");
        // Only the open list can offer a choice between waiting and retrying.
        if (!expanded) controller.abort();
      }, 10_000);
      try {
        const response = await api(token, expanded ? "/api/tasks?include=media" : "/api/tasks", "GET", undefined, controller.signal);
        const next = await response.json();
        if (controller.signal.aborted) return;
        if (!validTasks(next, expanded)) throw new Error();
        setRows(next);
        setIssue(undefined);
      } catch {
        if (!controller.signal.aborted) setIssue("failed");
      } finally {
        // A cancelled request must not replace the newer request's timer.
        if (pending === controller) {
          pending = undefined;
          clearTimeout(timer);
          if (!document.hidden) timer = window.setTimeout(refresh, expanded ? 2000 : 5000);
        }
      }
    }
    restart.current = () => {
      cancel();
      setIssue("retrying");
      void refresh();
    };
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancel();
      restart.current = null;
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, active, expanded]);
  function retry() {
    if (issue === "slow" || issue === "failed") restart.current?.();
  }
  return {rows, issue, retry};
}
