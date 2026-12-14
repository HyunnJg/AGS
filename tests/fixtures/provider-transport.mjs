// Preloaded only in the browser test's server process. All provider traffic stays on its fixture port.
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

// Never discover real Codex installations or logins from a browser test.
const codex=fileURLToPath(new URL("./read-only-codex.mjs",import.meta.url));
process.env.AGS_CODEX_PATH=codex;
const spawn=childProcess.spawn;
childProcess.spawn=(file,args,options)=>{
  if(file!==codex) return spawn(file,args,options);
  return spawn(process.execPath,[codex,...args],options);
};

// Never use the machine's signed-in GitHub account in browser tests.
const run = childProcess.execFile;
childProcess.execFile = (file, ...rest) => {
  if(file===codex) {
    const [args,,done]=rest;
    if(args.join()!=="--version") throw new Error("Unexpected Codex arguments");
    return done(null,{stdout:"codex-cli 0.177.4"});
  }
  if (!/(^|[/\\])gh(\.exe)?$/i.test(file)) return run(file,...rest);
  const [args,,done] = rest;
  const path = args.at(-1);
  const sha = "a".repeat(40);
  const prefix = "repos/team/cli-demo";
  const bytes = Buffer.from("인증된 원문");
  const data = path === "user" ? {id:123,login:"demo-user"} :
    path === prefix+"/commits?per_page=1" ? [{sha,url:"https://api.github.com/"+prefix+"/commits/"+sha}] :
    path === prefix+"/contents/guide.md?ref="+sha ? {url:"https://api.github.com/"+path,
      type:"file",size:bytes.length,encoding:"base64",path:"guide.md",content:bytes.toString("base64"),
      sha:createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex")} : null;
  if (!data) throw new Error("Unexpected GitHub CLI endpoint");
  done(null,`HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(data)}`);
};
const send = globalThis.fetch;
const port = process.env.AGS_TEST_PROVIDER_PORT;
const NativeSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends NativeSocket {
  constructor(input, options) {
    const url = new URL(input);
    if (!port || url.origin !== "wss://api.openai.com" || url.pathname !== "/v1/realtime") throw new Error("Unexpected speech provider");
    super(`ws://127.0.0.1:${port}${url.pathname}${url.search}`, options);
  }
};
const fixture = port ? new URL(`http://127.0.0.1:${port}`) : undefined;
globalThis.fetch = (input, init) => {
  if (!fixture) throw new Error("Unexpected provider request in mock-only browser test");
  const url = new URL(input);
  if (url.origin === "https://api.github.com") return send(new URL(`/github${url.pathname}${url.search}`, fixture), init);
  if (url.origin === "https://api.voyageai.com") return send(new URL(`/voyage${url.pathname}`, fixture), init);
  if (url.origin === "https://api.openai.com") return send(new URL(`/openai${url.pathname}`, fixture), init);
  if (url.href === "https://storage.googleapis.com/ags-fixture/clip.mp4") return send(new URL("/fixture-media/clip.mp4",fixture), init);
  if (url.origin === "https://generativelanguage.googleapis.com")
    return send(new URL(`/gemini${url.pathname}${url.search}`, fixture), init);
  if (url.origin === "https://api.anthropic.com")
    return send(new URL(`/anthropic${url.pathname}${url.search}`, fixture), init);
  if (url.origin === fixture.origin) return send(url, init);
  throw new Error("Unexpected provider in browser test");
};
