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
    send({method:"item/started",params:{threadId,turnId,item}});
    reply({turn});
    if(prompt.includes("hold-open")) continue;
    await new Promise(resolve=>setTimeout(resolve,350));
    const text=JSON.stringify({head,verdict:"no_findings",summary:"승인한 변경분 검토 완료",findings:[],limitations:"정적 검토"});
    send({method:"item/completed",params:{threadId,turnId,item:{...item,text}}});
    send({method:"turn/completed",params:{threadId,turn:{...turn,status:"completed"}}});
  }else assert.equal(method,"initialized");
}
