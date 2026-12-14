import { createHash, randomUUID } from "node:crypto";
import { maxReferences } from "../../../packages/contracts/src/workspace.ts";
import { WorkspaceError } from "./workspace-files.ts";

type Target = {id:string;session:string;memory:boolean;digest:string;revision:string};
const expired = () => new WorkspaceError(409,"extension_approval");

// Activation lasts until revocation. A call ticket covers only one exact selection and never retains its text.
export class ToolApprovals {
  private activations=new Map<string,string>();
  private pending=new Map<string,{id:string;hash:string;expires:number}>();
  grant(id:string) {
    const activation=this.activations.get(id) ?? randomUUID();
    this.activations.set(id,activation);
    return activation;
  }
  revoke(id:string) {
    this.activations.delete(id);
    for (const [ticket,plan] of this.pending) if (plan.id===id) this.pending.delete(ticket);
  }
  current(id:string,activation:string) { return this.activations.get(id)===activation; }

  private selection(target:Target, body:unknown, executing:boolean) {
    const allowed=["digest","activation","input","ids",...(target.memory ? ["scope"] : []),
      ...(executing ? ["approved","ticket"] : [])];
    if (!body || typeof body!=="object" || Object.keys(body).some(k=>!allowed.includes(k)) ||
      !("digest" in body) || body.digest!==target.digest || !("input" in body) || typeof body.input!=="string" ||
      !body.input.trim() || body.input.length>2000 || !("ids" in body)) throw new WorkspaceError(400,"extension_consent");
    const ids=body.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length>maxReferences ||
      !ids.every(id=>typeof id==="string") || new Set(ids).size!==ids.length) throw new WorkspaceError(400,"extension_selection");
    if (!("activation" in body) || typeof body.activation!=="string" || !this.current(target.id,body.activation)) throw expired();
    const scope="scope" in body ? body.scope : undefined;
    if (target.memory && (typeof scope!=="string" || !scope)) throw new WorkspaceError(400,"invalid_comparison");
    const {activation,input}=body;
    const hash=createHash("sha256").update(JSON.stringify([target,activation,input,ids,scope])).digest("hex");
    return {activation,input,ids,hash};
  }

  prepare(target:Target, body:unknown) {
    const {hash}=this.selection(target,body,false);
    const now=Date.now();
    for (const [key,row] of this.pending) if (row.expires<=now) this.pending.delete(key);
    if (this.pending.size>=64) throw new WorkspaceError(409,"extension_busy");
    const ticket=randomUUID();
    this.pending.set(ticket,{id:target.id,hash,expires:now+60_000});
    return {ticket};
  }

  take(target:Target,body:unknown) {
    if (!body || typeof body!=="object" || !("ticket" in body) || typeof body.ticket!=="string") throw expired();
    const plan=this.pending.get(body.ticket);
    this.pending.delete(body.ticket);
    if (!plan || plan.expires<=Date.now() || !("approved" in body) || body.approved!==true) throw expired();
    const selection=this.selection(target,body,true);
    if (selection.hash!==plan.hash) throw expired();
    return selection;
  }
}
