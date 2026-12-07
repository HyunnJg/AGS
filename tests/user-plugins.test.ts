import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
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
  assert.throws(() => inspectPlugin(source), /workflow_preview_only/);
  assert.ok(inspect({timeoutSeconds: 1, steps: [steps[0]]}, ["input:read"]));
  const four = [...steps, {id:"three", kind:"trim-text", input:"review"}, {id:"four", kind:"trim-text", input:"three"}];
  assert.ok(inspect({timeoutSeconds: 120, steps: four}));
  for (const timeoutSeconds of [0, 121, 1.5, "60"]) assert.throws(() => inspect({timeoutSeconds, steps}));
  for (const invalidSteps of [[], [...four, {id:"five", kind:"trim-text", input:"four"}],
    [{...steps[0], id:"input"}], [steps[1]], [steps[0], {...steps[1], id:"clean"}],
    [steps[0], {...steps[1], input:"input"}], [{...steps[0], kind:"unknown"}],
    [{...steps[0], script:"extra"}]]) assert.throws(() => inspect({timeoutSeconds: 60, steps: invalidSteps}));
  for (const permissions of [[], ["input:read"], ["models:invoke", "models:invoke"],
    [...meta.permissions, "draft:insert"]]) assert.throws(() => inspect(meta.workflow, permissions));
  assert.throws(() => inspect({steps:[steps[0]], timeoutSeconds:1}, meta.permissions));
});
