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
let held="",stopping=false,checks=0;
const command={type:"commandExecution",id:"private-item",command:"private-command",cwd:"private-dir"};
const announce=(method,status)=>send({method,params:{threadId,turnId,item:{...command,status}}});
const resolved=requestId=>send({method:"serverRequest/resolved",params:{threadId,requestId}});
const ask={id:4,method:"item/commandExecution/requestApproval",
  params:{threadId,turnId,itemId:command.id,startedAtMs:1,reason:"private-reason",command:command.command}};
const finish=status=>send({method:"turn/completed",params:{threadId,turn:{id:turnId,status}}});
function complete(){
  const text=JSON.stringify({head:"a".repeat(40),verdict:"no_findings",summary:"승인한 변경분 검토 완료",findings:[],limitations:"정적 검토"});
  const item={id:"answer",type:"agentMessage",phase:"final_answer",text};
  send({method:"item/completed",params:{threadId,turnId,item}});
  finish("completed");
}
for await (const raw of createInterface({input:process.stdin})) {
  const {id,method,params,result}=JSON.parse(raw);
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
    if(held.includes("ask-access")){
      announce("item/started","inProgress");
      send(ask);
      reply({turn});
      send(ask);
      continue;
    }
    if(!held.includes("slow-start")) send({method:"item/started",params:{threadId,turnId,item}});
    else await new Promise(resolve=>setTimeout(resolve,600));
    reply({turn});
    if(held) continue;
    await new Promise(resolve=>setTimeout(resolve,350));
    complete();
  }else if(!method && held.includes("ask-access")){
    if(id===4){
      assert.deepEqual(result,{decision:"decline"});
      resolved(id);
      announce("item/completed","declined");
      send(ask);
      send({id:"private-key",method:"item/permissions/requestApproval",params:{
        threadId,turnId,itemId:"private-next",startedAtMs:2,cwd:"private-dir",
        permissions:{fileSystem:{read:["private-path"]},network:{enabled:true}}
      }});
    }else{
      assert.equal(id,"private-key");
      assert.deepEqual(result,{permissions:{},scope:"turn"});
      resolved(id);
      complete();
    }
  }else if(method==="turn/interrupt"){
    assert.ok(held && !stopping);
    stopping=true;
    assert.deepEqual(params,{threadId,turnId});
    if(held.includes("completion-first")) {complete();continue;}
    reply({});
    send({method:"turn/completed",params:{threadId,turn:{id:"other",status:"interrupted"}}});
  }else if(method==="thread/read"){
    assert.deepEqual(params,{threadId,includeTurns:false});
    if(!stopping){
      checks++;
      assert.ok(id>=7);
      if(held.includes("reconnect") && checks===1){
        send({id,error:{code:-32600,message:"private-remote-error"}});
        continue;
      }
      if(held.includes("reconnect") && checks===4){
        // The original turn can finish before the pending metadata reply.
        complete();
        continue;
      }
      const idle=held.includes("reconnect") && checks===3;
      const status=idle ? {type:"idle"} : {type:"active",activeFlags:held.includes("ask-access")?["waitingOnApproval"]:[]};
      reply({thread:{id:threadId,ephemeral:true,status,preview:"private-preview",turns:[]}});
      continue;
    }
    assert.equal(id,6);
    reply({thread:{id:threadId,ephemeral:true,status:{type:"idle"}}});
    if(held.includes("disconnect")) {process.stdin.destroy();break;}
    if(held.includes("no-terminal")) continue;
    await new Promise(resolve=>setTimeout(resolve,250));
    if(held.includes("completed-late")) {complete();continue;}
    finish("interrupted");
    complete();
  }else assert.equal(method,"initialized");
}
