import { randomUUID } from "node:crypto";
import type { PendingWorkflowApproval, WorkflowCall, WorkflowPreview, WorkflowRun, WorkflowTrace } from "../../../packages/contracts/src/extensions.ts";
import type { ModelSelection } from "../../../packages/contracts/src/providers.ts";
import type { WorkflowHistory, WorkflowScope } from "./workflow-history.ts";
import type { ModelInvocationResult } from "./workspace-models.ts";
import { WorkspaceError } from "./workspace-files.ts";

type Plan = WorkflowPreview["workflow"];
type Lease = {signal:AbortSignal; release:()=>void};
type Entry = {scope:WorkflowScope | undefined; parent:string | null; trace:WorkflowTrace; plan:Plan; state:WorkflowRun; controller:AbortController; expires:number; revision:number; retention?:NodeJS.Timeout; finish:()=>void};
export interface WorkflowTarget {target:ModelSelection; revision:number; destination:string}

function sameConnection(saved:WorkflowRun, revision:number, model:WorkflowTarget) {
  return model.target.provider === saved.target?.provider && model.target.model === saved.target.model &&
    model.revision === revision && model.destination === saved.destination;
}

export class WorkflowRuns {
  private readonly maxDurationMs:number;
  private readonly history:WorkflowHistory | undefined;
  constructor(maxDurationMs:number, history?:WorkflowHistory) { this.maxDurationMs = maxDurationMs; this.history = history; }
  private entries = new Map<string, Entry>();

  current(ticket:string) {
    return this.entries.get(ticket)?.state ?? null;
  }

  pendingApprovals(): PendingWorkflowApproval[] {
    const rows: PendingWorkflowApproval[] = [];
    for (const [ticket, {scope, plan, state, expires}] of this.entries) {
      const step = plan.steps[state.index];
      if (scope && state.status === "awaiting" && step?.kind === "model-call" && Date.now() < expires) {
        rows.push({title: scope.title, workflowPath: `/api/settings/plugins/${scope.plugin}/workflow/${ticket}`,
          runId: state.id, stepId: step.id, index: state.index, stepCount: plan.steps.length});
      }
    }
    return rows;
  }

  start(ticket:string, plan:Plan, input:string, model:WorkflowTarget | null, lease:Lease, scope?:WorkflowScope) {
    const state: WorkflowRun = {id:randomUUID(), status:"awaiting", index:0, text:input,
      target:model?.target ?? null, destination:model?.destination ?? ""};
    const entry = this.beginAttempt(ticket,plan,state,model?.revision ?? 0,lease,scope);
    this.advance(entry);
    return state;
  }

  restore(ticket:string, scope:WorkflowScope, plan:Plan, id:unknown,
    resolveModel:(target:ModelSelection | null)=>WorkflowTarget | null, reserve:()=>Lease) {
    const saved = this.history?.read(scope,id);
    if (!saved?.canRestore || plan.steps[saved.run.index]?.kind !== "model-call") throw new WorkspaceError(409,"workflow_changed");
    const model = resolveModel(saved.run.target);
    if (!model || !sameConnection(saved.run,saved.revision,model)) throw new WorkspaceError(409,"workspace_model_changed");
    const state:WorkflowRun = {...saved.run,id:randomUUID(),status:"awaiting"};
    delete state.error;
    const entry = this.beginAttempt(ticket,plan,state,saved.revision,reserve(),scope,saved.run.id,saved.trace?.taskId);
    this.save(entry);
    return state;
  }

  private save(entry:Entry) {
    if (!entry.scope || !this.history) return;
    try { this.history.save(entry.scope,entry.state,entry.revision,entry.parent,entry.trace); }
    catch {
      entry.state.status = "cancelled";
      entry.state.error = "실행 이력을 저장하지 못해 처리를 중단했습니다.";
      entry.finish();
      throw new WorkspaceError(503,"extension_storage");
    }
  }

  private beginAttempt(ticket:string, plan:Plan, state:WorkflowRun, revision:number, lease:Lease,
    scope?:WorkflowScope, parent:string | null = null, taskId = parent ?? state.id) {
    clearTimeout(this.entries.get(ticket)?.retention);
    const durationMs = Math.min(plan.timeoutSeconds * 1000, this.maxDurationMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort("timeout"), durationMs).unref();
    const revoked = () => controller.abort(lease.signal.reason);
    lease.signal.addEventListener("abort", revoked, {once:true});
    let finished = false;
    const entry:Entry = {state, plan, scope, parent, trace:{taskId,calls:[]}, controller, expires:Date.now() + durationMs,
      revision, finish:() => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        lease.signal.removeEventListener("abort", revoked);
        lease.release();
        entry.expires = Date.now() + 120_000;
        entry.retention = setTimeout(() => {
          if (this.entries.get(ticket) === entry) this.entries.delete(ticket);
        }, 120_000).unref();
      }};
    controller.signal.addEventListener("abort", () => {
      if (controller.signal.reason === "shutdown") state.status = state.status === "running" ? "interrupted" : "paused";
      else state.status = controller.signal.reason === "timeout" ? "timeout" : "cancelled";
      const call = entry.trace.calls.at(-1);
      if (call?.status === "running" && state.status !== "paused") call.status = state.status;
      try { this.save(entry); } catch { return; }
      entry.finish();
    }, {once:true});
    this.entries.set(ticket, entry);
    return entry;
  }

  private advance(entry:Entry) {
    const {plan, state} = entry;
    while (state.index < plan.steps.length) {
      const step = plan.steps[state.index];
      if (!step) break;
      if (step.kind === "model-call") {
        if (step.instruction) state.text = step.instruction + "\n\n" + state.text;
        state.status = "awaiting";
        this.save(entry);
        return;
      }
      state.text = state.text.trim();
      state.index++;
    }
    state.status = "completed";
    this.save(entry);
    entry.finish();
  }

  stop(ticket:string, id:unknown) {
    const entry = this.entries.get(ticket);
    if (!entry || entry.state.id !== id) throw new WorkspaceError(409, "workflow_changed");
    if (entry.state.status === "awaiting" || entry.state.status === "running") entry.controller.abort();
    if (entry.state.status === "failed") {
      entry.state.status = "cancelled";
      delete entry.state.error;
      this.save(entry);
    }
    return entry.state;
  }

  invoke(ticket:string, id:unknown, step:unknown, model:WorkflowTarget | null,
    call:(input:string, target:ModelSelection, signal:AbortSignal, onCapture:(id:string)=>void)=>Promise<ModelInvocationResult>,
    reserveResume?: ()=>Lease) {
    const previous = this.entries.get(ticket);
    const requiredStatus = reserveResume ? "failed" : "awaiting";
    if (!previous || previous.state.id !== id || previous.state.status !== requiredStatus || typeof step !== "string" ||
        previous.plan.steps[previous.state.index]?.id !== step) throw new WorkspaceError(409, "workflow_changed");
    if (Date.now() >= previous.expires) {
      if (reserveResume) throw new WorkspaceError(409, "workflow_changed");
      previous.controller.abort("timeout");
      return previous.state;
    }
    const saved = previous.state;
    if (!model || !sameConnection(saved,previous.revision,model)) {
      if (!reserveResume) previous.controller.abort();
      throw new WorkspaceError(409, "workspace_model_changed");
    }
    // The saved text already includes this step's instruction. A new ID invalidates approvals for every earlier attempt.
    let entry = previous;
    if (reserveResume) {
      const state:WorkflowRun = {id:randomUUID(), status:"awaiting", index:saved.index, text:saved.text,
        target:saved.target, destination:saved.destination};
      entry = this.beginAttempt(ticket,previous.plan,state,previous.revision,reserveResume(),previous.scope,saved.id,previous.trace.taskId);
    }
    const {state, controller} = entry;
    const approved:WorkflowCall = {index:state.index,stepId:step,approvedAt:Date.now(),status:"running"};
    entry.trace.calls.push(approved);
    state.status = "running";
    this.save(entry);
    // The approval journal may block long enough to reach the deadline before the timer runs.
    if (Date.now() >= entry.expires) { controller.abort("timeout"); return state; }
    const failed = (message:string, timedOut = false) => {
      approved.status = timedOut ? "timeout" : "failed";
      state.status = "failed";
      state.error = message;
      try { this.save(entry); } catch { return; }
      entry.finish();
    };
    // Capture starts synchronously. A stop saves this ID even when we discard a late reply.
    void call(state.text, model.target, controller.signal,logId => { approved.logId = logId; }).then(result => {
      if (controller.signal.aborted) return;
      if (result.logId) approved.logId = result.logId;
      if (Date.now() >= entry.expires) { controller.abort("timeout"); return; }
      if (!result.ok) { failed(result.error,result.timedOut); return; }
      approved.status = "completed";
      state.text = result.answer;
      state.index++;
      this.advance(entry);
    }).catch(() => {
      if (!controller.signal.aborted && state.status === "running") failed("모델 호출을 완료하지 못했습니다.");
    });
    return state;
  }
}
