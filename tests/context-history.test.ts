import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createChatServer } from "../apps/server/src/server.ts";
import { messageCost } from "../apps/server/src/context.ts";
import { SessionStore } from "../apps/server/src/sessions.ts";
import type { ContextPreview } from "../packages/contracts/src/context.ts";
import { configureProviders } from "../packages/providers/src/compatible.ts";

test("저장한 정리 범위만 실제 전송에 적용하고 폴더 원문과 실패한 시도를 다시 보내지 않는다",async t=>{
  const db=new SessionStore(":memory:");
  const project=db.addProject("자료");
  const chat=db.create({provider:"openai",model:"fixture"});
  const token="test".repeat(10);
  const requests: ContextPreview["messages"][]=[];
  const upstream=configureProviders({AGS_OPENAI_API_KEY:"fixture"},async (_url,init)=>{
    requests.push(JSON.parse(String(init?.body)).messages);
    return new Response("unavailable",{status:400});
  });
  const server=createChatServer(token,undefined,undefined,db,upstream);
  t.after(()=>{server.closeAllConnections();server.close();db.close();});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address=server.address();
  assert.ok(address && typeof address==="object");
  const call=(path:string,body:unknown)=>fetch(`http://127.0.0.1:${address.port}/api/sessions/${chat.id}/${path}`,{
    method:path==="context"?"PUT":"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
    body:JSON.stringify(body),
  });
  const logs="[DEBUG] 계속 진행 중…\n".repeat(20);
  const decision="미채택 초안 5회\n승인 결정 2회\n근거 규칙.md 9줄\n남은 일 대기 시간 확인";
  for (const id of ["folder","choice","recent"]) {
    assert.ok(db.begin(chat,id,id==="folder"?logs:"확인"));
    if (id==="folder") db.recordToolRead(id,project,1,{tool:"read_file",path:"private.md",version:"v",start:1,end:1});
    db.append(id,id==="folder"?"비공개 원문"+logs:logs+decision);
    db.finish(id,"completed");
  }
  const before=db.turns(chat.id);
  const limits={turns:12,inputBudget:null,outputBudget:null};
  const setting={...limits,logKeepTurns:1};
  const message=logs+"이번 요청";
  const preview=async (extra={})=>await (await call("context-preview",{message,...extra})).json() as ContextPreview;
  const original=await preview();
  const trial=await preview({limits:setting});
  assert.equal(trial.foldedLogLines,36);
  assert.deepEqual(trial.logFolds?.map(fold=>fold.fromLatest),[3,2]);
  assert.equal(trial.historyPlan?.includedToolReplies,1);
  assert.equal(trial.logFolds?.reduce((sum,f)=>sum+f.savedTokens,0),original.estimatedInput-trial.estimatedInput);
  assert.equal(trial.messages.at(-1)?.content,message);
  assert.equal(trial.messages.at(-2)?.content,logs+decision);
  assert.ok(trial.messages.at(-4)?.content.endsWith(decision));
  assert.doesNotMatch(JSON.stringify(trial),/비공개 원문|private\.md/);
  assert.deepEqual(await preview(),original);
  assert.equal((await call("context",{...setting,logKeepTurns:0})).status,400);
  assert.equal((await call("context",{...setting,inputBudget:1})).status,200);
  assert.equal((await call("chat",{message})).status,422);
  assert.equal((await call("context",setting)).status,200);
  const summary=await preview({summaryOnly:true});
  assert.equal(summary.foldedLogLines,36);
  assert.equal(summary.estimatedInput,trial.estimatedInput);
  assert.doesNotMatch(JSON.stringify(summary),/messages|historyPlan|logFolds|초안/);
  assert.equal(requests.length,0);
  for (let attempt=0;attempt<2;attempt++) {
    assert.match(await (await call("chat",{message})).text(),/event: error/);
    assert.deepEqual(requests.at(-1),trial.messages);
    assert.deepEqual(await preview(),trial);
  }
  assert.equal(requests.length,2);
  assert.deepEqual(db.turns(chat.id).slice(0,3),before);
  assert.equal((await call("context",limits)).status,200);
  assert.deepEqual(await preview(),original);
});

test("상세 전송 구성은 완료 대화의 턴 제한·예산·폴더 조회 대체를 중복 없이 구분한다",async t=>{
  const db=new SessionStore(":memory:");
  const project=db.addProject("테스트");
  const chat=db.create();
  const token="fixture-".repeat(5);
  const server=createChatServer(token,undefined,undefined,db);
  t.after(()=>{server.closeAllConnections();server.close();db.close();});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address=server.address();
  assert.ok(address && typeof address==="object");
  const read=async(turns:number,inputBudget:number|null=null,summaryOnly=false)=>{
    const response=await fetch(`http://127.0.0.1:${address.port}/api/sessions/${chat.id}/context-preview`,{
      method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
      body:JSON.stringify({message:"현재 입력",limits:{turns,inputBudget,outputBudget:null},summaryOnly}),
    });
    assert.equal(response.status,200);
    return await response.json() as ContextPreview;
  };
  const base=await read(0);
  const pair=(id:string,question:string,reply:string,tool=false)=>{
    assert.ok(db.begin(chat,id,question));
    if (tool) db.recordToolRead(id,project,1,{tool:"read_file",path:"demo.md",version:"v",start:1,end:1});
    db.append(id,reply);
    db.finish(id,"completed");
    return messageCost(question)+messageCost(reply);
  };
  let outside=0;
  for (let i=0;i<65;i++) outside+=pair("old-"+i,"오래된 질문 "+i,"가나다🙂");
  assert.ok(db.begin(chat,"bad","실패한 요청"));
  db.finish("bad","failed");
  const omitted=pair("log","예전 조회","작은 도구 출력",true);
  const large="합성 원문".repeat(500);
  const kept=pair("tool","문서 확인",large,true)+pair("last","직전 요청","최근 답변");
  assert.ok(db.begin(chat,"live","아직 진행 중"));
  const other=db.create();
  assert.ok(db.begin(other,"other","다른 대화"));
  db.finish("other","completed");
  const raw=outside+omitted+kept;
  const ceiling=(await read(2)).estimatedInput;
  const preview=await read(3,ceiling);
  assert.equal(preview.includedTurns,2);
  assert.deepEqual(preview.historyPlan,{
    totalTurns:68,latestId:"last",turnLimit:3,originalTokens:raw,outsideTokens:outside,budgetTokens:omitted,
    toolReplies:2,includedToolReplies:1,largestToolReply:{turn:67,estimatedTokens:messageCost(large)},
  });
  assert.doesNotMatch(JSON.stringify(preview),/오래된 질문|다른 대화|실패한 요청|진행 중|작은 도구 출력|합성 원문|demo\.md/);
  assert.deepEqual(preview.messages.slice(1,-1),db.history(chat.id,2));
  assert.equal(preview.messages.at(-1)?.content,"현재 입력");
  assert.equal(preview.blockUsage.find(row=>row.block==="history")?.omittedMessages,2);
  const zero=await read(0);
  assert.equal(zero.historyPlan?.outsideTokens,raw);
  assert.equal(zero.historyPlan?.budgetTokens,0);
  const tiny=await read(3,base.estimatedInput-1);
  assert.equal(tiny.fits,false);
  assert.equal(tiny.historyPlan?.budgetTokens,kept+omitted);
  assert.equal(tiny.historyPlan?.includedToolReplies,0);
  assert.deepEqual(tiny.messages,base.messages);
  assert.equal("historyPlan" in await read(3,ceiling,true),false);
  assert.equal(db.turns(chat.id).find(turn=>turn.id==="tool")?.reply,large);
});
