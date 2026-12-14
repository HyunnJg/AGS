import assert from "node:assert/strict";
import test from "node:test";
import { pullRequest } from "../packages/contracts/src/pr-review.ts";
import { interruptControl, reviewTurn, threadMonitor } from "../apps/server/src/codex-review.ts";

const head="a".repeat(40);
const result = {head, verdict:"no_findings", summary:"확인 완료", findings:[], limitations:"변경분만 확인"};
const completed = (status:string) => ({method:"turn/completed",params:{threadId:"t",turn:{id:"v",status}}});
const item = (value:unknown,id="a",type="agentMessage") => ({
  method:"item/completed",params:{threadId:"t",turnId:"v",item:{type,id,text:JSON.stringify(value)}}
});
function replay(messages:unknown[]) {
  const step = reviewTurn("t","v",head);
  return messages.map(step).filter(Boolean);
}
test("등록된 GitHub PR 주소만 고정 저장소와 양의 번호로 제한한다",()=>{
  const url="https://github.com/team/demo/pull/347";
  assert.deepEqual(pullRequest(url),{repo:"team/demo",number:"347"});
  for (const other of [url+"?x=1",url+"/files",url.replace("347","0"),url.replace("team",".."),
    url.replace("github.com","github.com.other"),url.replace("demo","."),url.replace("team","token@team")])
    assert.equal(pullRequest(other),undefined);
});
test("선택한 턴의 최종 항목과 종료 이벤트만 판정으로 저장한다",()=>{
  const wrong={...result,head:"b".repeat(40)};
  const other=item(wrong);
  other.params.turnId="other";
  const end=completed("completed");
  const unrelated=completed("failed");unrelated.params.threadId="other";
  assert.deepEqual(replay([other,unrelated,item(result),item(wrong),end,end]),[{status:"completed",result}]);
  assert.deepEqual(replay([item(result),completed("interrupted"),end]),[{status:"interrupted"}]);
  assert.deepEqual(replay([item(result),completed("failed")]),[{status:"failed"}]);
  for (const data of [wrong,{...result,findings:["모순"]},{...result,verdict:"other"}])
    assert.throws(()=>replay([item(data),end]));
  assert.throws(()=>replay([end]));
  assert.throws(()=>replay([item(result,"x","commandExecution")]));
  assert.throws(()=>replay([{id:8,method:"item/commandExecution/requestApproval",params:{}}]));
});

test("중단 응답·임시 스레드 재조회는 한 번씩만 처리하며 같은 ID의 승인 요청을 받지 않는다",()=>{
  const calls:unknown[]=[];
  let checked=0;
  const control=interruptControl("t","v",(...args)=>calls.push(args),()=>checked++);
  const approval={id:5,method:"item/commandExecution/requestApproval",params:{}};
  const idle={id:6,result:{thread:{id:"t",ephemeral:true,status:{type:"idle"}}}};
  assert.equal(control.consume({id:5,result:{}}),false);
  control.stop();control.stop();
  assert.equal(control.consume(approval),false);
  assert.throws(()=>replay([approval]));
  assert.equal(control.consume(idle),false);
  for(let i=0;i<2;i++) assert.equal(control.consume({id:5,error:{code:-32600}}),true);
  assert.equal(checked,0);
  for(let i=0;i<2;i++) assert.equal(control.consume(idle),true);
  assert.equal(checked,1);
  assert.equal(control.consume(completed("completed")),false);
  assert.deepEqual(calls,[["turn/interrupt",{threadId:"t",turnId:"v"},5],["thread/read",{threadId:"t",includeTurns:false},6]]);
  const other=interruptControl("x","v",()=>{},()=>assert.fail());
  other.stop();
  other.consume({id:5,result:{}});
  assert.throws(()=>other.consume(idle));
});

test("재접속은 같은 임시 스레드의 상태만 읽고 승인 요청·중단 응답과 구분한다",async()=>{
  const calls:unknown[]=[];
  const monitor=threadMonitor("t",(...args)=>calls.push(args));
  const first=monitor.read(),second=monitor.read();
  assert.deepEqual(calls,[["thread/read",{threadId:"t",includeTurns:false},7]]);
  assert.equal(monitor.consume({id:7,method:"item/permissions/requestApproval",params:{}}),false);
  assert.equal(monitor.consume({id:6,result:{}}),false);
  const snapshot=(id:number,type:string,thread="t",ephemeral=true)=>({id,result:{
    thread:{id:thread,ephemeral,status:{type,activeFlags:[]},preview:"private"}
  }});
  assert.ok(monitor.consume(snapshot(7,"active")));
  assert.deepEqual(await Promise.all([first,second]),["active","active"]);
  const next=monitor.read();
  assert.ok(monitor.consume(snapshot(7,"idle")));
  assert.ok(monitor.consume(snapshot(8,"active","other")));
  assert.equal(await next,"unavailable");
  for(const reply of [snapshot(9,"active","t",false),snapshot(10,"systemError"),{id:11,error:{message:"private"}}]){
    const read=monitor.read();
    assert.ok(monitor.consume(reply));
    assert.equal(await read,"unavailable");
  }
  const idle=monitor.read();
  monitor.consume(snapshot(12,"idle"));
  assert.equal(await idle,"idle");
  const last=monitor.read();
  monitor.close();
  assert.ok(monitor.consume(snapshot(13,"active")));
  assert.equal(await last,"unavailable");
  assert.equal(await monitor.read(),"unavailable");
  assert.equal(calls.length,7);
});

test("누락된 상태 응답은 만료시키고 뒤늦은 응답이 새 조회를 덮지 않는다",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const monitor=threadMonitor("t",()=>{});
  const first=monitor.read();
  t.mock.timers.tick(4000);
  assert.equal(await first,"unavailable");
  const second=monitor.read();
  assert.ok(monitor.consume({id:7,result:{thread:{id:"t",ephemeral:true,status:{type:"idle"}}}}));
  assert.ok(monitor.consume({id:8,result:{thread:{id:"t",ephemeral:true,status:{type:"active",activeFlags:[]}}}}));
  assert.equal(await second,"active");
});
