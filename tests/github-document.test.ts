import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import childProcess from "node:child_process";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { createChatServer } from "../apps/server/src/server.ts";

const pin = "a".repeat(40), head = "b".repeat(40);
const prefix = "https://api.github.com/repos/owner/repo";
const url = `https://github.com/owner/repo/blob/${pin}/docs/guide.md#L2`;
const latest = `${prefix}/commits?per_page=1`;
const file = (sha: string) => `${prefix}/contents/docs/guide.md?ref=${sha}`;
function document(text: string | Buffer) {
  const bytes = typeof text === "string" ? Buffer.from(text) : text;
  const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  return { type: "file", path: "docs/guide.md", encoding: "base64", content: bytes.toString("base64"), size: bytes.length, sha };
}

async function fixture(t: TestContext) {
  const db = new SessionStore(":memory:");
  const project = db.addProject("기획"), section = db.addSection(project, "교정");
  const saved = db.addWebLink(section, { name:"안내", url });
  const token = "local-test-only".repeat(4);
  const server = createChatServer(token, undefined, undefined, db);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); db.close(); });
  const original = globalThis.fetch;
  const calls: string[] = [];
  const authorization: (string | null)[] = [];
  const replies = new Map<string, () => Response | Promise<Response>>([
    [latest, () => Response.json([{sha:head}])],
    [file(pin), () => Response.json(document("기준"))],
    [file(head), () => Response.json(document("변경"))],
  ]);
  t.mock.method(globalThis, "fetch", (input: string | URL, init: RequestInit) => {
    calls.push(String(input));
    assert.equal(init.method ?? "GET","GET");
    assert.equal(init.redirect,"error");
    authorization.push(new Headers(init.headers).get("authorization"));
    return Promise.resolve(replies.get(String(input))?.() ?? new Response(null,{status:404}));
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const compare = (id = saved.id, body: object = { revision:1, approved:true }) =>
    original(`http://127.0.0.1:${address.port}/api/projects/${project}/sections/${section}/web-links/${id}/compare`, {
      method:"POST", headers:{ authorization:`Bearer ${token}`, "content-type":"application/json" }, body: JSON.stringify(body),
    });
  const access = (revision: number, key?: string, approved = true) =>
    original(`http://127.0.0.1:${address.port}/api/projects/${project}/sections/${section}/web-links/${saved.id}/github`, {
      method:key === undefined ? "DELETE" : "PUT", headers:{authorization:`Bearer ${token}`, "content-type":"application/json"},
      body: JSON.stringify({revision,approved,key}),
    });
  const cli = (body?: object) => original(`http://127.0.0.1:${address.port}/api/projects/${project}/sections/${section}/web-links/${saved.id}/github`, {
    method:body ? "PUT" : "GET", headers:{authorization:`Bearer ${token}`, "content-type":"application/json"},
    body:JSON.stringify(body),
  });
  return { db, section, saved, calls, replies, compare, authorization, access, cli };
}

function mockCli(t: TestContext) {
  const state = {id:123,login:"alpha",status:200,missing:false,signedOut:false,paths:[] as string[],switchAtHead:false};
  t.mock.method(childProcess,"execFile",(file: string,args: string[],opts: {env:NodeJS.ProcessEnv;shell:boolean},
    callback:(error:unknown, output:string)=>void) => {
    assert.match(file,/[/\\]gh(?:\.exe)?$/);
    assert.deepEqual(args.slice(0,-1),["api","--hostname","github.com","--method","GET","--include"]);
    assert.equal(opts.shell,false);
    assert.equal(opts.env.GH_TOKEN,undefined);
    assert.equal(opts.env.GITHUB_TOKEN,undefined);
    assert.equal(opts.env.AGS_LOCAL_TOKEN,undefined);
    const path=args.at(-1);
    assert.ok(path);
    state.paths.push(path);
    if(state.missing) return callback({code:"ENOENT"},"");
    if(state.signedOut) return callback({code:4},"");
    const account = path==="user";
    if (!account && state.switchAtHead && path.includes("/commits?")) state.id++;
    const result = account ? {id:state.id,login:state.login,private_detail:"do-not-return"}
      : path.endsWith("commits?per_page=1") ? [{sha:head,url:prefix+"/commits/"+head}]
      : {...document(path.endsWith(pin) ? "기존" : "최신"),url:"https://api.github.com/"+path};
    const code=account ? 200 : state.status;
    callback(code===200 ? null : {code:1},`HTTP/2.0 ${code} Result\r\nX-Test: private\r\n\r\n${code===200?JSON.stringify(result):"do-not-return"}`);
  });
  return state;
}

test("CLI 계정으로 승인한 링크만 GET으로 읽고 해제 후 CLI와 익명 요청을 모두 차단한다",async t=>{
  const {cli,access,compare,saved,db,section,calls}=await fixture(t);
  const gh=mockCli(t);
  const account={id:123,login:"alpha"};
  assert.deepEqual(await (await cli()).json(),account);
  assert.equal((await cli({revision:1,cli:account})).status,400);
  assert.equal((await cli({revision:1,approved:true,cli:account,key:"mixed"})).status,400);
  assert.deepEqual(gh.paths,["user"]);
  const response=await cli({revision:1,approved:true,cli:account});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{...saved,revision:2,github:"cli",githubAccount:account});
  assert.deepEqual(gh.paths.filter(p=>p!=="user"),["repos/owner/repo/commits?per_page=1"]);
  const request=(revision:number)=>compare(saved.id,{revision,approved:true});
  const pair=await (await request(2)).json();
  assert.equal(pair.pinned.text,"기존");
  assert.equal(pair.latest.text,"최신");
  assert.deepEqual(gh.paths.filter(p=>p.includes("/contents/")).sort(),[pin,head].map(sha=>"repos/owner/repo/contents/docs/guide.md?ref="+sha));
  assert.equal((await access(2)).status,200);
  gh.paths.length=0;
  assert.deepEqual(await (await request(3)).json(),{error:"github_disconnected"});
  assert.deepEqual(gh.paths,[]);
  assert.deepEqual(calls,[]);
  assert.equal((await cli({revision:3,approved:true,cli:account})).status,200);
  db.changeWebLink(section,saved.id,4,{name:"새 문서",url:url.replace("repo","other")});
  assert.deepEqual(await (await request(5)).json(),{error:"github_disconnected"});
});

test("CLI 미설치·계정 변경·읽기 거부를 구분하고, 계정 전환 중에는 본문을 조회하지 않는다",async t=>{
  const {cli,compare,saved,calls}=await fixture(t);
  const gh=mockCli(t);
  gh.missing=true;
  assert.deepEqual(await (await cli()).json(),{error:"github_cli_missing"});
  gh.missing=false;
  const input={revision:1,approved:true,cli:{login:"alpha",id:123}};
  gh.id++;
  assert.deepEqual(await (await cli(input)).json(),{error:"github_cli_changed"});
  assert.ok(gh.paths.every(p=>p==="user"));
  gh.id=123;
  gh.status=403;
  assert.deepEqual(await (await cli(input)).json(),{error:"github_access_denied"});
  gh.status=200;
  assert.equal((await cli(input)).status,200);
  const request=()=>compare(saved.id,{revision:2,approved:true});
  gh.paths.length=0;
  gh.id++;
  assert.deepEqual(await (await request()).json(),{error:"github_cli_changed"});
  assert.deepEqual(gh.paths,["user"]);
  gh.id=123;
  gh.switchAtHead=true;
  assert.deepEqual(await (await request()).json(),{error:"github_cli_changed"});
  assert.ok(!gh.paths.some(p=>p.includes("/contents/")));
  assert.deepEqual(calls,[]);
});

test("CLI 로그아웃은 재인증으로 전환하고 토큰 교체 후에는 계정 연결을 사용하지 않는다",async t=>{
  const {cli,compare,saved,db,section,access,authorization}=await fixture(t);
  const gh=mockCli(t);
  const connect=(revision:number)=>cli({revision,approved:true,cli:{login:"alpha",id:123}});
  assert.equal((await connect(1)).status,200);
  gh.signedOut=true;
  const request=(revision:number)=>compare(saved.id,{revision,approved:true});
  assert.deepEqual(await (await request(2)).json(),{error:"github_cli_login"});
  assert.equal(db.webLinks(section)[0]?.github,"rejected");
  gh.signedOut=false;
  assert.equal((await connect(3)).status,200);
  assert.equal((await access(4,key)).status,200);
  gh.paths.length=0;
  assert.equal((await request(5)).status,200);
  assert.deepEqual(gh.paths,[]);
  assert.deepEqual(authorization,Array(4).fill(`Bearer ${key}`));
  assert.equal((await connect(5)).status,200);
  assert.equal((await request(6)).status,200);
  assert.equal(authorization.length,4);
});

test("승인한 GitHub 고정 문서만 조회하며 변경된 링크와 위험한 경로는 네트워크 전에 거부한다", async t => {
  const {db,section,calls,compare,saved} = await fixture(t);
  assert.equal((await compare(saved.id,{revision:1})).status,400);
  assert.equal((await compare(saved.id,{revision:2, approved:true})).status,409);
  for (const invalid of [url.replace(pin,"main"), url.replace("github.com","github.com.example.org"),
    url.replace("guide.md","x%2Fguide.md"), url.replace("guide.md","secret.env"),
    url.replace("guide.md","x%5Cguide.md"), url.replace("#L2","?raw=1")]) {
    const link = db.addWebLink(section, {name:"미지원",url:invalid});
    assert.equal((await compare(link.id)).status,400);
  }
  assert.deepEqual(calls,[]);
});

test("기본 브랜치 SHA로 문서를 고정하고 커밋이 달라도 본문이 같은 경우를 구분한다", async t => {
  const {calls,compare,replies,authorization} = await fixture(t);
  const result = await compare();
  assert.equal(result.status,200);
  const body = await result.json();
  assert.equal(body.pinned.text,"기준");
  assert.equal(body.latest.text,"변경");
  assert.equal(body.latest.commit,head);
  assert.equal(body.pinned.commit,pin);
  assert.notEqual(body.pinned.blob,body.latest.blob);
  assert.deepEqual(calls.sort(),[latest,file(pin),file(head)].sort());
  assert.deepEqual(authorization,[null,null,null]);
  replies.set(file(head), () => Response.json(document("기준")));
  const same = await (await compare()).json();
  assert.equal(same.latest.blob,same.pinned.blob);
  replies.set(latest, () => Response.json([{sha:pin}]));
  calls.length = 0;
  assert.equal((await compare()).status,200);
  assert.deepEqual(calls.sort(),[latest,file(pin)].sort());
});

test("GitHub 오류·본문 위조·도중 링크 변경을 구분하고 외부 오류 원문을 내보내지 않는다", async t => {
  const {compare,replies,db,section,saved} = await fixture(t);
  for (const [status,error] of [[403,"github_forbidden"],[404,"github_document_missing"],[429,"github_rate_limit"],[503,"github_unavailable"]] as const) {
    replies.set(file(head), () => new Response("private-detail",{status}));
    const response = await compare();
    assert.deepEqual(await response.json(),{error});
  }
  replies.set(file(head), () => new Response(null,{status:403,headers:{"x-ratelimit-remaining":"0"}}));
  assert.equal((await compare()).status,429);
  for (const bad of [{sha:head},{type:"dir"},{size:9999999},{path:"elsewhere.md"},document("binary\0"),document(Buffer.from([255]))]) {
    replies.set(file(head), () => Response.json({...document("변경"),...bad}));
    assert.equal((await compare()).status,422);
  }
  replies.set(file(head), () => {
    db.changeWebLink(section,saved.id,1,{name:"다른 문서",url});
    return Response.json(document("다른 문서"));
  });
  assert.equal((await compare()).status,409);
});

const key = "github_pat_synthetic_test_only_123456789";
test("비공개 인증은 승인한 링크에만 적용하고 해제 후에는 익명 요청도 보내지 않는다", async t => {
  const {db,section,saved,calls,authorization,access,compare,replies} = await fixture(t);
  assert.equal((await access(1,key,false)).status,400);
  assert.equal((await access(1,"invalid\nkey")).status,400);
  assert.equal(calls.length,0);
  const connected = await access(1,key);
  assert.equal(connected.status,200);
  assert.ok(!(await connected.text()).includes(key));
  assert.deepEqual(calls,[latest]);
  assert.equal((await compare()).status,409);
  const request = (revision: number) => compare(saved.id,{revision,approved:true});
  assert.equal((await request(2)).status,200);
  assert.deepEqual(authorization,Array(4).fill(`Bearer ${key}`));
  replies.set(latest,()=>new Response("denied",{status:403}));
  assert.equal((await access(2,key+"replacement")).status,403);
  replies.set(latest,()=>Response.json([{sha:head}]));
  assert.equal((await request(2)).status,200);
  assert.deepEqual(authorization.slice(-3),Array(3).fill(`Bearer ${key}`));
  const publicCopy = db.addWebLink(section,{name:"별도",url});
  assert.equal((await compare(publicCopy.id)).status,200);
  assert.deepEqual(authorization.slice(-3),[null,null,null]);
  assert.equal((await access(1)).status,409);
  assert.equal((await access(2)).status,200);
  calls.length = 0;
  assert.deepEqual(await (await request(3)).json(),{error:"github_disconnected"});
  assert.equal(calls.length,0);
  replies.set(latest,()=>new Response(key,{status:401}));
  assert.deepEqual(await (await access(3,key)).json(),{error:"github_auth_invalid"});
  assert.equal(db.webLinks(section)[0]?.revision,3);
});

test("최신 커밋을 확인하는 동안 연결을 끊으면 본문 요청을 시작하지 않는다", async t => {
  const {access,compare,saved,calls,replies} = await fixture(t);
  assert.equal((await access(1,key)).status,200);
  const started = Promise.withResolvers<void>();
  const headResponse = Promise.withResolvers<Response>();
  replies.set(latest,()=>{ started.resolve(); return headResponse.promise; });
  const current = compare(saved.id,{revision:2,approved:true});
  await started.promise;
  assert.equal((await access(2)).status,200);
  headResponse.resolve(Response.json([{sha:head}]));
  assert.equal((await current).status,409);
  assert.deepEqual(calls,[latest,latest]);
});

test("인증 만료·읽기 거부·저장소 접근 불가·파일 누락을 구별하고 재인증 전까지 차단한다", async t => {
  const {saved,calls,access,compare,replies,db,section} = await fixture(t);
  assert.equal((await access(1,key)).status,200);
  const request = (revision: number) => compare(saved.id,{revision,approved:true});
  for (const [path,status,error] of [[file(head),404,"github_document_missing"],[latest,403,"github_access_denied"],
    [latest,404,"github_repository_unavailable"],[latest,503,"github_unavailable"],[latest,401,"github_auth_invalid"]] as const) {
    replies.set(path,()=>new Response(key,{status}));
    const response = await request(2);
    assert.notEqual(response.status,401);
    assert.deepEqual(await response.json(),{error});
  }
  calls.length=0;
  assert.deepEqual(await (await request(3)).json(),{error:"github_auth_invalid"});
  assert.equal(calls.length,0);
  replies.set(latest,()=>Response.json([{sha:pin}]));
  assert.equal((await access(3,key)).status,200);
  assert.equal((await request(4)).status,200);
  db.changeWebLink(section,saved.id,4,{name:"새 주소",url:url.replace("repo","other")});
  calls.length=0;
  assert.deepEqual(await (await request(5)).json(),{error:"github_disconnected"});
  assert.equal(calls.length,0);
});
