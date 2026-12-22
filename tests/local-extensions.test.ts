import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { ExtensionProcessError, runProcess } from "../apps/server/src/extension-process.ts";
import { LocalExtensions, verifiedSource } from "../apps/server/src/local-extensions.ts";
import { verifyQuoteTools } from "../apps/server/src/mcp-quote.ts";
import { extensionStopReason } from "../packages/contracts/src/extensions.ts";
import type { FileReference } from "../packages/contracts/src/workspace.ts";

test("배포 스크립트의 변경과 누락을 차단하고 줄바꿈 형식만 허용한다", t => {
  const root = mkdtempSync(join(tmpdir(), "ags-integrity-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const file = pathToFileURL(join(root, "sample.py"));
  const digest = createHash("sha256").update("# sample\n").digest("hex");
  assert.throws(() => verifiedSource(file, digest), /extension_integrity/);
  writeFileSync(file, "# sample\r\n");
  assert.equal(verifiedSource(file, digest), "# sample\n");
  writeFileSync(file, "# modified\n");
  assert.throws(() => verifiedSource(file, digest), /extension_integrity/);
});

test("JS 확장은 승인한 배포본과 가동 중인 발췌만 처리하며 실행 중에도 회수된다", async t => {
  const root = mkdtempSync(join(tmpdir(), "ags-extension-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const host = new LocalExtensions(root, "");
  const item = host.list().find(row => row.id === "word-rank");
  assert.ok(item?.available);
  const refs: FileReference[] = ["북쪽", "남쪽 정원"].map((text,i) => ({
    id: String(i), project:"예시", path:"sample.md", start:i+1, end:i+1, kind:"file", version:"v1", paused:false, text,
  }));
  const input = {ids:["0","1"], input:"정원", digest:item.digest};
  const run = async () => {
    const plan = {...input, activation:host.list().find(r=>r.id===item.id)?.activation};
    const ticket = host.prepare(item.id,"chat",plan,false);
    return host.run(item.id,{...plan,...ticket,approved:true},()=>refs,new AbortController().signal,"chat");
  };
  await assert.rejects(run(), /extension_disabled/);
  assert.throws(() => host.configure(item.id, {enabled:true,approved:true,digest:"old"}), /extension_consent/);
  const enable = () => host.configure(item.id, {digest:item.digest,approved:true,enabled:true});
  enable();
  assert.equal(new LocalExtensions(root, "").list().find(row => row.id === item.id)?.enabled, true);
  assert.deepEqual(await run(), {protocol:1,rows:[{id:"1",value:1},{id:"0",value:0}]});
  const pending = run();
  host.configure(item.id, {enabled:false});
  await assert.rejects(pending, /extension_stopped|extension_disabled/);
  await assert.rejects(run(), /extension_disabled/);
  enable();
  const stale = run();
  if (refs[0]) refs[0].paused = true;
  await assert.rejects(stale, /extension_selection/);
  await assert.rejects(run(), /extension_selection/);
  assert.throws(() => host.configure("unlisted", {...input,enabled:true}), /unknown_extension/);
});

test("확장 프로세스의 종료 오류와 8 KiB 초과를 구분하고 출력과 실행 인자를 숨긴다", async () => {
  const run = (code: string) => runProcess(process.execPath, ["-e", code], "PRIVATE_INPUT", new AbortController().signal);
  const output = (bytes: number) => `process.stdout.write("x".repeat(${bytes}))`;
  assert.equal((await run(output(8192))).length, 8192);
  for (const [code, reason] of [
    [output(8193), "output_limit"],
    ['process.stderr.write("PRIVATE_ERROR"); process.stdout.write("PRIVATE_OUTPUT"); process.exitCode=1', "exit_failed"],
  ] as const) {
    await assert.rejects(run(code), e => e instanceof ExtensionProcessError && e.status === 503 &&
      e.message === "extension_stopped" && e.reason === reason && !JSON.stringify(e).includes("PRIVATE"));
  }
  for (const data of [null, {error:"extension_stopped"}, {error:"extension_storage", reason:"timeout"},
    {error:"extension_stopped", reason:["timeout"]}, {error:"extension_stopped", reason:"PRIVATE_ERROR"}]) {
    assert.equal(extensionStopReason(data), undefined);
  }
});

test("동봉 도구의 5초 제한과 먼저 요청한 중단을 구분한다", async t => {
  const root = mkdtempSync(join(tmpdir(), "ags-extension-stop-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const host = new LocalExtensions(root, "");
  const ranker = host.list().find(item => item.id === "word-rank");
  assert.ok(ranker);
  host.configure(ranker.id, {enabled:true, approved:true, digest:ranker.digest});
  const refs: FileReference[] = [{id:"1", project:"예시", path:"a.md", start:1, end:1,
    kind:"file", version:"v1", paused:false, text:"정원"}];
  let limit: AbortController;
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.equal(ms, 5000);
    return limit.signal;
  });
  for (const cancelFirst of [false, true]) {
    limit = new AbortController();
    const caller = new AbortController();
    const plan = {digest:ranker.digest, activation:host.list().find(item => item.id === ranker.id)?.activation,
      ids:["1"], input:"정원"};
    const ticket = host.prepare(ranker.id, "chat", plan, false);
    const pending = host.run(ranker.id, {...plan, ...ticket, approved:true}, () => refs, caller.signal, "chat");
    if (cancelFirst) caller.abort();
    limit.abort();
    await assert.rejects(pending, e => e instanceof Error && e.message === "extension_stopped" &&
      (cancelFirst ? !("reason" in e) : e instanceof ExtensionProcessError && e.reason === "timeout"));
  }
});

test("매니페스트 설정은 승인과 별도로 보관하고 오래된 수정과 선언 밖 값을 거절한다", t => {
  const root = mkdtempSync(join(tmpdir(), "ags-args-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const host = new LocalExtensions(root, "");
  const [citation, ranker] = host.list();
  assert.ok(citation && ranker);
  writeFileSync(join(root, "extension-word-rank.approval"), ranker.sourceDigest);
  assert.equal(host.list()[1]?.enabled, false);
  const save = (item: typeof ranker, values: unknown) => host.saveArgs(item.id, {digest:item.digest, revision:item.revision, values});
  assert.throws(() => save(citation, {caseSensitive:0, occurrence:"last"}), /extension_args/);
  assert.throws(() => save(citation, {caseSensitive:false, occurrence:"any"}), /extension_args/);
  for (const bad of [{}, {...ranker.values, minWordLength:0}, {...ranker.values, ignoredWords:"x".repeat(201)},
    {...ranker.values, extra:true}]) assert.throws(() => save(ranker, bad), /extension_args/);
  const values = {minWordLength:3, ignoredWords:"정원"};
  save(ranker, values);
  assert.throws(() => save(ranker, ranker.values), /extension_settings_changed/);
  const restored = new LocalExtensions(root, "").list();
  assert.deepEqual(restored[1]?.values, values);
  assert.equal(restored[1]?.enabled, false);
  assert.deepEqual(restored[0]?.values, citation.values);
  const previous = "597aef75402bdad9d1587751c8a0f64cb6f875291f84890e792ab990bd6dcc21";
  writeFileSync(join(root,"extension-word-rank.approval"), previous);
  writeFileSync(join(root,"extension-word-rank.settings.json"), JSON.stringify({digest:previous,values}));
  const upgraded = new LocalExtensions(root, "").list()[1];
  assert.deepEqual(upgraded?.values,values);
  assert.equal(upgraded?.enabled,false);
});

test("요약은 허용된 순위 확장만 읽으며 결과 공개 전에도 선택을 재확인한다", async t => {
  const root = mkdtempSync(join(tmpdir(), "ags-ranker-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const host = new LocalExtensions(root, process.execPath);
  const [citation, ranker] = host.list();
  assert.ok(citation && ranker);
  for (const item of [citation, ranker]) host.configure(item.id, {enabled:true, approved:true, digest:item.digest});
  const request = {ids:["one"], input:"정원", scope:"summary"};
  let reads = 0;
  const source = {summaries: async () => {
    if (++reads > 1) throw new Error("memory_candidates_changed");
    return [{id:"one",text:"정원"}];
  }};
  const run = async (item: typeof ranker) => {
    const plan={...request,digest:item.digest,activation:host.list().find(row=>row.id===item.id)?.activation};
    const ticket=host.prepare(item.id,"chat",plan,true);
    return host.run(item.id,{...plan,...ticket,approved:true},source,new AbortController().signal,"chat");
  };
  await assert.rejects(run(citation), /extension_scope/);
  assert.equal(reads,0);
  await assert.rejects(run(ranker), /memory_candidates_changed/);
  assert.equal(reads,2);
});

test("수동 도구는 대화·설정·입력·선택에 묶인 승인만 한 번 사용하고 끄면 예전 요청을 버린다",async t=>{
  const root=mkdtempSync(join(tmpdir(),"ags-grant-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const host=new LocalExtensions(root,"");
  const id="word-rank";
  const item=()=>host.list().find(row=>row.id===id);
  const initial=item();
  assert.ok(initial && !initial.activation);
  const enable=()=>host.configure(id,{enabled:true,approved:true,digest:initial.digest});
  enable();
  const plan={digest:initial.digest,activation:item()?.activation,input:"정원",ids:["one"]};
  const prepare=()=>({...plan,...host.prepare(id,"chat",plan,false),approved:true});
  const run=(body:unknown,session="chat")=>host.run(id,body,()=>[],new AbortController().signal,session);
  assert.throws(()=>host.prepare(id,"chat",{...plan,permissions:["write"]},false),/extension_consent/);
  await assert.rejects(run({...plan,approved:true}),/extension_approval/);
  await assert.rejects(run(prepare(),"other"),/extension_approval/);
  for(const change of [{input:"다른 문구"},{ids:["two"]},{approved:false}]){
    const request=prepare();
    await assert.rejects(run({...request,...change}),/extension_approval/);
    await assert.rejects(run(request),/extension_approval/);
  }
  const beforeSettings=prepare();
  host.saveArgs(id,{revision:initial.revision,digest:initial.digest,values:{...initial.values,minWordLength:3}});
  await assert.rejects(run(beforeSettings),/extension_approval/);
  assert.throws(prepare,/extension_approval/);
  plan.activation=item()?.activation;
  const stale=prepare();
  host.configure(id,{enabled:false});
  assert.equal(item()?.activation,undefined);
  await assert.rejects(run(stale),/extension_disabled/);
  enable();
  assert.notEqual(item()?.activation,plan.activation);
  assert.throws(prepare,/extension_approval/);
  await assert.rejects(run(stale),/extension_approval/);
  const now=Date.now();
  const pending=host.prepare(id,"chat",{...plan,activation:item()?.activation},false);
  t.mock.method(Date,"now",()=>now+300_000);
  await assert.rejects(run({...plan,activation:item()?.activation,...pending,approved:true}),/extension_approval/);
});

test("MCP 목록에서 미등록 도구, 권한 추가, 인자 변경과 불완전한 목록을 거부한다",()=>{
  const tool={name:"find_quote",inputSchema:{
    type:"object",additionalProperties:false,required:["input","excerpts"],
    properties:{input:{type:"string"},excerpts:{type:"array",items:{type:"string"}}},
  }};
  verifyQuoteTools({tools:[tool]});
  for(const list of [{tools:[]},{tools:[tool,{name:"other"}]},{tools:[{...tool,permissions:["write"]}]},
    {tools:[{...tool,inputSchema:{...tool.inputSchema,additionalProperties:true}}]},{tools:[tool],nextCursor:"more"}]){
    assert.throws(()=>verifyQuoteTools(list),/extension_scope/);
  }
});

test("동봉 MCP 도구는 연결·활성화·실행을 구분하며 연결 해제 후 재승인해야 한다",async t=>{
  const root=mkdtempSync(join(tmpdir(),"ags-mcp-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const host=new LocalExtensions(root,"");
  const id="mcp-quote";
  const item=()=>host.list().find(row=>row.id===id);
  const plugin=item();
  assert.ok(plugin && !plugin.enabled && !plugin.connection && !plugin.activation);
  const {digest}=plugin;
  const signal=new AbortController().signal;
  const connect=()=>host.connect({connected:true,digest},signal);
  const enable=(connection?:string)=>host.configure(id,{enabled:true,approved:true,digest,connection});
  assert.throws(()=>enable(),/extension_connection/);
  await assert.rejects(host.connect({connected:true,digest,command:"invalid"},signal),/extension_consent/);
  await connect();
  const connection=item()?.connection;
  assert.ok(connection && !item()?.enabled && !item()?.activation);
  enable(connection);
  const plan={digest,activation:item()?.activation,input:"개장일은금요일",ids:["source"]};
  assert.ok(plan.activation);
  assert.throws(()=>host.prepare(id,"chat",{...plan,scope:"memory"},true),/extension_scope/);
  const approve=()=>({...plan,...host.prepare(id,"chat",plan,false),approved:true});
  const refs:FileReference[]=[{id:"source",project:"예시",path:"원문.md",kind:"file",version:"v1",paused:false,
    start:1,end:2,text:"일정표\n개장일은 금요일이다."}];
  const run=(body:unknown)=>host.run(id,body,()=>refs,signal,"chat");
  const request=approve();
  assert.deepEqual(await run(request),{protocol:1,rows:[{id:"source",value:1}]});
  await assert.rejects(run(request),/extension_approval/);
  let reads=0;
  await assert.rejects(host.run(id,approve(),()=>++reads===1 ? refs : [],signal,"chat"),/extension_selection/);
  assert.equal(reads,2);
  assert.equal(new LocalExtensions(root,"").list().find(row=>row.id===id)?.enabled,false);
  const stale=approve();
  const pending=assert.rejects(run(approve()),/extension_stopped|extension_disabled/);
  await host.connect({connected:false},signal);
  await pending;
  assert.equal(item()?.connection,undefined);
  assert.equal(item()?.activation,undefined);
  await assert.rejects(run(stale),/extension_disabled/);
  await connect();
  assert.throws(()=>enable(connection),/extension_connection/);
  enable(item()?.connection);
  await assert.rejects(run(stale),/extension_approval/);
  host.stop();
  assert.equal(item()?.connection,undefined);
});
