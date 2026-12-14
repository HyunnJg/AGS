import assert from "node:assert/strict";
import test from "node:test";
import { pullRequest } from "../packages/contracts/src/pr-review.ts";
import { reviewTurn } from "../apps/server/src/codex-review.ts";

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
