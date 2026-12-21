import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalExtensions } from "../apps/server/src/local-extensions.ts";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { inspectPlugin } from "../apps/server/src/user-plugins.ts";

test("최근 순차 처리 결과는 사용 가능한 같은 지문의 완료 기록에서 본문 없이 최신 다섯 건만 고른다", t => {
  const directory = mkdtempSync(join(tmpdir(),"ags-workflow-results-"));
  const db = new SessionStore(join(directory,"sessions.sqlite"));
  t.after(() => { db.close(); rmSync(directory,{recursive:true,force:true}); });
  const extensions = new LocalExtensions(directory,"",db.workflowHistory);
  const example = JSON.parse(readFileSync(new URL("../examples/extensions/review-workflow.ags.json",import.meta.url),"utf8"));
  example.workflow.steps.push({id:"trim",kind:"trim-text",input:"review"});
  const source = JSON.stringify(example);
  const {digest,manifest} = inspectPlugin(source);
  const scope = {plugin:manifest.id,digest,title:manifest.name};
  extensions.install({source,digest,reviewed:true});
  const enable = () => extensions.configure(manifest.id,{enabled:true,approved:true,digest});
  enable();
  const save = (fingerprint=digest, status:"completed"|"failed"="completed", withCalls=true) => {
    const id = randomUUID();
    db.workflowHistory.save({...scope,digest:fingerprint},{id,status,index:status === "completed" ? 3 : 1,
      text:"비공개 결과",target:{provider:"mock",model:""},destination:"비공개 목적지"},1,null,
      withCalls ? {taskId:id,calls:[{stepId:"review",index:1,status,approvedAt:Date.now()}]} : undefined);
    return id;
  };
  const ids = Array.from({length:7},()=>save());
  save(digest,"failed");
  save(digest,"completed",false);
  for (let i=0;i<6;i++) save("different");
  const rows = extensions.workflowResults();
  assert.deepEqual(rows.map(row=>row.runId),ids.slice(-5).reverse());
  const first = rows[0];
  assert.ok(first);
  assert.deepEqual(Object.keys(first).sort(),["title","workflowPath","runId","stepId","index","stepCount","status","updated"].sort());
  assert.deepEqual([first.index,first.stepId,first.stepCount,first.status],[1,"review",3,"completed"]);
  assert.doesNotMatch(JSON.stringify(rows), /비공개/);
  extensions.configure(manifest.id,{enabled:false});
  assert.deepEqual(extensions.workflowResults(),[]);
  enable();
  assert.notEqual(extensions.workflowResults()[0]?.workflowPath,first.workflowPath);
  extensions.remove(manifest.id,{digest});
  assert.deepEqual(extensions.workflowResults(),[]);
});
