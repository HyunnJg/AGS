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

type Connection = (model:ModelSelection)=>{revision:number;destination:string};
type Pending = {
  ticket:string; expires:number; timer:NodeJS.Timeout;
  calls:(WorkspaceCallPreview & {revision:number})[];
};

export class WorkspaceApprovals {
  private pending = new Map<string,Pending>();

  // A comparison is one ordered selection. Its two approvals never authorize separate calls.
  preview(ticket:string, body:unknown, choices:ModelSelection[], connection:Connection, pair=false) {
    if (!body || typeof body !== "object" || Object.keys(body).length!==2 ||
        !("input" in body) || typeof body.input !== "string" || !body.input.trim() || body.input.length > 4000)
      throw new WorkspaceError(400,"workspace_call_input");
    const {input}=body;
    const targets=pair ? "targets" in body && body.targets : "target" in body && [body.target];
    if (!Array.isArray(targets) || targets.length!==(pair ? 2 : 1)) throw new WorkspaceError(400,"workspace_call_input");
    const calls=targets.map(selected=>{
      if (!isModelSelection(selected)) throw new WorkspaceError(400,"workspace_call_input");
      const target=choices.find(m=>m.provider===selected.provider && m.model===selected.model);
      if (!target) throw new WorkspaceError(409,"workspace_model_changed");
      return {approval:randomUUID(),target,input,...connection(target)};
    });
    if (pair && calls[0]?.target===calls[1]?.target) throw new WorkspaceError(400,"workspace_call_input");
    const key=JSON.stringify(calls.map(c=>c.approval));
    const timer=setTimeout(()=>this.pending.delete(key),120_000).unref();
    this.pending.set(key,{ticket,calls,timer,expires:Date.now()+120_000});
    if (this.pending.size>64) {
      const oldest=this.pending.keys().next().value;
      if (oldest) this.discard(oldest);
    }
    return calls.map(({approval,target,input,destination})=>({approval,target,input,destination}));
  }

  private discard(key:string) {
    clearTimeout(this.pending.get(key)?.timer);
    this.pending.delete(key);
  }

  take(ticket:string, body:unknown, choices:ModelSelection[], connection:Connection, pair=false) {
    if (!body || typeof body!=="object" || Object.keys(body).length!==2 || !("approved" in body) || typeof body.approved!=="boolean")
      throw new WorkspaceError(400,"workspace_call_approval");
    const ids=pair ? "approvals" in body && body.approvals : "approval" in body && [body.approval];
    if (!Array.isArray(ids) || ids.length!==(pair ? 2 : 1) || !ids.every(id=>typeof id==="string"))
      throw new WorkspaceError(400,"workspace_call_approval");
    const key=JSON.stringify(ids);
    const pending=this.pending.get(key);
    if (!pending || pending.ticket!==ticket) throw new WorkspaceError(409,"workspace_call_approval");
    this.discard(key);
    if (!body.approved) return [];
    if (Date.now()>=pending.expires) throw new WorkspaceError(409,"workspace_call_approval");
    for (const {target,destination,revision} of pending.calls) {
      if (!choices.some(m=>m.provider===target.provider && m.model===target.model))
        throw new WorkspaceError(409,"workspace_model_changed");
      const current=connection(target);
      if (revision!==current.revision || destination!==current.destination) throw new WorkspaceError(409,"workspace_model_changed");
    }
    return pending.calls;
  }
}

const maxTokens=1024;
export function checkWorkspaceBudget(providers:ReturnType<typeof configureProviders>,{input,target}:Pick<WorkspaceCallPreview,"input"|"target">) {
  const window=providers.contextWindow(target.provider,target.model);
  if (window && messageCost(input)+maxTokens>window) throw new WorkspaceError(422,"workspace_call_budget");
}

export type ModelInvocationResult = WorkspaceCallResult & {timedOut?:true};

export async function invokeWorkspaceModel(db:SessionStore, providers:ReturnType<typeof configureProviders>,
  {input,target}:Pick<WorkspaceCallPreview, "input" | "target">, signal:AbortSignal, idleMs:number, kind:"workspace" | "workflow" = "workspace",
  onCapture?:(id:string)=>void):Promise<ModelInvocationResult> {
  const messages = [{role:"user" as const,content:input}];
  checkWorkspaceBudget(providers,{input,target});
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
