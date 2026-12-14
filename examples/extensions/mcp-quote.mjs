// Read-only MCP stdio example. No file handles, session IDs or paths in the tool arguments.
import { createInterface } from "node:readline";

const tool = {
  name: "find_quote",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["input", "excerpts"],
    properties: {input: {type:"string"}, excerpts: {type:"array", items:{type:"string"}}},
  },
};
const compact = text => text.normalize("NFC").replace(/\s+/gu, "");
function find({input, excerpts}) {
  const needle = compact(input);
  const rows = [];
  for (const [index,text] of excerpts.entries()) {
    const value = text.split("\n").findIndex(line => compact(line).includes(needle));
    if (needle && value >= 0) rows.push({id:String(index),value});
  }
  return {content:[{type:"text",text:JSON.stringify({protocol:1,rows})}]};
}

let ready = false;
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(line);
  if (method === "notifications/initialized") { ready = true; continue; }
  if (id === undefined) continue;
  let result;
  if (method === "initialize") {
    result = {protocolVersion:"2025-11-25",capabilities:{tools:{}},serverInfo:{name:"ags-quote",version:"1.0.0"}};
  } else if (ready && method === "tools/list") result = {tools:[tool]};
  else if (ready && method === "tools/call" && params?.name === tool.name) result = find(params.arguments);
  const reply = result ? {result} : {error:{code:-32601,message:"Unsupported method"}};
  process.stdout.write(JSON.stringify({jsonrpc:"2.0",id,...reply})+"\n");
}
