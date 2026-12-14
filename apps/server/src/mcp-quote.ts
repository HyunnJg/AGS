import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { WorkspaceError } from "./workspace-files.ts";

// This client recognizes exactly one pinned stdio server. The peer cannot declare new grants.
const protocolVersion = "2025-11-25";
const tool = {
  name:"find_quote",
  inputSchema:{
    type:"object", additionalProperties:false, required:["input","excerpts"],
    properties:{input:{type:"string"},excerpts:{type:"array",items:{type:"string"}}},
  },
};
const invalid = () => new WorkspaceError(502,"extension_output");
export function verifyQuoteTools(list:unknown) {
  if (!isDeepStrictEqual(list,{tools:[tool]})) throw new WorkspaceError(403,"extension_scope");
}

type QuoteInput = {input:string;excerpts:string[]};

// Each operation gets a fresh process. Discovery and the call share a handshake, never another chat's data.
export async function quoteMcp(code:string, signal:AbortSignal, beforeCall?:()=>QuoteInput) {
  const stopped = () => new WorkspaceError(503,"extension_stopped");
  if (signal.aborted) throw stopped();
  const child=spawn(process.execPath,["--permission","--input-type=module","-e",code],{
    cwd:tmpdir(),windowsHide:true,signal,killSignal:"SIGKILL",stdio:["pipe","pipe","ignore"],
    env:process.platform==="win32" ? {SystemRoot:process.env.SystemRoot} : {},
  });
  child.on("error",()=>child.stdout.destroy());
  child.stdin.on("error",()=>child.stdout.destroy());
  const stdout=child.stdout[Symbol.asyncIterator]();
  function send(message:object) {
    if(signal.aborted || child.stdin.destroyed) throw stopped();
    child.stdin.write(JSON.stringify({jsonrpc:"2.0",...message})+"\n");
  }
  async function request(id:number,method:string,params:object) {
    send({id,method,params});
    const parts:Buffer[]=[];
    let size=0;
    for(;;) {
      const {done,value}=await stdout.next();
      if(done || signal.aborted) throw stopped();
      size+=value.length;
      if(size>8192) throw invalid();
      parts.push(value);
      const end=value.indexOf(10);
      if(end<0) continue;
      if(end!==value.length-1) throw invalid();
      const row=JSON.parse(Buffer.concat(parts).toString("utf8"));
      if(row?.jsonrpc!=="2.0" || row.id!==id || "method" in row || "error" in row || !row.result) throw invalid();
      return row.result;
    }
  }
  try {
    const hello=await request(1,"initialize",{protocolVersion,capabilities:{},clientInfo:{name:"AGS",version:"1"}});
    if(hello.protocolVersion!==protocolVersion || hello.serverInfo?.name!=="ags-quote" ||
      !isDeepStrictEqual(hello.capabilities,{tools:{}})) throw invalid();
    send({method:"notifications/initialized"});
    verifyQuoteTools(await request(2,"tools/list",{}));
    if(!beforeCall) return;
    const reply=await request(3,"tools/call",{name:tool.name,arguments:beforeCall()});
    const content=reply.content;
    if(reply.isError || !Array.isArray(content) || content.length!==1 ||
      content[0]?.type!=="text" || typeof content[0].text!=="string") throw invalid();
    return content[0].text as string;
  } catch(error) {
    if(signal.aborted) throw stopped();
    throw error instanceof WorkspaceError ? error : invalid();
  } finally {
    child.stdin.end();
    child.kill("SIGKILL");
  }
}
