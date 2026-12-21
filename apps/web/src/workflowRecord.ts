import type { PendingWorkflowApproval, WorkflowCall, WorkflowHistoryDetail, WorkflowRun } from "../../../packages/contracts/src/extensions.ts";
import { isModelSelection } from "../../../packages/contracts/src/providers.ts";

function validCall(item:PendingWorkflowApproval, run:WorkflowRun, call:WorkflowCall) {
  if (!Number.isSafeInteger(call?.index) || call.index < 0 || call.index > run.index ||
    typeof call.stepId !== "string" || !call.stepId || !Number.isSafeInteger(call.approvedAt) ||
    !Number.isFinite(new Date(call.approvedAt).getTime()) ||
    (call.logId !== undefined && (typeof call.logId !== "string" || !/^[a-f0-9-]{36}$/.test(call.logId)))) return false;
  if ((call.index === item.index) !== (call.stepId === item.stepId)) return false;
  if (call.index < run.index) return call.status === "completed";
  if (run.status === "awaiting" || run.status === "paused" || run.status === "completed") return false;
  // Cancelling a pending retry preserves the original failed or timed-out call.
  return call.status === run.status || (run.status === "failed" && call.status === "timeout") ||
    (run.status === "cancelled" && (call.status === "failed" || call.status === "timeout"));
}

export function validTaskRecord(item:PendingWorkflowApproval, detail:WorkflowHistoryDetail) {
  const {run, trace, canRestore} = detail;
  if (run?.id !== item.runId || !Number.isSafeInteger(run.index) || run.index < item.index || run.index > item.stepCount ||
    (run.index === item.stepCount) !== (run.status === "completed") ||
    typeof canRestore !== "boolean" || typeof run.text !== "string" || !run.text.trim() ||
    !isModelSelection(run.target) || typeof run.destination !== "string" ||
    (run.error !== undefined && typeof run.error !== "string")) return false;
  // Older recovery records can predate the approval journal.
  if (trace === undefined) return true;
  if (typeof trace?.taskId !== "string" || !/^[a-f0-9-]{36}$/.test(trace.taskId) || !Array.isArray(trace.calls)) return false;
  const steps = new Set<string>();
  let previous = -1;
  for (const call of trace.calls) {
    if (!validCall(item,run,call) || call.index <= previous || steps.has(call.stepId)) return false;
    previous = call.index;
    steps.add(call.stepId);
  }
  if (run.index > item.index && !steps.has(item.stepId)) return false;
  return previous === run.index || !["running","failed","interrupted"].includes(run.status);
}
