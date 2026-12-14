import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { LocalExtensions } from "../apps/server/src/local-extensions.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import test from "node:test";
import { registeredModels, WorkspaceApprovals } from "../apps/server/src/workspace-models.ts";
import { inspectPlugin } from "../apps/server/src/user-plugins.ts";

const target = {provider:"openai",model:"registered"} as const;
test("승인 거절과 기한 만료 후에는 작업실이 같은 내용을 다시 전송할 수 없다", t=>{
  const approvals=new WorkspaceApprovals();
  const connection=()=>({revision:7,destination:""});
  const issue=()=>approvals.preview("work",{target,input:"보낼 문구"},[target],connection)[0]?.approval;
  const take=(approval:string|undefined,approved=true)=>approvals.take("work",{approval,approved},[target],connection);
  const denied=issue();
  assert.deepEqual(take(denied,false),[]);
  assert.throws(()=>take(denied),/workspace_call_approval/);
  const expired=issue();
  const now=Date.now();
  t.mock.method(Date,"now",()=>now+120_000);
  assert.throws(()=>take(expired),/workspace_call_approval/);
});

test("작업실은 연결된 대화 모델의 기본값과 등록값만 조회한다", () => {
  const models = registeredModels([
    {id:"openai",enabled:true,defaultModel:"default"},
    {id:"gemini",enabled:false,defaultModel:"offline"},
    {id:"voyage",enabled:true,defaultModel:"embedding"},
    {id:"mock",enabled:true,defaultModel:""},
  ], [target,target,{provider:"openai",model:"default"},{provider:"gemini",model:"offline"}]);
  assert.deepEqual(models,[{provider:"openai",model:"default"},target,{provider:"mock",model:""}]);
});

test("호출 승인은 작업실·입력·모델·연결에 묶이고 한 번만 소비된다", () => {
  const approvals = new WorkspaceApprovals();
  const connection=()=>({revision:7,destination:""});
  const preview = () => approvals.preview("ticket",{target,input:" 첫 줄\n둘째 줄 "},[target],connection)[0]?.approval;
  assert.throws(() => approvals.preview("ticket",{target,input:" "},[target],connection), /workspace_call_input/);
  assert.throws(() => approvals.preview("ticket",{target,input:"질문"},[],connection), /workspace_model_changed/);
  const approved = {approved:true,approval:preview()};
  assert.throws(() => approvals.take("other",approved,[target],connection), /workspace_call_approval/);
  assert.throws(() => approvals.take("ticket",{...approved,input:"다른 질문"},[target],connection), /workspace_call_approval/);
  assert.equal(approvals.take("ticket",approved,[target],connection)[0]?.input," 첫 줄\n둘째 줄 ");
  assert.throws(() => approvals.take("ticket",approved,[target],connection), /workspace_call_approval/);
  for (const current of [{revision:8,destination:""},{revision:7,destination:"https://changed.invalid"}])
    assert.throws(()=>approvals.take("ticket",{...approved,approval:preview()},[target],()=>current),/workspace_model_changed/);
  assert.throws(() => approvals.take("ticket",{...approved,approval:preview()},[],connection), /workspace_model_changed/);
});

test("두 모델은 같은 미리보기의 순서와 대상을 유지하고 하나라도 바뀌면 두 승인 모두 만료된다", () => {
  const approvals = new WorkspaceApprovals();
  const other = {...target,model:"other"};
  const choices = [target,other];
  const connection=()=>({revision:0,destination:""});
  const pair=()=>approvals.preview("work",{targets:choices,input:"질문"},choices,connection,true).map(p=>p.approval);
  const take=(tokens:unknown[],approved=true)=>approvals.take("work",{approved,approvals:tokens},choices,connection,true);
  assert.throws(()=>approvals.preview("work",{target,input:"질문"},choices,connection,true),/workspace_call_input/);
  assert.throws(()=>approvals.preview("work",{targets:[other,other],input:"질문"},choices,connection,true),/workspace_call_input/);
  const tokens=pair(), more=pair();
  assert.throws(()=>take([tokens[0],more[1]]),/workspace_call_approval/);
  assert.throws(()=>take(tokens.toReversed()),/workspace_call_approval/);
  assert.throws(()=>approvals.take("work",{approved:true,approval:tokens[0]},choices,connection),/workspace_call_approval/);
  assert.deepEqual(take(tokens).map(p=>p.target),choices);
  assert.throws(()=>take(tokens),/workspace_call_approval/);
  assert.deepEqual(take(more,false),[]);
  assert.throws(()=>take(more),/workspace_call_approval/);
  const changed=pair();
  assert.throws(()=>approvals.take("work",{approved:true,approvals:changed},[other],connection,true),/workspace_model_changed/);
  assert.throws(()=>take(changed),/workspace_call_approval/);
  const source = JSON.parse(readFileSync("examples/extensions/model-comparison.ags.json","utf8"));
  assert.equal(inspectPlugin(JSON.stringify(source)).manifest.modelCall?.targetCount,2);
  source.modelCall.targetCount = 3;
  assert.throws(() => inspectPlugin(JSON.stringify(source)));
});

test("비교 기록은 두 모델과 채택한 원문을 검증하고 긴 답변을 잘라내지 않는다", t => {
  const dir = mkdtempSync(join(tmpdir(),"ags-model-comparison-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const store = new LocalExtensions(dir);
  const source = readFileSync("examples/extensions/model-comparison.ags.json","utf8");
  const {manifest:{id},digest} = inspectPlugin(source);
  store.install({source,digest,reviewed:true});
  const ticket = store.configure(id,{enabled:true,approved:true,digest}).find(item => item.id === id)?.workspaceRecords?.split("/").pop();
  assert.ok(ticket);
  const answer = "답".repeat(16_000);
  const row = {id:randomUUID(),values:{title:"긴 답변",question:"질문",answer,reason:"근거"},
    comparison:{selected:0,outcomes:[
      {target,result:{ok:true,answer,limited:true}},
      {target:{provider:"mock",model:""},result:{ok:false,error:"합성 오류"}},
    ]}};
  const put = (body:unknown) => store.workspaceRecords(id,ticket,"PUT",body);
  assert.deepEqual(put(row),[row]);
  assert.deepEqual(put(row),[row]);
  assert.throws(() => put({...row,values:{...row.values,answer:"다른 원문"}}),/workspace_record/);
  assert.throws(() => put({...row,comparison:{...row.comparison,selected:1}}),/workspace_record/);
  assert.throws(() => put({...row,comparison:{...row.comparison,outcomes:Array(2).fill(row.comparison.outcomes[0])}}),/workspace_record/);
  assert.throws(() => put({...row,comparison:undefined}),/workspace_record/);
  assert.deepEqual(store.workspaceRecords(id,ticket,"GET"),[row]);
});

test("모델 호출 작업실에는 명시적 권한과 서로 다른 유효한 필드가 필요하다", () => {
  const pkg = JSON.parse(readFileSync("examples/extensions/question-check.ags.json","utf8"));
  const inspect = (changes:object) => inspectPlugin(JSON.stringify({...pkg,...changes}));
  assert.deepEqual(inspect({}).manifest.modelCall,pkg.modelCall);
  assert.ok(inspect({}).manifest.permissions.includes("draft:insert"));
  const previous = inspect({permissions:["models:invoke","plugin-storage:readwrite"]});
  assert.ok(previous.manifest.modelCall && !previous.manifest.permissions.includes("draft:insert"));
  for (const extra of ["models:invoke","other"]) {
    assert.throws(() => inspect({permissions:[...pkg.permissions,extra]}));
  }
  assert.throws(() => inspect({modelCall:undefined,permissions:["plugin-storage:readwrite","draft:insert"]}));
  assert.throws(() => inspect({permissions:["plugin-storage:readwrite"]}));
  assert.throws(() => inspect({modelCall:undefined}));
  for (const outputField of ["unknown","title","question"]) {
    assert.throws(() => inspect({modelCall:{inputField:"question",outputField}}));
  }
});
