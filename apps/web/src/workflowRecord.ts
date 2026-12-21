import type { PendingWorkflowApproval, WorkflowCall, WorkflowHistoryDetail, WorkflowHistoryItem, WorkflowPreview, WorkflowRun, WorkflowTrace } from "../../../packages/contracts/src/extensions.ts";
import { isModelSelection } from "../../../packages/contracts/src/providers.ts";

type Plan = WorkflowPreview["workflow"];

function validId(id: unknown) {
  return typeof id === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
}

function validTime(time:number) {
  return Number.isSafeInteger(time) && Number.isFinite(new Date(time).getTime());
}

function validCall(run:WorkflowRun, call:WorkflowCall) {
  if (!Number.isSafeInteger(call?.index) || call.index < 0 || call.index > run.index ||
    typeof call.stepId !== "string" || !call.stepId || !validTime(call.approvedAt) ||
    (call.logId !== undefined && !validId(call.logId))) return false;
  if (call.index < run.index) return call.status === "completed";
  if (run.status === "awaiting" || run.status === "paused" || run.status === "completed") return false;
  // Cancelling a pending retry preserves the original failed or timed-out call.
  return call.status === run.status || (run.status === "failed" && call.status === "timeout") ||
    (run.status === "cancelled" && (call.status === "failed" || call.status === "timeout"));
}

function validTrace(run:WorkflowRun, trace:WorkflowTrace) {
  if (!validId(trace?.taskId) || !Array.isArray(trace.calls)) return false;
  const steps = new Set<string>();
  let previous = -1;
  for (const call of trace.calls) {
    if (!validCall(run,call) || call.index <= previous || steps.has(call.stepId)) return false;
    previous = call.index;
    steps.add(call.stepId);
  }
  return previous === run.index || !["running","failed","interrupted"].includes(run.status);
}

function validDetail({run,trace,canRestore}:WorkflowHistoryDetail) {
  return typeof canRestore === "boolean" && typeof run.text === "string" && !!run.text.trim() &&
    typeof run.destination === "string" && (run.error === undefined || typeof run.error === "string") &&
    (trace === undefined || validTrace(run,trace));
}

export function validTaskRecord(item:PendingWorkflowApproval, detail:WorkflowHistoryDetail) {
  const {run, trace} = detail;
  if (run?.id !== item.runId || !Number.isSafeInteger(run.index) || run.index < item.index || run.index > item.stepCount ||
    (run.index === item.stepCount) !== (run.status === "completed") ||
    !isModelSelection(run.target) || !validDetail(detail)) return false;
  // Older recovery records can predate the approval journal.
  if (trace === undefined) return true;
  return trace.calls.every(call => (call.index === item.index) === (call.stepId === item.stepId)) &&
    (run.index === item.index || trace.calls.some(call => call.index === item.index));
}

export function validHistoryRow(row:WorkflowHistoryItem, plan:Plan) {
  return validId(row?.id) && (row.parent === null || (validId(row.parent) && row.parent !== row.id)) &&
    (row.taskId === null || validId(row.taskId)) && validTime(row.started) && validTime(row.updated) &&
    Number.isSafeInteger(row.index) && (row.status === "completed" ? row.index === plan.steps.length :
      plan.steps[row.index]?.kind === "model-call");
}

export function validHistoryDetail(row:WorkflowHistoryItem, plan:Plan, detail:WorkflowHistoryDetail) {
  const {run,trace,canRestore} = detail;
  if (run?.id !== row.id || run.index !== row.index || run.status !== row.status || !validDetail(detail) ||
    (canRestore && !["failed","paused","interrupted"].includes(row.status))) return false;
  const lastModel = plan.steps.findLastIndex(step => step.kind === "model-call");
  if (lastModel < 0 ? run.target !== null : !isModelSelection(run.target)) return false;
  if (trace === undefined) return row.taskId === null;
  return trace.taskId === row.taskId && trace.calls.every(call => {
    const step = plan.steps[call.index];
    return step?.kind === "model-call" && step.id === call.stepId;
  }) && (run.status !== "completed" || lastModel < 0 || trace.calls.at(-1)?.index === lastModel);
}
