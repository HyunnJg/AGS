import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createChatServer } from "../apps/server/src/server.ts";
import { messageCost } from "../apps/server/src/context.ts";
import { SessionStore } from "../apps/server/src/sessions.ts";
import type { ContextPreview } from "../packages/contracts/src/context.ts";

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
