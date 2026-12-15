import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createChatServer } from "../apps/server/src/server.ts";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { mediaInputLimit } from "../packages/contracts/src/media.ts";

test("채택 기록은 같은 범위의 채택작·원본·절차·승인을 다시 확인하고 절차 삭제 후에도 남는다",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"ags-adopt-"));
  const file=join(dir,"sessions.sqlite");
  const setup=new SessionStore(file);
  const project=setup.addProject("전시");
  const section=setup.addSection(project,"홍보");
  const chat=setup.create(undefined,section);
  const next=setup.create(undefined,section);
  const other=setup.create(undefined,setup.addSection(project,"준비"));
  setup.close();
  const db=new DatabaseSync(file);
  const image=randomUUID(),video=randomUUID();
  const png=Buffer.from("synthetic");
  // A valid free box takes this synthetic clip over the external review limit.
  const padding=Buffer.alloc(mediaInputLimit);
  padding.writeUInt32BE(padding.length);
  padding.write("free",4);
  const clip=Buffer.concat([readFileSync(new URL("./fixtures/indigo.mp4",import.meta.url)),padding]);
  const hash=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
  mkdirSync(join(dir,"videos"));
  const path=join(dir,"videos",video+".mp4");
  writeFileSync(path,clip);
  db.prepare("INSERT INTO image_jobs VALUES(?,?,?,?,?,?,?)").run(image,"key","gpt-image-2","그림",1,"completed",png.toString("base64"));
  db.prepare("INSERT INTO video_jobs VALUES(?,?,?,?,?,?,?)").run(video,"key","gemini-omni-1.2-flash","영상",2,"completed",clip.length);
  for (const [kind,id] of [["image",image],["video",video]] as const)
    db.prepare("INSERT INTO media_origins VALUES(?,?,?,?,?)").run(kind,id,chat.id,section,project);
  db.close();
  const store=new SessionStore(file);
  const token="local-test-".repeat(4);
  const server=createChatServer(token,undefined,undefined,store,undefined,{stateDirectory:dir});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();store.close();rmSync(dir,{recursive:true,force:true});});
  const address=server.address();
  assert.ok(address && typeof address==="object");
  const api=(method:string,route:string,data?:unknown)=>fetch(`http://127.0.0.1:${address.port}/api/${route}`,{
    method,headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify(data),
  });
  const skills="settings/skills";
  const {digest}=await (await api("POST",skills+"/preview",{example:true})).json();
  const [installed]=await (await api("POST",skills,{example:true,reviewed:true,digest})).json();
  const [active]=await (await api("PUT",skills+"/"+installed.id,{enabled:true})).json();
  const route="images/"+image+"/adoptions";
  const payload={session:next.id,skillId:active.id,digest,step:3,reason:" 일정이 선명함 ",remaining:"날짜 확인",
    sha256:hash(png),reviewId:null,approved:true};
  const post=(changes:object)=>api("POST",route,{...payload,...changes});
  assert.equal((await post({})).status,409);
  store.images.select(image,{adopted:true});
  for (const change of [{approved:false},{reason:" "},{remaining:"x".repeat(1001)},{step:-1},{script:"run"}])
    assert.equal((await post(change)).status,400);
  for (const change of [{session:other.id},{skillId:installed.id},{step:1},{digest:"a".repeat(64)},
    {sha256:"0".repeat(64)},{reviewId:randomUUID()}]) assert.equal((await post(change)).status,409);
  const read=async()=> (await api("GET",route)).json();
  assert.deepEqual(await read(),[]);
  assert.ok((await post({})).ok);
  assert.ok((await post({})).ok);
  const rows=await read();
  assert.equal(rows.length,1);
  assert.equal(rows[0].reason,"일정이 선명함");
  assert.equal(rows[0].remaining,payload.remaining);
  assert.equal(rows[0].digest,digest);
  assert.doesNotMatch(JSON.stringify(rows),/설정|권한|synthetic|skillId/);
  assert.ok((await post({reason:"인쇄용으로도 채택"})).ok);
  const updated=await read();
  assert.equal(updated[0].reason,"인쇄용으로도 채택");
  assert.deepEqual(updated.slice(1),rows);
  store.videos.select(video,{adopted:true});
  const videoRoute="videos/"+video+"/adoptions";
  const record=()=>api("POST",videoRoute,{...payload,sha256:hash(clip)});
  assert.ok((await record()).ok);
  assert.throws(()=>store.videos.checkedInput(next,{kind:"video",id:video,sha256:hash(clip)},"review_media_unavailable"),
    {status:409,message:"review_media_unavailable"});
  const changed=Buffer.from(clip);
  changed.writeUInt8(changed.readUInt8(changed.length-1)^1,changed.length-1);
  writeFileSync(path,changed);
  assert.equal((await record()).status,409);
  assert.equal((await (await api("GET",videoRoute)).json()).length,1);
  const [off]=await (await api("PUT",skills+"/"+active.id,{enabled:false})).json();
  assert.equal((await post({reason:"꺼진 절차"})).status,409);
  assert.ok((await api("DELETE",skills+"/"+off.id,{confirmed:true})).ok);
  assert.equal((await post({reason:"삭제한 절차"})).status,409);
  store.images.select(image,{adopted:false});
  assert.deepEqual(await read(),updated);
});
