import assert from "node:assert/strict";
import test from "node:test";
import { ReviewApprovals } from "../apps/server/src/pr-approvals.ts";

const target={threadId:"t",turnId:"v",itemId:"private-item"};
const request=(id:string|number)=>({id,method:"item/permissions/requestApproval",params:{
  ...target,cwd:"private-cwd",reason:"private-reason",startedAtMs:1,
  permissions:{network:{enabled:true},fileSystem:{read:["private-path"],entries:[{path:"private",access:"write"}]}}
}});
const resolve=(requestId:string|number,threadId="t")=>({method:"serverRequest/resolved",params:{threadId,requestId}});
function setup(){
  const replies:unknown[]=[];
  const approvals=new ReviewApprovals("t","v",(id,result)=>replies.push({id,result}));
  return {approvals,replies};
}

test("원격 요청별로 거절만 한 번 보내고 작업 목록에는 허용한 범위 이름만 남긴다",()=>{
  const {approvals,replies}=setup();
  assert.ok(approvals.consume(request(5)));
  approvals.consume(request(5));
  approvals.consume(request("5"));
  const [first,next]=approvals.pending();
  assert.ok(first && next);
  assert.notEqual(first.id,next.id);
  assert.equal(approvals.pending().length,2);
  assert.doesNotMatch(JSON.stringify(approvals.pending()),/private|permissions|threadId/);
  assert.deepEqual(first.scopes,["network","read","write"]);
  assert.ok(approvals.decline(first.id));
  assert.ok(!approvals.decline(first.id));
  assert.deepEqual(replies,[{id:5,result:{permissions:{},scope:"turn"}}]);
  approvals.consume(resolve(5));
  approvals.consume(resolve("5","foreign"));
  assert.deepEqual(approvals.pending(),[next]);
  approvals.consume(resolve("5"));
  assert.ok(!approvals.decline(next.id));
  approvals.consume(request("5"));
  approvals.consume(resolve("future"));
  approvals.consume(request("future"));
  assert.deepEqual(approvals.pending(),[]);
  assert.equal(replies.length,1);
});

test("다른 턴·지원하지 않는 요청·연결 종료 뒤에는 응답 권한이 없다",()=>{
  const {approvals,replies}=setup();
  assert.throws(()=>approvals.consume({...request(1),params:{...request(1).params,turnId:"other"}}));
  assert.throws(()=>approvals.consume({...request(1),method:"item/tool/requestUserInput"}));
  assert.throws(()=>approvals.consume({...request(1),params:{...request(1).params,permissions:{untrusted:true}}}));
  approvals.consume(request(1));
  const old=approvals.pending()[0];
  assert.ok(old);
  approvals.close();
  assert.ok(!approvals.decline(old.id));
  approvals.consume(request(2));
  assert.deepEqual(approvals.pending(),[]);
  assert.deepEqual(replies,[]);
  assert.throws(()=>approvals.verifyFinished());
});

test("명령과 파일 변경은 거절된 항목만 검토에 포함하고 실행된 도구나 누락된 종료는 거부한다",()=>{
  for(const type of ["commandExecution","fileChange"]){
    const {approvals,replies}=setup();
    const event=(method:string,status:string)=>({method,params:{...target,item:{type,id:target.itemId,status}}});
    const ask={id:6,method:"item/"+type+"/requestApproval",params:{...target,startedAtMs:1,command:"private",grantRoot:"private"}};
    approvals.consume(event("item/started","inProgress"));
    assert.throws(()=>approvals.verifyFinished());
    approvals.consume(ask);
    const row=approvals.pending()[0];
    assert.ok(row);
    assert.ok(approvals.decline(row.id));
    assert.deepEqual(replies,[{id:6,result:{decision:"decline"}}]);
    assert.throws(()=>approvals.consume(event("item/completed","completed")));
    approvals.consume(event("item/completed","declined"));
    approvals.verifyFinished();
    approvals.consume(ask);
    assert.deepEqual(approvals.pending(),[]);
  }
});
