import { randomUUID } from "node:crypto";
import type { WorkflowPreview, WorkflowRun, WorkspaceCallResult } from "../../../packages/contracts/src/extensions.ts";
import type { ModelSelection } from "../../../packages/contracts/src/providers.ts";
import { WorkspaceError } from "./workspace-files.ts";

type Plan = WorkflowPreview["workflow"];
type Lease = {signal:AbortSignal; release:()=>void};
type Entry = {plan:Plan; state:WorkflowRun; controller:AbortController; expires:number; revision:number; retention?:NodeJS.Timeout; finish:()=>void};
export interface WorkflowTarget {target:ModelSelection; revision:number; destination:string}

export class WorkflowRuns {
  private readonly maxDurationMs:number;
  constructor(maxDurationMs:number) { this.maxDurationMs = maxDurationMs; }
  private entries = new Map<string, Entry>();

  current(ticket:string) {
    return this.entries.get(ticket)?.state ?? null;
  }

  start(ticket:string, plan:Plan, input:string, model:WorkflowTarget | null, lease:Lease) {
    clearTimeout(this.entries.get(ticket)?.retention);
    const durationMs = Math.min(plan.timeoutSeconds * 1000, this.maxDurationMs);
    const controller = new AbortController();
    const state: WorkflowRun = {id:randomUUID(), status:"awaiting", index:0, text:input,
      target:model?.target ?? null, destination:model?.destination ?? ""};
    const timer = setTimeout(() => controller.abort("timeout"), durationMs).unref();
    const revoked = () => controller.abort();
    lease.signal.addEventListener("abort", revoked, {once:true});
    const entry:Entry = {state, plan, controller, expires:Date.now() + durationMs,
      revision:model?.revision ?? 0, finish:() => {
        clearTimeout(timer);
        lease.signal.removeEventListener("abort", revoked);
        lease.release();
        entry.retention = setTimeout(() => {
          if (this.entries.get(ticket) === entry) this.entries.delete(ticket);
        }, 120_000).unref();
      }};
    controller.signal.addEventListener("abort", () => {
      state.status = controller.signal.reason === "timeout" ? "timeout" : "cancelled";
      entry.finish();
    }, {once:true});
    this.entries.set(ticket, entry);
    this.advance(entry);
    return state;
  }

  private advance(entry:Entry) {
    const {plan, state} = entry;
    while (state.index < plan.steps.length) {
      const step = plan.steps[state.index];
      if (!step) break;
      if (step.kind === "model-call") {
        if (step.instruction) state.text = step.instruction + "\n\n" + state.text;
        state.status = "awaiting";
        return;
      }
      state.text = state.text.trim();
      state.index++;
    }
    state.status = "completed";
    entry.finish();
  }

  stop(ticket:string, id:unknown) {
    const entry = this.entries.get(ticket);
    if (!entry || entry.state.id !== id) throw new WorkspaceError(409, "workflow_changed");
    if (entry.state.status === "awaiting" || entry.state.status === "running") entry.controller.abort();
    return entry.state;
  }

  invoke(ticket:string, id:unknown, step:unknown, model:WorkflowTarget | null,
    call:(input:string, target:ModelSelection, signal:AbortSignal)=>Promise<WorkspaceCallResult>) {
    const entry = this.entries.get(ticket);
    if (!entry || entry.state.id !== id || entry.state.status !== "awaiting" ||
        entry.plan.steps[entry.state.index]?.id !== step) throw new WorkspaceError(409, "workflow_changed");
    const {state, controller} = entry;
    if (Date.now() >= entry.expires) {
      controller.abort("timeout");
      return state;
    }
    if (!model || model.target.provider !== state.target?.provider || model.target.model !== state.target.model ||
        model.revision !== entry.revision || model.destination !== state.destination) {
      controller.abort();
      throw new WorkspaceError(409, "workspace_model_changed");
    }
    state.status = "running";
    const failed = (message:string) => {
      state.status = "failed";
      state.error = message;
      entry.finish();
    };
    void call(state.text, model.target, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (Date.now() >= entry.expires) { controller.abort("timeout"); return; }
      if (!result.ok) { failed(result.error); return; }
      state.text = result.answer;
      state.index++;
      this.advance(entry);
    }).catch(() => {
      if (!controller.signal.aborted) failed("모델 호출을 완료하지 못했습니다.");
    });
    return state;
  }
}
