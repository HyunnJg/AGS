import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { pullRequest, type PrTask, type PrRecord, type PrPreview, type PrState, type PrResult } from "../../../packages/contracts/src/pr-review.ts";
import { boundedText, boundedJson } from "../../../packages/providers/src/bounded-json.ts";
import { codexVersion, runCodex, type threadMonitor, validatedResult } from "./codex-review.ts";
import type { ReviewApprovals } from "./pr-approvals.ts";
import { WorkspaceError } from "./workspace-files.ts";

const changed=()=>new WorkspaceError(409,"pr_changed");
const invalid=()=>new WorkspaceError(400,"invalid_pr_review");
const sha=/^[0-9a-f]{40}$/;

async function github(path:string,diff=false,signal?:AbortSignal) {
  const timeout=AbortSignal.timeout(15000);
  const response=await fetch("https://api.github.com/repos/"+path,{
    headers:{Accept:diff?"application/vnd.github.diff":"application/vnd.github+json","User-Agent":"AGS-PR-review"},
    credentials:"omit",redirect:"error",signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
  }).catch(()=>{throw new WorkspaceError(503,"github_unavailable");});
  if (!response.ok) {
    await response.body?.cancel().catch(()=>{});
    throw new WorkspaceError(422,"pr_unavailable");
  }
  return response;
}
async function refs(url:string,signal?:AbortSignal) {
  const target=pullRequest(url);
  if(!target) throw invalid();
  const response=await github(target.repo+"/pulls/"+target.number,false,signal);
  const pr=await boundedJson(response,1024*1024).catch(()=>null);
  const head=pr?.head?.sha, base=pr?.base?.sha;
  if(typeof head!=="string" || typeof base!=="string" || !sha.test(head) || !sha.test(base))
    throw new WorkspaceError(422,"pr_unavailable");
  return {...target,head,base};
}

type Ticket = {link:string;revision:number;session:string;sectionRevision:number;expires:number;preview:PrPreview;file:string};
type Run = {controller:AbortController; interrupt:AbortController; timer?:NodeJS.Timeout;
  approvals?:ReviewApprovals;monitor?:ReturnType<typeof threadMonitor>};
const interruptible="('connecting','reviewing','writing')";
export const activePrStates="('connecting','reviewing','writing','stopping','checking')";

// Count approvals in acceptance order, including attempts outside the recent results page.
const sameChange="a.link=r.link AND a.base=r.base AND a.head=r.head AND a.digest=r.digest";
const projection=`r.id,r.link,r.created,r.status,r.base,r.head,r.digest,r.version,
  (SELECT a.id FROM pr_reviews a WHERE ${sameChange} ORDER BY a.rowid LIMIT 1) AS taskId,
  (SELECT count(*) FROM pr_reviews a WHERE ${sameChange} AND a.rowid<=r.rowid) AS attemptNumber,
  (SELECT c.id FROM sessions c WHERE c.id=r.session AND c.sectionId=l.section) AS session,
  l.url,s.id AS section,p.id AS project,p.name || ' / ' || s.name AS label`;
const sources=`FROM pr_reviews r JOIN section_web_links l ON r.link=l.id JOIN sections s ON s.id=l.section
  JOIN projects p ON p.id=s.projectId`;

export class PrReviews {
  private db:DatabaseSync;
  private tickets=new Map<string,Ticket>();
  private runs=new Map<string,Run>();
  constructor(db:DatabaseSync) {this.db=db;}
  close() {
    this.tickets.clear();
    for(const run of this.runs.values()) {
      clearTimeout(run.timer);
      run.controller.abort();
    }
    this.runs.clear();
  }
  private target(link:string,revision:number,session:string,sectionRevision:number) {
    const row=this.db.prepare(`SELECT l.url FROM section_web_links l JOIN sessions s ON s.sectionId=l.section
      WHERE l.id=? AND l.revision=? AND s.id=? AND s.sectionRevision=?`).get(link,revision,session,sectionRevision);
    if(!row || typeof row.url!=="string") throw changed();
    return row.url;
  }
  async preview(link:string,revision:number,session:string,sectionRevision:number):Promise<PrPreview> {
    const url=this.target(link,revision,session,sectionRevision);
    if(!pullRequest(url)) throw invalid();
    const {file,version}=await codexVersion();
    const {repo,base,head}=await refs(url);
    const response=await github(repo+"/compare/"+base+"..."+head,true);
    const diff=await boundedText(response,256*1024).catch(()=>"");
    if (!diff.startsWith("diff --git ") || diff.includes("\u0000") || diff.includes("\uFFFD"))
      throw new WorkspaceError(422,"pr_diff_invalid");
    if(this.target(link,revision,session,sectionRevision)!==url) throw changed();
    const ticket=randomUUID();
    const preview={ticket,url,head,base,version,diff,digest:createHash("sha256").update(diff).digest("hex")};
    for(const [id,row] of this.tickets) if(row.expires<=Date.now() || row.link===link) this.tickets.delete(id);
    if(this.tickets.size>=8) throw new WorkspaceError(409,"pr_busy");
    this.tickets.set(ticket,{link,revision,session,sectionRevision,expires:Date.now()+300000,preview,file});
    setTimeout(()=>this.tickets.delete(ticket),300000).unref();
    return preview;
  }

  start(link:string,ticket:string) {
    const offer=this.tickets.get(ticket);
    if(!offer || offer.link!==link || offer.expires<=Date.now()) throw changed();
    this.tickets.delete(ticket);
    const {preview,session,revision,sectionRevision}=offer;
    if(this.target(link,revision,session,sectionRevision)!==preview.url) throw changed();
    if(this.runs.size>=2 || this.db.prepare(`SELECT 1 FROM pr_reviews WHERE link=? AND status IN ${activePrStates}`).get(link))
      throw new WorkspaceError(409,"pr_busy");
    const id=randomUUID();
    this.db.prepare(`INSERT INTO pr_reviews(id,link,session,base,head,digest,version,created,status)
      VALUES(?,?,?,?,?,?,?,?,'connecting')`).run(id,link,session,preview.base,preview.head,preview.digest,preview.version,Date.now());
    const run={controller:new AbortController(),interrupt:new AbortController()};
    this.runs.set(id,run);
    void this.execute(id,offer,run);
    return id;
  }
  interrupt(link:string,id:string) {
    const run=this.runs.get(id);
    const row=run && this.db.prepare(`UPDATE pr_reviews SET status=CASE WHEN status='connecting'
      THEN 'interrupted' ELSE 'stopping' END WHERE link=? AND id=? AND status IN ${interruptible}
      RETURNING status`).get(link,id);
    if(!run || !row) throw new WorkspaceError(409,"pr_not_active");
    if(row.status==="interrupted") {
      // No turn has been sent. Abort the final preflight and prevent any late writes.
      this.runs.delete(id);
      run.controller.abort();
      return;
    }
    run.timer=setTimeout(()=>run.controller.abort(),12000).unref();
    run.interrupt.abort();
  }
  async refresh(link:string,id:string) {
    const row=this.db.prepare("SELECT status FROM pr_reviews WHERE link=? AND id=?").get(link,id);
    if(!row) throw new WorkspaceError(409,"pr_not_active");
    if(row.status==="reviewing" || row.status==="writing") await this.runs.get(id)?.monitor?.read();
    return this.records(link);
  }
  decline(link:string,id:string,request:string) {
    const approvals=this.runs.get(id)?.approvals;
    const active=approvals && this.db.prepare("SELECT 1 FROM pr_reviews WHERE link=? AND id=? AND status IN ('reviewing','writing')")
      .get(link,id);
    if(!active || !approvals?.decline(request)) throw new WorkspaceError(409,"pr_request_expired");
  }
  requestCount(){
    let count=0;
    for(const [id,run] of this.runs){
      const pending=run.approvals?.pending().length;
      if(pending && this.db.prepare("SELECT 1 FROM pr_reviews WHERE id=?").get(id)) count+=pending;
    }
    return count;
  }
  private async execute(id:string,offer:Ticket,run:Run) {
    const {link,preview,session,revision,sectionRevision,file}=offer;
    const signal=AbortSignal.any([run.controller.signal,AbortSignal.timeout(600000)]);
    let sent=false;
    const confirm=async()=>{
      signal.throwIfAborted();
      if(this.target(link,revision,session,sectionRevision)!==preview.url) throw changed();
      const current=await refs(preview.url,signal);
      signal.throwIfAborted();
      if(current.head!==preview.head || current.base!==preview.base ||
        this.target(link,revision,session,sectionRevision)!==preview.url) throw changed();
    };
    const update=(status:PrState,result?:PrResult)=>{
      if(!this.runs.has(id)) return;
      if(status==="reviewing") sent=true;
      this.db.prepare("UPDATE pr_reviews SET status=?,result=? WHERE id=?")
        .run(status,result ? JSON.stringify(result):null,id);
    };
    try {
      const cli=await codexVersion();
      if(cli.file!==file || cli.version!==preview.version) throw changed();
      const finish=await runCodex(file,preview,signal,update,confirm,run.interrupt.signal,
        (approvals,monitor)=>{run.approvals=approvals;run.monitor=monitor;});
      clearTimeout(run.timer);
      if(finish.status==="completed") {
        update("checking");
        await confirm();
        update("completed",finish.result);
      } else update(finish.status);
    } catch(error) {
      update(error instanceof WorkspaceError && error.message==="pr_changed" ? "changed" : sent ? "unknown" : "failed");
    } finally { clearTimeout(run.timer);this.runs.delete(id); }
  }

  tasks():PrTask[] {
    // Limit the candidates before looking up the history of each change.
    const priority=`r.status IN ${activePrStates} DESC,r.rowid DESC`;
    const tasks=this.db.prepare(`SELECT ${projection} ${sources}
      WHERE r.rowid IN (SELECT r.rowid FROM pr_reviews r ORDER BY ${priority} LIMIT 10)
      ORDER BY ${priority}`).all() as unknown as PrTask[];
    return tasks.filter(task=>pullRequest(task.url)).map(task=>{
      const requestCount=this.runs.get(task.id)?.approvals?.pending().length;
      return requestCount ? {...task,requestCount} : task;
    });
  }
  records(link:string):PrRecord[] {
    const rows=this.db.prepare(`SELECT ${projection},r.result ${sources}
      WHERE r.link=? ORDER BY r.rowid DESC LIMIT 10`).all(link);
    return rows.map(({result,...row})=>{
      const run=this.runs.get(String(row.id));
      const requests=run?.approvals?.pending(),remote=run?.monitor?.state;
      return {...row,...(remote && {remote}),...(requests?.length && {requests}),...(typeof result==="string" &&
        {result:validatedResult(result,String(row.head))})};
    }) as PrRecord[];
  }
}
