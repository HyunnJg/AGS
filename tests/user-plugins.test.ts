import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { WorkflowRuns } from "../apps/server/src/workflow-runs.ts";
import { LocalExtensions } from "../apps/server/src/local-extensions.ts";
import { inspectPlugin, previewPlugin } from "../apps/server/src/user-plugins.ts";

const example = readFileSync(new URL("../examples/extensions/user-prefix.js",import.meta.url),"utf8");
const {manifest} = inspectPlugin(example);
function file(args: unknown[], extra = {}) {
  const {id,name,version,description,slots,permissions} = manifest;
  return "/* @ags-plugin " + JSON.stringify({id,name,version,description,slots,permissions,args,...extra}) +
    " */\nfunction display(text) { return text; }";
}
test("플러그인 선언은 지원하는 권한과 유효한 전역 설정만 허용한다",() => {
  const base = {label:"설정",description:"표시 설정"};
  const args = [
    ...manifest.args, {...base,key:"limit",type:"number",min:1,max:8,default:3},
    {...base,key:"active",type:"boolean",default:true},
    {...base,key:"mode",type:"select",options:[{label:"간단히",value:"short"}],default:"short"},
  ];
  assert.equal(inspectPlugin(file(args)).manifest.args.length,4);
  for (const source of [
    file([...args,...args]),file([{...base,key:"constructor",type:"boolean",default:true}]),
    file([{...args[1],default:88}]),file([{...args[3],default:"missing"}]),
    file([],{permissions:["reply-display:read","input:read"]}),file([],{runtime:"Python"}),
    file([],{id:"citation"}), file([],{id:"user-../copy"}),file([]) + " ".repeat(32768),
  ]) assert.throws(() => inspectPlugin(source));
});

test("작업실 바로가기는 검증한 표시 정보만 저장하며 권한·티켓을 추가하지 않는다", t => {
  const directory = mkdtempSync(join(tmpdir(),"ags-workspace-shortcut-"));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const legacy = JSON.parse(readFileSync(new URL("../examples/extensions/research-notes.ags.json",import.meta.url),"utf8"));
  const shortcut = {placement:"both",label:"자료 조사",order:10};
  const build = (value:unknown) => JSON.stringify({...legacy,shortcut:value});
  for (const value of [null,{},[],{...shortcut,placement:"settings"},{...shortcut,label:" "},
    {...shortcut,label:"조사\u202e노트"},{...shortcut,label:"a".repeat(65)},{...shortcut,order:-1},
    {...shortcut,order:100},{...shortcut,order:0.5},{...shortcut,url:"https://example.org"}])
    assert.throws(() => inspectPlugin(build(value)));
  assert.throws(() => inspectPlugin(file([],{shortcut})));
  const source = build(shortcut);
  const {digest,manifest:{id,permissions}} = inspectPlugin(source);
  assert.deepEqual(permissions,["plugin-storage:readwrite"]);
  const store = new LocalExtensions(directory);
  const entry = () => store.list().find(item => item.id === id);
  store.install({source,digest,reviewed:true});
  assert.deepEqual(entry()?.values,shortcut);
  assert.equal(entry()?.workspaceRecords,undefined);
  const updated = {placement:"rail",label:"탐색",order:0};
  const revision = entry()?.revision;
  assert.throws(() => store.saveArgs(id,{digest,revision,values:{...updated,label:"\n"}}),/extension_args/);
  store.saveArgs(id,{digest,revision,values:updated});
  assert.throws(() => store.saveArgs(id,{digest,revision,values:shortcut}),/extension_settings_changed/);
  assert.equal(entry()?.workspaceRecords,undefined);
  store.configure(id,{enabled:true,approved:true,digest});
  const reopened = new LocalExtensions(directory).list().find(item => item.id === id);
  assert.deepEqual(reopened?.values,updated);
  assert.ok(reopened?.workspaceRecords);
  assert.equal(reopened.workspaceModels,undefined);
  store.remove(id,{digest});
  const original = build(undefined);
  const oldDigest = inspectPlugin(original).digest;
  store.install({source:original,digest:oldDigest,reviewed:true});
  assert.equal(entry()?.values.placement,"hidden");
  writeFileSync(join(directory,`extension-${id}.settings.json`),JSON.stringify({digest:oldDigest,values:{}}));
  assert.equal(entry()?.values.placement,"hidden");
});

test("작업실 기록은 승인한 패키지에만 저장되고 비활성화·재시작·삭제에 따라 접근이 바뀐다", t => {
  const directory = mkdtempSync(join(tmpdir(),"ags-workspace-package-"));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const source = readFileSync(new URL("../examples/extensions/research-notes.ags.json",import.meta.url),"utf8");
  const meta = JSON.parse(source);
  for (const changes of [{format:2}, {fields:[]}, {permissions:["draft:insert"]}, {fields:[meta.fields[0],meta.fields[0]]},
    {fields:[{key:"constructor",label:"제목"}]}, {script:"extra"}]) {
    assert.throws(() => inspectPlugin(JSON.stringify({...meta,...changes})));
  }
  let store = new LocalExtensions(directory);
  const {digest,manifest:{id}} = inspectPlugin(source);
  const install = () => store.install({source,digest,reviewed:true}).find(x => x.id === id);
  const enable = (key = id, fingerprint = digest) => {
    const rows = store.configure(key,{enabled:true,digest:fingerprint,approved:true});
    const ticket = rows.find(x => x.id === key)?.workspaceRecords?.split("/").pop();
    assert.ok(ticket);
    return ticket;
  };
  assert.equal(install()?.workspaceRecords,undefined);
  assert.throws(() => store.install({source:example.replaceAll("user-prefix",id),digest:inspectPlugin(example.replaceAll("user-prefix",id)).digest,reviewed:true}));
  const ticket = enable();
  const row = {id:"11111111-1111-4111-8111-111111111111",values:{topic:"비교",findings:"결과",questions:""}};
  assert.deepEqual(store.workspaceRecords(id,ticket,"PUT",row),[row]);
  assert.deepEqual(store.workspaceRecords(id,ticket,"PUT",row),[row]);
  assert.throws(() => store.workspaceRecords(id,ticket,"PUT",{...row,values:{...row.values,topic:"다른 기록"}}));
  assert.throws(() => store.workspaceRecords(id,ticket,"PUT",{...row,values:{topic:"비교"}}));
  const secondSource = source.replace(id,"user-other");
  const second = inspectPlugin(secondSource);
  store.install({source:secondSource,digest:second.digest,reviewed:true});
  const otherTicket = enable("user-other",second.digest);
  assert.deepEqual(store.workspaceRecords("user-other",otherTicket,"GET"),[]);
  assert.throws(() => store.workspaceRecords("user-other",ticket,"GET"));
  assert.throws(() => store.workspaceRecords(id,ticket,"DELETE",{id:""}));
  assert.throws(() => store.workspaceRecords(id,ticket,"PUT",{...row,values:{...row.values,findings:"긴".repeat(4001)}}));
  assert.deepEqual(store.workspaceRecords(id,ticket,"GET"),[row]);
  store.configure(id,{enabled:false});
  assert.throws(() => store.workspaceRecords(id,ticket,"PUT",row));
  const renewed = enable();
  assert.deepEqual(store.workspaceRecords(id,renewed,"GET"),[row]);
  store = new LocalExtensions(directory);
  assert.throws(() => store.workspaceRecords(id,renewed,"GET"));
  store.remove(id,{digest}); install();
  assert.deepEqual(store.workspaceRecords(id,enable(),"GET"),[]);
});

test("패널 슬롯은 독립된 승인을 받아야 하고 끄거나 삭제하면 티켓을 회수한다", t => {
  const source = readFileSync(new URL("../examples/extensions/user-prompt-helper.js",import.meta.url),"utf8");
  const {manifest,digest} = inspectPlugin(source);
  const id = manifest.id;
  for (const changed of [source.replace("draft:insert","reply-display:read"), source.replace('"panel"', '"panel","display"'),
    source.replace('"draft:insert"','"draft:insert","input:read"')]) assert.throws(() => inspectPlugin(changed));
  const directory = mkdtempSync(join(tmpdir(),"ags-panel-"));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const store = new LocalExtensions(directory);
  const install = () => store.install({source,digest,reviewed:true}).find(item => item.id === id);
  const toggle = (enabled:boolean) => store.configure(id,{enabled,digest,approved:enabled}).find(item => item.id === id);
  assert.equal(install()?.panelFrame,undefined);
  assert.throws(() => store.configure(id,{enabled:true,digest}));
  const row = toggle(true);
  assert.ok(row?.panelFrame && row.panelScript && !row.displayScript && !row.displayFrame);
  const ticket = row.panelFrame.split("/").pop()!;
  assert.equal(store.browserSource(id,ticket,"panel-script"),source.replaceAll("\r\n","\n"));
  assert.throws(() => store.browserSource(id,ticket,"display-script"));
  toggle(false);
  assert.throws(() => store.browserSource(id,ticket,"panel-frame"));
  const fresh = toggle(true)?.panelScript?.split("/").pop();
  assert.ok(fresh && fresh !== ticket);
  store.remove(id,{digest});
  assert.throws(() => store.browserSource(id,fresh,"panel-script"));
  assert.equal(install()?.enabled,false);
});

test("손상된 사용자 사본만 사용할 수 없고 삭제 후 다시 등록할 수 있다",t => {
  const directory = mkdtempSync(join(tmpdir(),"ags-user-plugin-"));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const store = new LocalExtensions(directory);
  const {digest,source} = inspectPlugin(example);
  const install = () => store.install({source,digest,reviewed:true});
  install();
  const item = store.configure(manifest.id,{enabled:true,digest,approved:true}).find(row => row.id === manifest.id);
  assert.ok(item?.displayScript);
  writeFileSync(join(directory,"plugin-user-prefix.js"),"invalid");
  const catalog = store.list();
  const damaged = catalog.find(row => row.id === manifest.id);
  assert.ok(damaged && !damaged.enabled && !damaged.available && !damaged.displayScript);
  assert.ok(catalog.find(row => row.id === "task-list")?.available);
  assert.throws(() => store.remove(manifest.id,{digest}));
  store.remove(manifest.id,{digest:damaged.digest});
  assert.equal(install().find(row => row.id === manifest.id)?.enabled,false);
});

test("순차 처리 미리보기는 유한한 직렬 단계와 그에 필요한 권한만 허용한다", () => {
  const source = readFileSync(new URL("../examples/extensions/review-workflow.ags.json", import.meta.url), "utf8");
  const meta = JSON.parse(source);
  const {steps} = meta.workflow;
  function inspect(workflow: unknown, permissions = meta.permissions) {
    return previewPlugin(JSON.stringify({...meta, workflow, permissions})).manifest;
  }
  const result = previewPlugin(source);
  assert.ok("workflow" in result.manifest);
  assert.deepEqual(result.manifest.workflow, meta.workflow);
  assert.equal(previewPlugin("\uFEFF" + result.source.replaceAll("\n", "\r\n")).digest, result.digest);
  assert.deepEqual(inspectPlugin(source).manifest.workflow, meta.workflow);
  assert.ok(inspect({timeoutSeconds: 1, steps: [steps[0]]}, ["input:read"]));
  const four = [...steps, {id:"three", kind:"trim-text", input:"review"}, {id:"four", kind:"trim-text", input:"three"}];
  assert.ok(inspect({timeoutSeconds: 120, steps: four}));
  for (const timeoutSeconds of [0, 121, 1.5, "60"]) assert.throws(() => inspect({timeoutSeconds, steps}));
  for (const invalidSteps of [[], [...four, {id:"five", kind:"trim-text", input:"four"}],
    [{...steps[0], id:"input"}], [steps[1]], [steps[0], {...steps[1], id:"clean"}],
    [steps[0], {...steps[1], input:"input"}], [{...steps[0], kind:"unknown"}],
    [{...steps[0], instruction:"숨은 지시"}], [steps[0], {...steps[1], instruction:"길".repeat(321)}],
    [{...steps[0], script:"extra"}]]) assert.throws(() => inspect({timeoutSeconds: 60, steps: invalidSteps}));
  for (const permissions of [[], ["input:read"], ["models:invoke", "models:invoke"],
    [...meta.permissions, "draft:insert"]]) assert.throws(() => inspect(meta.workflow, permissions));
  assert.throws(() => inspect({steps:[steps[0]], timeoutSeconds:1}, meta.permissions));
});

test("순차 실행은 전체 시간 제한과 권한 회수를 따르고 다른 연결로 전송하지 않는다", async t => {
  t.mock.timers.enable({apis:["Date","setTimeout"]});
  const runs = new WorkflowRuns(1000);
  const plan = {steps:[{id:"one",kind:"model-call" as const,input:"input"}], timeoutSeconds:60};
  const model = {target:{provider:"mock" as const,model:""}, revision:1, destination:""};
  let released = 0;
  const grant = new AbortController();
  const lease = {signal:grant.signal, release:() => { released++; }};
  const start = () => runs.start("ticket",plan,"입력",model,lease);
  const unexpected = async () => { throw new Error("unexpected model request"); };
  const changed = start();
  assert.throws(() => runs.invoke("ticket",changed.id,"one",{...model,revision:2},unexpected), /workspace_model_changed/);
  const timed = start();
  t.mock.timers.tick(1000);
  assert.equal(timed.status,"timeout");
  assert.throws(() => runs.invoke("ticket",timed.id,"one",model,unexpected));
  const revoked = start();
  let seen:AbortSignal | undefined;
  const late = Promise.withResolvers<{ok:true; answer:string; limited:boolean}>();
  runs.invoke("ticket",revoked.id,"one",model,async (_input,_target,signal) => { seen = signal; return late.promise; });
  grant.abort();
  assert.ok(seen?.aborted);
  late.resolve({ok:true,answer:"늦은 결과",limited:false});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(revoked.status,"cancelled");
  assert.equal(revoked.index,0);
  assert.equal(released,3);
  t.mock.timers.tick(120_000);
  assert.equal(runs.current("ticket"),null);
});

test("실패 단계 재개는 이전 승인을 소비하고 입력·연결·권한과 보관 기한을 지킨다", async t => {
  t.mock.timers.enable({apis:["Date","setTimeout"]});
  const runs = new WorkflowRuns(1000);
  const plan = {steps:[{id:"check",kind:"model-call" as const,input:"input",instruction:"검토"},
    {id:"final",kind:"model-call" as const,input:"check",instruction:"마무리"}], timeoutSeconds:1};
  const model = {target:{provider:"mock" as const,model:""}, revision:1, destination:""};
  const inputs:string[] = [];
  const grant = new AbortController();
  let active = false;
  const reserve = () => {
    assert.equal(active,false);
    active = true;
    return {signal:grant.signal,release:() => { assert.equal(active,true); active = false; }};
  };
  const fail = async (text:string) => { inputs.push(text); return {ok:false as const,error:"일시적 오류"}; };
  const start = runs.start("ticket",plan,"입력",model,reserve());
  runs.invoke("ticket",start.id,"check",model,fail);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1100);
  assert.equal(start.status,"failed");
  const retry = (id:string, conn = model) => runs.invoke("ticket",id,"check",conn,fail,reserve);
  assert.throws(() => retry(start.id,{...model,revision:2}), /workspace_model_changed/);
  assert.equal(active,false);
  const again = retry(start.id);
  assert.notEqual(again.id,start.id);
  assert.throws(() => retry(start.id), /workflow_changed/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(again.status,"failed");
  assert.throws(() => retry(start.id), /workflow_changed/);
  const resumed = runs.invoke("ticket",again.id,"check",model,async text => {
    inputs.push(text); return {ok:true,answer:"확인함",limited:false};
  },reserve);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(inputs,Array(3).fill("검토\n\n입력"));
  assert.equal(resumed.status,"awaiting");
  assert.equal(resumed.index,1);
  assert.equal(resumed.text,"마무리\n\n확인함");
  grant.abort();
  assert.equal(resumed.status,"cancelled");
  assert.throws(() => retry(resumed.id), /workflow_changed/);

  for (const cancel of [true,false]) {
    const lease = () => ({signal:new AbortController().signal, release:() => {}});
    const run = runs.start("ticket",plan,"문구",model,lease());
    runs.invoke("ticket",run.id,"check",model,fail);
    await new Promise(resolve => setImmediate(resolve));
    if (cancel) runs.stop("ticket",run.id);
    else t.mock.timers.tick(120_000);
    assert.throws(() => retry(run.id), /workflow_changed/);
  }
});

test("순차 처리의 승인과 호출 로그는 시도별로 분리하고 이전 결과와 연결한다", async t => {
  const directory = mkdtempSync(join(tmpdir(),"ags-workflow-trace-"));
  const db = new SessionStore(join(directory,"sessions.sqlite"));
  t.after(() => { db.close(); rmSync(directory,{recursive:true,force:true}); });
  const history = db.workflowHistory;
  const runs = new WorkflowRuns(60_000,history);
  const scope = {plugin:"user-test",digest:"test",title:"test"};
  const plan = {steps:[{id:"review",kind:"model-call" as const,input:"input"},
    {id:"final",kind:"model-call" as const,input:"review"}],timeoutSeconds:60};
  const model = {target:{provider:"mock" as const,model:""},revision:1,destination:""};
  const reserve = () => ({signal:new AbortController().signal,release:()=>{}});
  const read = (id:string) => history.read(scope,id).trace;
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const first = runs.start("ticket",plan,"private input",model,reserve(),scope);
  assert.deepEqual(read(first.id),{taskId:first.id,calls:[]});
  assert.throws(() => runs.invoke("ticket",first.id,"final",model,async () => assert.fail()));
  const log = db.startCall("workflow",model.target,null);
  assert.ok(log);
  runs.invoke("ticket",first.id,"review",model,async () => {
    log.finish("completed");
    return {ok:true,answer:"private reply",limited:false,logId:log.id};
  });
  await tick();
  runs.invoke("ticket",first.id,"final",model,async () => ({ok:false,error:"private error"}));
  await tick();
  const original = read(first.id);
  assert.deepEqual(original?.calls.map(c => [c.index,c.stepId,c.status,c.logId]),
    [[0,"review","completed",log.id],[1,"final","failed",undefined]]);
  assert.ok(original?.calls.every(c => Number.isSafeInteger(c.approvedAt)));
  assert.doesNotMatch(JSON.stringify([original,history.list(scope)]),/private|ticket/);
  const retry = runs.invoke("ticket",first.id,"final",model,async () => ({ok:false,error:"timeout",timedOut:true}),reserve);
  await tick();
  assert.deepEqual(read(first.id),original);
  assert.equal(read(retry.id)?.taskId,first.id);
  assert.deepEqual(read(retry.id)?.calls.map(c => [c.stepId,c.status]),[["final","timeout"]]);
  const restored = runs.restore("other",scope,plan,retry.id,() => model,reserve);
  assert.deepEqual(read(restored.id),{taskId:first.id,calls:[]});
  const late = Promise.withResolvers<{ok:true;answer:string;limited:boolean}>();
  runs.invoke("other",restored.id,"final",model,() => late.promise);
  runs.stop("other",restored.id);
  late.resolve({ok:true,answer:"late",limited:false});
  await tick();
  assert.deepEqual(read(restored.id)?.calls.map(c => c.status),["cancelled"]);
  db.clearCallLogs();
  assert.equal(read(first.id)?.calls[0]?.logId,undefined);
  assert.equal(read(first.id)?.calls[0]?.status,"completed");

  // A synchronous write of the approval can outlast the deadline before the timer fires.
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const slow=runs.start("slow",plan,"입력",model,reserve(),scope);
  const save=history.save.bind(history);
  t.mock.method(history,"save",(...args:Parameters<typeof save>)=>{
    save(...args);
    if (args[1].status==="running") now+=60_000;
  });
  let sent=false;
  runs.invoke("slow",slow.id,"review",model,async()=>{ sent=true; return {ok:false,error:"unexpected"}; });
  assert.equal(sent,false);
  assert.equal(slow.status,"timeout");
  assert.deepEqual(read(slow.id)?.calls.map(c=>[c.status,c.logId]),[["timeout",undefined]]);
});

test("실행 이력은 패키지·지문별로 격리하고 최근 100회와 기록 접근 수명을 지킨다", t => {
  const directory = mkdtempSync(join(tmpdir(),"ags-workflow-history-"));
  const db = new SessionStore(join(directory,"sessions.sqlite"));
  t.after(() => { db.close(); rmSync(directory,{recursive:true,force:true}); });
  const history = db.workflowHistory;
  const source = readFileSync(new URL("../examples/extensions/review-workflow.ags.json",import.meta.url),"utf8");
  const {digest,manifest} = inspectPlugin(source);
  const plugin = manifest.id, scope = {plugin,digest,title:manifest.name};
  const extensions = new LocalExtensions(directory,"",history);
  const install = () => extensions.install({source,digest,reviewed:true});
  install();
  extensions.configure(plugin,{enabled:true,approved:true,digest});
  const row = {status:"failed" as const, index:1, text:"전송할 문구", target:{provider:"mock" as const,model:""}, destination:""};
  for (let i=0;i<=100;i++) history.save(scope,{...row,id:String(i)},1,null);
  assert.equal(history.list(scope).length,100);
  assert.equal(history.list(scope)[0]?.id,"100");
  assert.throws(() => history.read(scope,"0"));
  assert.throws(() => history.read({...scope,plugin:"user-other"},"100"));
  assert.throws(() => history.read({...scope,digest:"different"},"100"));
  assert.ok(history.read(scope,"100").canRestore);
  assert.equal(history.read(scope,"100").trace,undefined);
  const candidates = extensions.recoveryTasks();
  assert.equal(candidates.length,100);
  assert.deepEqual(Object.keys(candidates[0] ?? {}).sort(),
    ["title","workflowPath","runId","stepId","index","stepCount","status","updated"].sort());
  assert.equal(candidates[0]?.runId,"100");
  const runs = new WorkflowRuns(60_000,history);
  const plan = manifest.workflow;
  assert.ok(plan);
  assert.throws(() => runs.restore("new-ticket",scope,plan,"100",
    () => ({target:row.target,revision:2,destination:""}), () => assert.fail("changed model acquired a lease")),
    /workspace_model_changed/);
  extensions.configure(plugin,{enabled:false});
  assert.equal(history.read(scope,"100").canRestore,false);
  assert.deepEqual(extensions.recoveryTasks(),[]);
  extensions.remove(plugin,{digest}); install();
  assert.deepEqual(history.list(scope),[]);
});
