import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { registeredModels, WorkspaceApprovals } from "../apps/server/src/workspace-models.ts";
import { inspectPlugin } from "../apps/server/src/user-plugins.ts";

const target = {provider:"openai",model:"registered"} as const;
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
  const preview = () => approvals.preview("ticket",{target,input:" 첫 줄\n둘째 줄 "},[target],() => ({revision:7,destination:""}));
  assert.throws(() => approvals.preview("ticket",{target,input:" "},[target],() => ({revision:7,destination:""})), /workspace_call_input/);
  assert.throws(() => approvals.preview("ticket",{target,input:"질문"},[],() => ({revision:7,destination:""})), /workspace_model_changed/);
  const approved = {approved:true,approval:preview().approval};
  assert.throws(() => approvals.take("other",approved,[target],()=>7), /workspace_call_approval/);
  assert.throws(() => approvals.take("ticket",{...approved,input:"다른 질문"},[target],()=>7), /workspace_call_approval/);
  assert.throws(() => approvals.take("ticket",{...approved,approved:false},[target],()=>7), /workspace_call_approval/);
  assert.equal(approvals.take("ticket",approved,[target],()=>7).input," 첫 줄\n둘째 줄 ");
  assert.throws(() => approvals.take("ticket",approved,[target],()=>7), /workspace_call_approval/);
  assert.throws(() => approvals.take("ticket",{...approved,approval:preview().approval},[target],()=>8), /workspace_model_changed/);
  assert.throws(() => approvals.take("ticket",{...approved,approval:preview().approval},[],()=>7), /workspace_model_changed/);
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
