import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Connections } from "../apps/server/src/connections.ts";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { isMediaRequest, type MediaRequest } from "../packages/contracts/src/media.ts";

test("수신 중단 뒤 늦은 성공을 무시하고 재시작해도 원래 대화·설정으로만 재실행한다", async t=>{
  const dir = mkdtempSync(join(tmpdir(),"ags-media-"));
  const path = join(dir,"sessions.sqlite");
  let db = new SessionStore(path);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const connections = new Connections(dir,{});
  const first = Promise.withResolvers<string>();
  let calls = 0;
  t.mock.method(connections,"imageGenerator",()=>async ()=>++calls === 1 ? first.promise : "AQ==");
  const section = db.addSection(db.addProject("전시"),"입구");
  const chat = db.create(undefined,section);
  const other = db.create(undefined,section);
  const prompt = "달빛".repeat(70)+" 원문 끝";
  const approvedImage = {id:randomUUID(),sha256:"a".repeat(64)};
  const original: MediaRequest = {id:randomUUID(),session:chat.id,revision:1,model:"gpt-image-2",prompt,preview:prompt,references:[],approvedImage};
  const start = (body:MediaRequest)=>db.images.start(body,[],connections,5000,()=>"AQ==");
  start(original);
  start({...original,aspectRatio:"1:1"});
  start({...original,options:{quality:"auto"}});
  start({...original,options:{quality:"auto",size:"1024x1024"}});
  assert.throws(()=>start({...original,options:{quality:"auto",size:"2048x2048"}}),/image_request_changed/);
  assert.throws(()=>start({...original,options:{quality:"low"}}),/image_request_changed/);
  assert.throws(()=>start({...original,aspectRatio:"3:2"}),/image_request_changed/);
  assert.throws(()=>db.images.settings(original.id),/media_settings_unavailable/);
  db.images.stop(original.id);
  first.resolve("AQ==");
  await new Promise(resolve=>setImmediate(resolve));
  assert.throws(()=>db.images.result(original.id),/image_unavailable/);
  db.close(); db = new SessionStore(path);
  assert.equal(db.images.list()[0]?.status,"interrupted");
  assert.deepEqual(db.images.settings(original.id),{model:"gpt-image-2",format:"PNG 1장 · 1024 × 1024",prompt,references:[],referenceImage:approvedImage});
  const retry = {...original,id:randomUUID(),approvedRetryOf:original.id};
  assert.throws(()=>start({...retry,replacesModel:"gpt-image-1-mini"}),/media_retry_changed/);
  assert.throws(()=>start({...retry,aspectRatio:"2:3"}),/media_retry_changed/);
  assert.throws(()=>start({...retry,options:{quality:"auto",size:"2048x2048"}}),/media_retry_changed/);
  assert.throws(()=>start({...retry,options:{quality:"medium"}}),/media_retry_changed/);
  assert.ok(isMediaRequest(retry,"image"));
  assert.equal(isMediaRequest({...retry,approvedRetryOf:"not-an-id"},"image"),false);
  assert.equal(isMediaRequest({...retry,id:original.id},"image"),false);
  for (const patch of [{session:other.id},{model:"gpt-image-2.6-flare" as const},{prompt:"다른 문구",preview:"다른 문구"},
    {approvedImage:undefined},{approvedImage:{...approvedImage,id:randomUUID()}},{references:[randomUUID()]}]) {
    assert.throws(()=>start({...retry,...patch}),/media_retry_changed/);
  }
  start(retry); start(retry);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(db.images.list().map(row=>row.status),["completed","interrupted"]);
  assert.deepEqual(db.images.list().map(row=>row.attempt),[
    {taskId:original.id,parent:original.id},{taskId:original.id,parent:null},
  ]);
  assert.ok(db.images.tasks().every(row=>!("attempt" in row)));
  assert.throws(()=>start({...retry,id:randomUUID(),approvedRetryOf:retry.id}),/media_retry_changed/);
  db.changeSessionSection(chat.id,null,section,0);
  assert.ok(db.images.list().every(row=>row.originUnavailable && !row.attempt));
  assert.throws(()=>start({...retry,id:randomUUID()}),/media_retry_changed/);
  db.deleteSession(chat.id,db.prepareDeletion(chat.id).confirmation);
  assert.ok(db.images.list().every(row=>row.sessionId === null && row.originUnavailable && !row.attempt));
  assert.throws(()=>start({...retry,id:randomUUID(),session:""}),/media_retry_changed/);
  assert.equal(calls,2);
});

test("미디어 재실행은 승인한 부모만 연결하고 백업 복원 뒤에도 같은 입력의 새 작업과 구분한다",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"ags-media-attempts-"));
  const source = join(dir,"source"), target = join(dir,"restored"), backup = join(dir,"work.ags-backup");
  mkdirSync(source);
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const db = new SessionStore(join(source,"sessions.sqlite"));
  const connections = new Connections(source,{});
  const generate = t.mock.method(connections,"imageGenerator",()=>async ()=>{throw new Error("offline");});
  const prompt = "반복".repeat(61)+"비공개 끝";
  const base:MediaRequest = {id:randomUUID(),session:"",model:"gpt-image-2",revision:1,prompt,preview:prompt,references:[]};
  const start = async (request:MediaRequest)=>{
    db.images.start(request,[],connections,5000,()=>"");
    await new Promise(resolve=>setImmediate(resolve));
  };
  const retry = {...base,id:randomUUID(),approvedRetryOf:base.id};
  const branch = {...retry,id:randomUUID()};
  const child = {...retry,id:randomUUID(),approvedRetryOf:retry.id};
  const reuse = {...base,id:randomUUID()};
  assert.equal(isMediaRequest({...reuse,retryOf:base.id},"image"),false);
  assert.equal(isMediaRequest({...reuse,attempt:{taskId:base.id,parent:base.id}},"image"),false);
  try {
    await start(base);
    assert.equal(db.images.list()[0]?.attempt,undefined);
    await start(retry); await start(retry); await start(reuse); await start(child); await start(branch);
  } finally { db.close(); }
  for (const args of [["export",backup],["restore",backup,target]]) {
    execFileSync(process.execPath,["scripts/state-backup.ts",...args],{env:{...process.env,AGS_STATE_DIR:source}});
  }
  const restored = new SessionStore(join(target,"sessions.sqlite"));
  const rows = restored.images.list();
  try { assert.deepEqual(restored.images.settings(child.id),restored.images.settings(base.id)); }
  finally { restored.close(); }
  assert.deepEqual(rows.map(row=>[row.id,row.attempt]),[
    [branch.id,{taskId:base.id,parent:base.id}],
    [child.id,{taskId:base.id,parent:retry.id}],
    [reuse.id,undefined],
    [retry.id,{taskId:base.id,parent:base.id}],
    [base.id,{taskId:base.id,parent:null}],
  ]);
  assert.doesNotMatch(JSON.stringify(rows),/비공개 끝|approvedRetryOf/);
  assert.equal(generate.mock.callCount(),5);
});

test("직접 입력한 이미지 해상도는 재시작해도 유지되고 같은 비율의 다른 크기로 재실행할 수 없다",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"ags-size-"));
  const path = join(dir,"sessions.sqlite");
  let db = new SessionStore(path);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const connections = new Connections(dir,{});
  const sizes:string[] = [];
  t.mock.method(connections,"imageGenerator",(_revision:number,size:string)=>async ()=>{
    sizes.push(size);
    if (sizes.length===1) throw new Error("failed");
    return "AQ==";
  });
  const original:MediaRequest = {id:randomUUID(),session:"",model:"gpt-image-2",revision:1,
    prompt:"풍경",preview:"풍경",references:[],aspectRatio:"4:3",options:{quality:"auto",size:"1280x960"}};
  const start = (r:MediaRequest)=>db.images.start(r,[],connections,5000,()=>"");
  start(original);
  await new Promise(resolve=>setImmediate(resolve));
  db.close();db = new SessionStore(path);
  assert.equal(db.images.settings(original.id).format,"PNG 1장 · 1280 × 960");
  assert.equal(db.images.list()[0]?.aspectRatio,"4:3");
  assert.deepEqual(db.images.list()[0]?.options,original.options);
  const retry = {...original,id:randomUUID(),approvedRetryOf:original.id};
  assert.throws(()=>start({...retry,options:{quality:"auto",size:"1536x1152"}}),/media_retry_changed/);
  start(retry);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(db.images.list()[0]?.status,"completed");
  assert.deepEqual(sizes,["1280x960","1280x960"]);
});

test("지원 종료 모델을 명시한 재실행만 원래 입력으로 새 모델에 보내며 재승인을 재사용하지 않는다",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"ags-replace-model-"));
  const path = join(dir,"sessions.sqlite");
  new SessionStore(path).close();
  const retired = "gpt-image-1-mini";
  const id = randomUUID();
  const prompt = "유리 온실의 새벽";
  const settings = {model:retired,prompt,format:"PNG 1장 · 1024 × 1024",references:[]};
  const fixture = new DatabaseSync(path);
  try {
    fixture.prepare("INSERT INTO image_jobs VALUES(?,?,?,?,?,?,?)").run(id,"fixture",retired,prompt,1,"interrupted",null);
    fixture.prepare("INSERT INTO media_details(kind,jobId,settings) VALUES('image',?,?)").run(id,JSON.stringify(settings));
  } finally {fixture.close();}
  const db = new SessionStore(path);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const connections = new Connections(dir,{});
  const calls:string[] = [];
  t.mock.method(connections,"imageGenerator",()=>async (model:string)=>{ calls.push(model); return "AQ=="; });
  const start = (body:MediaRequest)=>db.images.start(body,[],connections,5000,()=>"");
  const request:MediaRequest = {id:randomUUID(),session:"",revision:2,model:"gpt-image-2",prompt,preview:prompt,references:[],approvedRetryOf:id};
  const retry:MediaRequest = {...request,replacesModel:retired};
  assert.ok(isMediaRequest(retry,"image"));
  assert.equal(isMediaRequest({...retry,approvedRetryOf:undefined},"image"),false);
  for (const replacesModel of [null,"gpt-image-2","unknown",true])
    assert.equal(isMediaRequest({...retry,replacesModel},"image"),false);
  assert.equal(isMediaRequest({...retry,model:"gemini-omni-1.2-flash"},"video"),false);
  assert.throws(()=>start(request),/media_retry_changed/);
  assert.throws(()=>start({...retry,options:{quality:"medium"}}),/media_retry_changed/);
  assert.throws(()=>start({...retry,aspectRatio:"3:2"}),/media_retry_changed/);
  assert.throws(()=>start({...retry,prompt:"다른 문구",preview:"다른 문구"}),/media_retry_changed/);
  assert.deepEqual(calls,[]);
  start(retry);
  await new Promise(resolve=>setImmediate(resolve));
  start(retry);
  assert.throws(()=>start(request),/image_request_changed/);
  assert.throws(()=>start({...retry,model:"gpt-image-2.6-flare"}),/image_request_changed/);
  assert.deepEqual(calls,["gpt-image-2"]);
  assert.deepEqual(db.images.settings(id),settings);
  assert.deepEqual(db.images.settings(retry.id),{...settings,model:retry.model});
  assert.deepEqual(db.images.list()[0]?.attempt,{taskId:id,parent:id});
});

test("세로 영상은 재시작 뒤에도 같은 비율로만 재실행하고 목록에 문구 전체를 싣지 않는다",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"ags-portrait-"));
  const path = join(dir,"sessions.sqlite");
  let db = new SessionStore(path);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const connections = new Connections(dir,{});
  const generator = t.mock.method(connections,"videoGenerator",()=>async ()=>{throw new Error("offline");});
  const prompt = "기획".repeat(70)+"비공개 뒷부분";
  const original:MediaRequest = {id:randomUUID(),session:"",revision:2,model:"gemini-omni-1.2-flash",
    prompt,preview:prompt,references:[],aspectRatio:"9:16"};
  const start = (body:MediaRequest)=>db.videos.start(body,[],connections,5000,()=>"");
  start(original);
  await new Promise(resolve=>setImmediate(resolve));
  db.close(); db = new SessionStore(path);
  start(original);
  start({...original,options:{durationSeconds:4,resolution:"720p"}});
  assert.throws(()=>start({...original,aspectRatio:"16:9"}),/video_request_changed/);
  const jobs = db.videos.list();
  assert.equal(jobs[0]?.status,"failed");
  assert.equal(jobs[0]?.aspectRatio,"9:16");
  assert.doesNotMatch(JSON.stringify(jobs),/비공개 뒷부분/);
  assert.equal(db.videos.settings(original.id).format,"MP4 4초 · 720p · 9:16");
  assert.equal(db.videos.settings(original.id).aspectRatio,"9:16");
  const retry = {...original,approvedRetryOf:original.id,id:randomUUID()};
  assert.throws(()=>start({...retry,aspectRatio:"16:9"}),/media_retry_changed/);
  start(retry);
  await new Promise(resolve=>setImmediate(resolve));
  db.close(); db = new SessionStore(path);
  assert.deepEqual(db.videos.list().map(row=>row.attempt),[
    {taskId:original.id,parent:original.id},{taskId:original.id,parent:null},
  ]);
  assert.equal(generator.mock.callCount(),2);
});

test("영상의 길이와 해상도를 각각 요청 ID와 재실행 승인에 묶고 재시작해도 복원한다",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"ags-video-output-"));
  const path = join(dir,"sessions.sqlite");
  let db = new SessionStore(path);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const connections = new Connections(dir,{});
  const generator = t.mock.method(connections,"videoGenerator",()=>async ()=>{throw new Error("offline");});
  const original:MediaRequest = {id:randomUUID(),session:"",revision:2,model:"gemini-omni-1.2-flash",
    prompt:"밤하늘",preview:"밤하늘",references:[],aspectRatio:"9:16",options:{durationSeconds:15,resolution:"4k"}};
  const start = (body:MediaRequest)=>db.videos.start(body,[],connections,5000,()=>"");
  start(original);
  await new Promise(resolve=>setImmediate(resolve));
  db.close(); db = new SessionStore(path);
  const retry = {...original,approvedRetryOf:original.id,id:randomUUID()};
  for (const options of [{durationSeconds:4,resolution:"4k"},{durationSeconds:15,resolution:"720p"},undefined] as const) {
    assert.throws(()=>start({...original,options}),/video_request_changed/);
    assert.throws(()=>start({...retry,options}),/media_retry_changed/);
  }
  assert.deepEqual(db.videos.list()[0]?.options,original.options);
  assert.deepEqual(db.videos.settings(original.id).options,original.options);
  start({...original,options:{resolution:"4k",durationSeconds:15}});
  start(retry);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(generator.mock.callCount(),2);
});
