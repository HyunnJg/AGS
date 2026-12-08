import type { DatabaseSync } from "node:sqlite";
import type { WorkflowHistoryItem, WorkflowRun } from "../../../packages/contracts/src/extensions.ts";
import { WorkspaceError } from "./workspace-files.ts";

export interface WorkflowScope {plugin:string; digest:string; title:string}

export class WorkflowHistory {
  private db:DatabaseSync;
  constructor(db:DatabaseSync) { this.db = db; }

  save(scope:WorkflowScope, state:WorkflowRun, revision:number, parent:string | null) {
    const now = Date.now();
    this.db.prepare(`INSERT INTO workflow_history(id,plugin,digest,parent,started,updated,status,stepIndex,snapshot,revision)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,status=excluded.status,
      stepIndex=excluded.stepIndex,snapshot=excluded.snapshot`)
      .run(state.id,scope.plugin,scope.digest,parent,now,now,state.status,state.index,JSON.stringify(state),revision);
  }

  list(scope:WorkflowScope) {
    return this.db.prepare(`SELECT id,started,updated,status,stepIndex AS "index",parent,substr(json_extract(snapshot,'$.text'),1,48) AS excerpt FROM workflow_history
      WHERE plugin=? AND digest=? ORDER BY rowid DESC`).all(scope.plugin,scope.digest) as unknown as WorkflowHistoryItem[];
  }

  read(scope:WorkflowScope, id:unknown) {
    if (typeof id !== "string") throw new WorkspaceError(400,"workflow_changed");
    const row = this.db.prepare(`SELECT snapshot,status,revision,
      (blocked=0 AND status IN ('failed','interrupted','paused') AND
        NOT EXISTS(SELECT 1 FROM workflow_history child WHERE child.parent=h.id)) AS restorable
      FROM workflow_history h WHERE plugin=? AND digest=? AND id=?`).get(scope.plugin,scope.digest,id);
    if (!row) throw new WorkspaceError(404,"workflow_changed");
    const run:WorkflowRun = {...JSON.parse(String(row.snapshot)),status:row.status};
    return {run,canRestore:!!row.restorable,revision:Number(row.revision)};
  }

  revoke(plugin:string) {
    this.db.prepare("UPDATE workflow_history SET blocked=1 WHERE plugin=?").run(plugin);
  }

  remove(plugin:string) {
    this.db.prepare("DELETE FROM workflow_history WHERE plugin=?").run(plugin);
  }
}
