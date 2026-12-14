import { randomUUID } from "node:crypto";
import { type ModelSelection, isModelSelection, type ProviderOption } from "../../../packages/contracts/src/providers.ts";
import type { WorkspaceCallPreview, WorkspaceCallResult } from "../../../packages/contracts/src/extensions.ts";
import { callStatus } from "../../../packages/providers/src/capture.ts";
import type { configureProviders } from "../../../packages/providers/src/compatible.ts";
import { ProviderError } from "../../../packages/providers/src/compatible.ts";
import { streamMock } from "../../../packages/providers/src/mock.ts";
import { messageCost } from "./context.ts";
import type { SessionStore } from "./sessions.ts";
import { WorkspaceError } from "./workspace-files.ts";

export function registeredModels(options: ProviderOption[], favorites: ModelSelection[]) {
  return options.filter(o => o.enabled).flatMap(o => {
    const ids = new Set([o.defaultModel,...favorites.filter(f => f.provider === o.id).map(f => f.model)]);
    return [...ids].map(model => ({provider:o.id,model})).filter(isModelSelection);
  });
}

type Pending = WorkspaceCallPreview & {ticket:string; revision:number; timer:NodeJS.Timeout};
export class WorkspaceApprovals {
  private pending = new Map<string,Pending>();

  preview(ticket:string, body:unknown, choices:ModelSelection[], connection:(target:ModelSelection)=>{revision:number; destination:string}) {
    if (!body || typeof body !== "object" || !("input" in body) || typeof body.input !== "string" ||
        !body.input.trim() || body.input.length > 4000 || !("target" in body) || !isModelSelection(body.target))
      throw new WorkspaceError(400,"workspace_call_input");
    const selected = body.target;
    const target = choices.find(m => m.provider === selected.provider && m.model === selected.model);
    if (!target) throw new WorkspaceError(409,"workspace_model_changed");
    const {destination,revision} = connection(target);
    const approval = randomUUID();
    const preview: WorkspaceCallPreview = {approval,target,input:body.input,destination};
    const timer = setTimeout(() => this.pending.delete(approval),120_000).unref();
    this.pending.set(approval,{...preview,ticket,revision,timer});
    // Cap retained inputs even when many tabs abandon previews.
    if (this.pending.size > 64) {
      const oldest = this.pending.keys().next().value;
      if (oldest) this.discard(oldest);
    }
    return preview;
  }

  private discard(id:string) {
    clearTimeout(this.pending.get(id)?.timer);
    this.pending.delete(id);
  }

  takePair(ticket:string, body:unknown, choices:ModelSelection[], revision:(target:ModelSelection)=>number) {
    if (!body || typeof body !== "object" || !("approved" in body) || body.approved !== true || Object.keys(body).length !== 2 ||
        !("approvals" in body) || !Array.isArray(body.approvals) || body.approvals.length !== 2) throw new WorkspaceError(400,"workspace_call_approval");
    const previews = body.approvals.map(approval => this.take(ticket,{approved:true,approval},choices,revision));
    const [left,right] = previews;
    if (!left || !right || left.input !== right.input ||
        (left.target.provider === right.target.provider && left.target.model === right.target.model))
      throw new WorkspaceError(400,"workspace_call_approval");
    return previews;
  }

  take(ticket:string, body:unknown, choices:ModelSelection[], revision:(target:ModelSelection)=>number) {
    if (!body || typeof body !== "object" || !("approved" in body) || body.approved !== true ||
        !("approval" in body) || typeof body.approval !== "string" || Object.keys(body).length !== 2)
      throw new WorkspaceError(400,"workspace_call_approval");
    const pending = this.pending.get(body.approval);
    if (!pending || pending.ticket !== ticket) throw new WorkspaceError(409,"workspace_call_approval");
    this.discard(body.approval);
    if (!choices.some(m => m.provider === pending.target.provider && m.model === pending.target.model) ||
        revision(pending.target) !== pending.revision) throw new WorkspaceError(409,"workspace_model_changed");
    return pending;
  }
}

export type ModelInvocationResult = WorkspaceCallResult & {timedOut?:true};

export async function invokeWorkspaceModel(db:SessionStore, providers:ReturnType<typeof configureProviders>,
  {input,target}:Pick<WorkspaceCallPreview, "input" | "target">, signal:AbortSignal, idleMs:number, kind:"workspace" | "workflow" = "workspace",
  onCapture?:(id:string)=>void):Promise<ModelInvocationResult> {
  const messages = [{role:"user" as const,content:input}];
  const maxTokens = 1024;
  const window = providers.contextWindow(target.provider,target.model);
  if (window && messageCost(input) + maxTokens > window) throw new WorkspaceError(422,"workspace_call_budget");
  signal.throwIfAborted();
  const capture = db.startCall(kind,target,null);
  if (capture) onCapture?.(capture.id);
  const idle = new AbortController();
  const bounded = AbortSignal.any([signal,idle.signal]);
  const timer = setTimeout(() => idle.abort("timeout"),idleMs);
  let limited = false;
  try {
    const stream = target.provider === "mock" ? streamMock(input,bounded) :
      providers.stream(target,messages,bounded,() => timer.refresh(),maxTokens,capture,undefined,() => { limited = true; });
    let answer = "";
    for await (const part of stream) {
      capture?.answer(part);
      if (answer.length + part.length > 16_000) throw new WorkspaceError(422,"workspace_answer_size");
      answer += part;
    }
    bounded.throwIfAborted();
    if (!answer.trim()) throw new WorkspaceError(502,"workspace_answer_empty");
    capture?.finish("completed");
    return {ok:true,answer,limited,...(capture && {logId:capture.id})};
  } catch (error) {
    const status = callStatus(bounded);
    capture?.finish(status);
    const reason = status === "timeout" ? "모델 응답 시간이 초과됐습니다." :
      status === "cancelled" ? "모델 호출이 중단되었습니다." :
      error instanceof ProviderError ? `공급자 요청에 실패했습니다 (${error.code}).` :
      error instanceof WorkspaceError && error.message === "workspace_answer_size" ? "모델 답변이 표시 한도를 넘었습니다." : "모델 답변을 받지 못했습니다.";
    return {ok:false,error:reason,...(capture && {logId:capture.id}),...(kind === "workflow" && status === "timeout" && {timedOut:true})};
  } finally { clearTimeout(timer); }
}
