import type { DatabaseSync } from "node:sqlite";
import type { WorkflowHistoryItem, WorkflowRecoveryTask, WorkflowRun, WorkflowTrace } from "../../../packages/contracts/src/extensions.ts";
import { WorkspaceError } from "./workspace-files.ts";

export interface WorkflowScope {plugin:string; digest:string; title:string}

type RecoveryRow = Pick<WorkflowRecoveryTask, "runId" | "index" | "status" | "updated"> & {plugin:string; digest:string};
type ResultRow = Omit<RecoveryRow,"status" | "index"> & {stepCount:number};
const restorable = `h.blocked=0 AND h.status IN ('failed','interrupted','paused') AND
  h.id NOT IN (SELECT parent FROM workflow_history WHERE parent IS NOT NULL)`;

export class WorkflowHistory {
  private db:DatabaseSync;
  constructor(db:DatabaseSync) { this.db = db; }

  save(scope:WorkflowScope, state:WorkflowRun, revision:number, parent:string | null, trace?:WorkflowTrace) {
    const now = Date.now();
    this.db.prepare(`INSERT INTO workflow_history(id,plugin,digest,parent,started,updated,status,stepIndex,snapshot,revision)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,status=excluded.status,
      stepIndex=excluded.stepIndex,snapshot=excluded.snapshot`)
      .run(state.id,scope.plugin,scope.digest,parent,now,now,state.status,state.index,JSON.stringify({...state,trace}),revision);
  }

  list(scope:WorkflowScope) {
    return this.db.prepare(`SELECT id,started,updated,status,stepIndex AS "index",parent,json_extract(snapshot,'$.trace.taskId') AS taskId FROM workflow_history
      WHERE plugin=? AND digest=? ORDER BY rowid DESC`).all(scope.plugin,scope.digest) as unknown as WorkflowHistoryItem[];
  }

  recoverable() {
    return this.db.prepare(`SELECT plugin,digest,id AS runId,stepIndex AS "index",status,updated
      FROM workflow_history h WHERE ${restorable} ORDER BY updated DESC,rowid DESC`).all() as unknown as RecoveryRow[];
  }

  completed() {
    // Keep polling cheap. Check the journal only for eligible candidates until the list is full.
    return this.db.prepare(`SELECT plugin,digest,id AS runId,stepIndex AS stepCount,updated
      FROM workflow_history WHERE status='completed' ORDER BY updated DESC,rowid DESC`).all() as unknown as ResultRow[];
  }

  completedCall(runId:string, index:number, stepId:string) {
    return !!this.db.prepare(`SELECT 1 FROM workflow_history WHERE id=?
      AND json_extract(snapshot,'$.trace.calls[#-1].index')=?
      AND json_extract(snapshot,'$.trace.calls[#-1].stepId')=?
      AND json_extract(snapshot,'$.trace.calls[#-1].status')='completed'`).get(runId,index,stepId);
  }

  read(scope:WorkflowScope, id:unknown) {
    if (typeof id !== "string") throw new WorkspaceError(400,"workflow_changed");
    const row = this.db.prepare(`SELECT snapshot,status,revision,(${restorable}) AS restorable
      FROM workflow_history h WHERE plugin=? AND digest=? AND id=?`).get(scope.plugin,scope.digest,id);
    if (!row) throw new WorkspaceError(404,"workflow_changed");
    const {trace,...run}:WorkflowRun & {trace?:WorkflowTrace} = JSON.parse(String(row.snapshot));
    // Startup recovery updates the SQL status without rewriting any saved inputs.
    run.status = row.status as WorkflowRun["status"];
    if (trace) {
      const retained = this.db.prepare(`SELECT 1 FROM call_log WHERE id=? AND json_extract(summary,'$.kind')='workflow'`);
      for (const call of trace.calls) {
        if (call.status === "running" && run.status === "interrupted") call.status = "interrupted";
        if (call.logId && !retained.get(call.logId)) delete call.logId;
      }
    }
    return {run,trace,canRestore:!!row.restorable,revision:Number(row.revision)};
  }

  revoke(plugin:string) {
    this.db.prepare("UPDATE workflow_history SET blocked=1 WHERE plugin=?").run(plugin);
  }

  remove(plugin:string) {
    this.db.prepare("DELETE FROM workflow_history WHERE plugin=?").run(plugin);
  }
}
