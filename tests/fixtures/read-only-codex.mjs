import assert from "node:assert/strict";
import { createInterface } from "node:readline";

const flags=process.argv.slice(2);
assert.deepEqual(flags.slice(0,2),["app-server","--stdio"]);
assert.ok(flags.includes('sandbox_mode="read-only"'));
assert.equal(process.env.AGS_LOCAL_TOKEN,undefined);
assert.equal(process.env.AGS_OPENAI_API_KEY,undefined);
const features=Object.fromEntries(flags.flatMap((v,i)=>v==="--disable"?[[flags[i+1],false]]:[]));
const send=value=>console.log(JSON.stringify(value));
const threadId="thread-123",turnId="turn-456";
let held="",stopping=false;
const finish=status=>send({method:"turn/completed",params:{threadId,turn:{id:turnId,status}}});
function complete(){
  const text=JSON.stringify({head:"a".repeat(40),verdict:"no_findings",summary:"승인한 변경분 검토 완료",findings:[],limitations:"정적 검토"});
  const item={id:"answer",type:"agentMessage",phase:"final_answer",text};
  send({method:"item/completed",params:{threadId,turnId,item}});
  finish("completed");
}
for await (const raw of createInterface({input:process.stdin})) {
  const {id,method,params}=JSON.parse(raw);
  const reply=result=>send({id,result});
  if(method==="initialize") reply({userAgent:"fixture"});
  else if(method==="config/read") reply({config:{model_provider:"openai",features,web_search:"disabled",
    sandbox_mode:"read-only",approval_policy:"never",mcp_servers:{sample:{enabled:!flags.includes("mcp_servers.sample.enabled=false")}}}});
  else if(method==="thread/start"){
    assert.equal(params.ephemeral,true);
    assert.equal(params.sandbox,"read-only");
    assert.ok(flags.includes("mcp_servers.sample.enabled=false"));
    reply({thread:{id:threadId,ephemeral:true},sandbox:{type:"readOnly",networkAccess:false},approvalPolicy:"never",modelProvider:"openai"});
  }else if(method==="turn/start"){
    assert.equal(params.threadId,threadId);
    assert.equal(params.input.length,1);
    const prompt=params.input[0].text;
    assert.ok(prompt.includes("+approved change"));
    assert.ok(!prompt.includes("미전송 초안"));
    const head="a".repeat(40);
    assert.ok(prompt.includes(head));
    const item={id:"answer",type:"agentMessage",phase:"final_answer"};
    const turn={id:turnId};
    if(prompt.includes("hold-open")) held=prompt;
    if(!held.includes("slow-start")) send({method:"item/started",params:{threadId,turnId,item}});
    else await new Promise(resolve=>setTimeout(resolve,600));
    reply({turn});
    if(held) continue;
    await new Promise(resolve=>setTimeout(resolve,350));
    complete();
  }else if(method==="turn/interrupt"){
    assert.ok(held && !stopping);
    stopping=true;
    assert.deepEqual(params,{threadId,turnId});
    if(held.includes("completion-first")) {complete();continue;}
    reply({});
    send({method:"turn/completed",params:{threadId,turn:{id:"other",status:"interrupted"}}});
  }else if(method==="thread/read"){
    assert.ok(stopping);
    assert.deepEqual(params,{threadId,includeTurns:false});
    reply({thread:{id:threadId,ephemeral:true,status:{type:"idle"}}});
    if(held.includes("disconnect")) {process.stdin.destroy();break;}
    if(held.includes("no-terminal")) continue;
    await new Promise(resolve=>setTimeout(resolve,250));
    if(held.includes("completed-late")) {complete();continue;}
    finish("interrupted");
    complete();
  }else assert.equal(method,"initialized");
}
