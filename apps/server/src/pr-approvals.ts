import { randomUUID } from "node:crypto";
import type { PrApproval } from "../../../packages/contracts/src/pr-review.ts";
import { identifier, object, requireProtocol } from "./codex-protocol.ts";

type RequestId=string|number;
type Denial={decision:"decline"}|{permissions:Record<string,never>;scope:"turn"};
type Pending={view:PrApproval;item:string;denial:Denial};
type Tool={type:"commandExecution"|"fileChange";requested:boolean;declined:boolean};

function requestId(value:unknown):RequestId {
  if(typeof value==="number" && Number.isSafeInteger(value)) return value;
  requireProtocol(typeof value==="string" && value.length>0 && value.length<=128);
  return value;
}

// Only fixed categories leave the transport. Never echo a command, path, URL or reason.
function permissionScopes(value:unknown):PrApproval["scopes"] {
  const profile=object(value);
  const scopes:PrApproval["scopes"]=[];
  requireProtocol(Object.keys(profile).every(k=>k==="network" || k==="fileSystem"));
  if(profile.network){
    const network=object(profile.network);
    requireProtocol(Object.keys(network).every(k=>k==="enabled"));
    if(network.enabled===true) scopes.push("network");
  }
  if(profile.fileSystem){
    const fs=object(profile.fileSystem);
    requireProtocol(Object.keys(fs).every(k=>["entries","read","write","globScanMaxDepth"].includes(k)));
    const entries=fs.entries ?? [];
    requireProtocol(Array.isArray(entries) && entries.every(entry=>{
      const {access}=object(entry);
      return access==="read" || access==="write" || access==="deny";
    }));
    for(const access of ["read","write"] as const){
      const paths=fs[access] ?? [];
      requireProtocol(Array.isArray(paths));
      if(paths.length || entries.some(entry=>object(entry).access===access)) scopes.push(access);
    }
  }
  requireProtocol(scopes.length);
  return scopes;
}

export class ReviewApprovals {
  private thread:string;
  private turn:string;
  private respond:(id:RequestId,result:Denial)=>void;
  private requests=new Map<RequestId,Pending>();
  private seen=new Set<RequestId>();
  private tools=new Map<string,Tool>();
  private closed=false;
  private sequence=0;

  constructor(thread:string,turn:string,respond:(id:RequestId,result:Denial)=>void){
    this.thread=thread;
    this.turn=turn;
    this.respond=respond;
  }
  pending(){return this.closed ? [] : Array.from(this.requests.values(),row=>row.view);}
  close(){
    this.closed=true;
  }
  decline(id:string){
    if(this.closed) return false;
    for(const [remote,row] of this.requests){
      if(row.view.id!==id) continue;
      this.requests.delete(remote);
      this.respond(remote,row.denial);
      return true;
    }
    return false;
  }
  verifyFinished(){
    requireProtocol(!this.requests.size && Array.from(this.tools.values()).every(tool=>tool.declined));
  }
  consume(msg:Record<string,unknown>):boolean {
    if("id" in msg){
      const params=object(msg.params);
      requireProtocol(params.threadId===this.thread && params.turnId===this.turn);
      const id=requestId(msg.id),item=identifier(params.itemId);
      const method=msg.method;
      requireProtocol(method==="item/permissions/requestApproval" || method==="item/commandExecution/requestApproval" ||
        method==="item/fileChange/requestApproval");
      if(this.seen.has(id)) return true;
      let scopes:PrApproval["scopes"],denial:Denial;
      if(method==="item/permissions/requestApproval"){
        scopes=permissionScopes(params.permissions);
        denial={permissions:{},scope:"turn"};
      } else {
        const tool=this.tools.get(item);
        requireProtocol(tool && !tool.declined && method==="item/"+tool.type+"/requestApproval");
        if(tool.type==="commandExecution") requireProtocol(params.kind===undefined || params.kind==="command" || params.kind==="writeStdin");
        tool.requested=true;
        scopes=tool.type==="fileChange" ? ["fileChange"] : [params.kind==="writeStdin" ? "terminal" : "command"];
        if(tool.type==="commandExecution" && params.networkApprovalContext) scopes.push("network");
        denial={decision:"decline"};
      }
      requireProtocol(this.seen.size<64);
      this.seen.add(id);
      this.requests.set(id,{item,denial,view:{id:randomUUID(),number:++this.sequence,scopes}});
      return true;
    }
    if(msg.method==="serverRequest/resolved"){
      const params=object(msg.params);
      if(params.threadId===this.thread){
        const id=requestId(params.requestId);
        this.seen.add(id);
        requireProtocol(this.seen.size<=64);
        this.requests.delete(id);
      }
      return true;
    }
    if(msg.method!=="item/started" && msg.method!=="item/completed") return false;
    const params=object(msg.params);
    if(params.threadId!==this.thread || params.turnId!==this.turn) return false;
    const item=object(params.item),type=item.type;
    if(type!=="commandExecution" && type!=="fileChange") return false;
    // App Server announces the prospective tool before requesting permission.
    // Only a corresponding declined item may precede a successful verdict.
    const id=identifier(item.id),tool=this.tools.get(id);
    requireProtocol(!tool || tool.type===type);
    if(msg.method==="item/started"){
      requireProtocol(item.status==="inProgress");
      if(!tool) {
        requireProtocol(this.tools.size<64);
        this.tools.set(id,{type,requested:false,declined:false});
      }
    } else {
      requireProtocol(tool?.requested && item.status==="declined");
      tool.declined=true;
      for(const [remote,row] of this.requests) if(row.item===id) this.requests.delete(remote);
    }
    return true;
  }
}
