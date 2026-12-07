import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalExtensions } from "../apps/server/src/local-extensions.ts";
import { inspectPlugin } from "../apps/server/src/user-plugins.ts";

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
