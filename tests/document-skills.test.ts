import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createChatServer } from "../apps/server/src/server.ts";
import { SessionStore } from "../apps/server/src/sessions.ts";

async function setup(t:TestContext, seed?:(db:SessionStore)=>void) {
  const directory = mkdtempSync(join(tmpdir(),"ags-document-skill-"));
  const db = new SessionStore(join(directory,"sessions.sqlite"));
  seed?.(db);
  const token = "local-test-".repeat(4);
  const server = createChatServer(token,undefined,undefined,db,undefined,{stateDirectory:directory});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{
    server.closeAllConnections();
    server.close();
    db.close();
    rmSync(directory,{recursive:true,force:true});
  });
  const address=server.address();
  assert.ok(address && typeof address==="object");
  return (method:string,path="",data?:unknown)=>fetch(`http://127.0.0.1:${address.port}/api/settings/skills${path}`,{
    method, headers:{authorization:"Bearer "+token,"content-type":"application/json"},
    body:JSON.stringify(data),
  });
}

const file={file:"SKILL.md",source:`---
name: proof-check
description: 교정 대조가 필요할 때
---
# 교정 절차

## 원본 확인
- **입력** 교정지
- **결과** 확인표
- **권한** 없음
`};

test("미리보기와 설치는 실행 권한을 부여하지 않고 검색에는 켜진 절차의 소개만 반환한다",async t=>{
  const api=await setup(t);
  const preview=await api("POST","/preview",file);
  assert.equal(preview.status,200);
  const {digest,steps,origin}=await preview.json();
  assert.equal(origin,"local");
  assert.deepEqual(steps,[{title:"원본 확인",input:"교정지",output:"확인표",permission:"없음"}]);
  assert.deepEqual(await (await api("GET")).json(),[]);
  const choice={...file,reviewed:true,digest};
  assert.equal((await api("POST","",{...choice,reviewed:false})).status,400);
  assert.equal((await api("POST","",{...choice,source:file.source+"\n"})).status,409);
  assert.equal((await api("POST","",{...choice,enabled:true})).status,400);
  const saved=await api("POST","",choice);
  assert.equal(saved.status,201);
  const [item]=await saved.json();
  assert.equal(item.enabled,false);
  assert.equal((await api("POST","",choice)).status,409);
  assert.deepEqual(await (await api("GET","?enabled=1")).json(),[]);
  assert.equal((await api("GET","/"+item.id)).status,409);
  const [active]=await (await api("PUT","/"+item.id,{enabled:true})).json();
  const list=await (await api("GET","?enabled=1")).json();
  assert.equal(list[0].name,"proof-check");
  assert.doesNotMatch(JSON.stringify(list),/교정지|확인표|steps|source/);
  assert.deepEqual((await (await api("GET","/"+active.id)).json()).steps,steps);
  const [off]=await (await api("PUT","/"+active.id,{enabled:false})).json();
  assert.equal((await api("GET","/"+active.id)).status,409);
  assert.equal((await api("DELETE","/"+off.id,{confirmed:false})).status,400);
  assert.deepEqual(await (await api("DELETE","/"+off.id,{confirmed:true})).json(),[]);
  await api("POST","",choice);
  assert.equal((await api("PUT","/"+item.id,{enabled:true})).status,409);
});

test("저장한 절차 위치는 같은 섹션에서만 이어지고 오래된 화면은 다른 위치를 덮어쓰지 못한다",async t=>{
  let sectionId="",session="",next="",other="",solo="",unrelated="";
  const api=await setup(t,db=>{
    const project=db.addProject("전시");
    sectionId=db.addSection(project,"홍보");
    session=db.create(undefined,sectionId).id;
    next=db.create(undefined,sectionId).id;
    other=db.create(undefined,db.addSection(project,"기획")).id;
    solo=db.create().id;
    unrelated=db.create().id;
  });
  const {digest}=await (await api("POST","/preview",{example:true})).json();
  const install=async()=>{
    const [item]=await (await api("POST","",{example:true,digest,reviewed:true})).json();
    const [enabled]=await (await api("PUT","/"+item.id,{enabled:true})).json();
    return enabled.id;
  };
  const id=await install();
  const payload={session,sectionId,digest,step:1,previous:null};
  const set=(changes:object)=>api("PUT","/"+id+"/position",{...payload,...changes});
  const list=async(chat:string)=>(await (await api("GET","?enabled=1&session="+chat)).json())[0];
  for (const change of [{step:-1},{step:4},{step:1.5},{approved:true},{text:"보내지 않을 발췌"},{previous:false}])
    assert.equal((await set(change)).status,400);
  for (const change of [{digest:"0".repeat(64)},{session:other},{sectionId:null}])
    assert.equal((await set(change)).status,409);
  assert.ok((await set({})).ok);
  const summary=await list(next);
  assert.equal(summary.resumeStep,1);
  assert.doesNotMatch(JSON.stringify(summary),/steps|positions|sectionId|session|영상 생성 비용/);
  assert.equal((await list(other)).resumeStep,undefined);
  assert.equal((await (await api("GET","?enabled=1")).json())[0].resumeStep,undefined);
  assert.equal((await (await api("GET","/"+id+"?session="+next)).json()).resumeStep,1);
  assert.equal((await set({step:0})).status,409);
  assert.ok((await set({session:next,previous:1,step:0})).ok);
  assert.equal((await set({previous:1,step:null})).status,409);
  assert.equal((await list(session)).resumeStep,0);
  assert.ok((await set({session:solo,sectionId:null,step:2})).ok);
  assert.equal((await list(solo)).resumeStep,2);
  assert.equal((await list(unrelated)).resumeStep,undefined);
  assert.ok((await set({previous:0,step:null})).ok);
  assert.equal((await list(next)).resumeStep,undefined);
  assert.equal((await list(solo)).resumeStep,2);
  const [off]=await (await api("PUT","/"+id,{enabled:false})).json();
  assert.equal((await set({})).status,409);
  const [on]=await (await api("PUT","/"+off.id,{enabled:true})).json();
  assert.equal((await list(solo)).resumeStep,undefined);
  assert.ok((await api("PUT","/"+on.id+"/position",payload)).ok);
  assert.ok((await api("DELETE","/"+on.id,{confirmed:true})).ok);
  await install();
  assert.equal((await list(session)).resumeStep,undefined);
});

test("잘못된 파일명·경로, 실행 선언, 잘못된 단계와 크기 초과를 설치 전에 거부한다",async t=>{
  const api=await setup(t);
  for(const candidate of [
    {}, {file:"SKILL.md"}, {...file,file:"../SKILL.md"}, {...file,file:"C:\\SKILL.md"},
    {...file,example:true}, {...file,reference:"../../outside.md"},
    ...["name: --bad","name: ../outside","name: proof-check\nname: other",
      "name: proof-check\nallowed-tools: shell","name: proof-check\nreferences: ../outside"].map(name=>({
        ...file,source:file.source.replace("name: proof-check",name),
      })),
    {...file,source:file.source.replace("- **권한** 없음","")},
    {...file,source:file.source+file.source.slice(file.source.indexOf("## "))},
    {...file,source:file.source+"\n<script>run()</script>"},
    {...file,source:file.source.replace("교정지","가".repeat(6000))},
  ]) assert.equal((await api("POST","/preview",candidate)).status,400);
  assert.deepEqual(await (await api("GET")).json(),[]);
});

test("절차의 화면은 명시한 네 가지 값만 허용하고 권한 설명이나 제목으로 이동 대상을 추측하지 않는다",async t=>{
  const api=await setup(t);
  const source=file.source.replace("원본 확인","독립 검토").replace("없음","영상 자동 생성");
  const inspect=(line:string)=>api("POST","/preview",{...file,source:source+line});
  assert.equal((await (await inspect("")).json()).steps[0].destination,undefined);
  for (const destination of ["review","image","video","record"]) {
    const response=await inspect("- **화면** "+destination);
    assert.equal(response.status,200);
    assert.equal((await response.json()).steps[0].destination,destination);
  }
  for (const value of ["","../image","https://example.invalid","/api/reviews","plugin","__proto__",
    "image?prompt=test","review\n- **화면** video","image\n- **실행** true"])
    assert.equal((await inspect("- **화면** "+value)).status,400);
  const preview=await (await api("POST","/preview",{example:true})).json();
  assert.deepEqual(preview.steps.map((step:{destination?:string})=>step.destination),["image","video","review","record"]);
});

test("Windows에서 만든 UTF-8 서명의 문서도 표시하고 실제 선택한 파일의 지문을 유지한다",async t=>{
  const api=await setup(t);
  const windows={...file,source:"\ufeff"+file.source.replaceAll("\n","\r\n")};
  const preview=await api("POST","/preview",windows);
  assert.equal(preview.status,200);
  const {digest,steps}=await preview.json();
  assert.equal(steps[0].input,"교정지");
  assert.equal((await api("POST","",{...file,reviewed:true,digest})).status,409);
  assert.equal((await api("POST","",{...windows,reviewed:true,digest})).status,201);
});
