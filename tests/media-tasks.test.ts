import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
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
  assert.throws(()=>db.images.settings(original.id),/media_settings_unavailable/);
  db.images.stop(original.id);
  first.resolve("AQ==");
  await new Promise(resolve=>setImmediate(resolve));
  assert.throws(()=>db.images.result(original.id),/image_unavailable/);
  db.close(); db = new SessionStore(path);
  assert.equal(db.images.list()[0]?.status,"interrupted");
  assert.deepEqual(db.images.settings(original.id),{model:"gpt-image-2",format:"PNG 1장 · 1024 × 1024",prompt,references:[],referenceImage:approvedImage});
  const retry = {...original,id:randomUUID(),approvedRetryOf:original.id};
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
  assert.throws(()=>start({...retry,id:randomUUID(),approvedRetryOf:retry.id}),/media_retry_changed/);
  db.changeSessionSection(chat.id,null,section,0);
  assert.throws(()=>start({...retry,id:randomUUID()}),/media_retry_changed/);
  assert.equal(calls,2);
});
