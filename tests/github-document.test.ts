import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
  const replies = new Map<string, () => Response>([
    [latest, () => Response.json([{sha:head}])],
    [file(pin), () => Response.json(document("기준"))],
    [file(head), () => Response.json(document("변경"))],
  ]);
  t.mock.method(globalThis, "fetch", (input: string | URL, init: RequestInit) => {
    calls.push(String(input));
    assert.equal(init.method ?? "GET","GET");
    assert.equal(init.redirect,"error");
    assert.equal(new Headers(init.headers).has("authorization"),false);
    return Promise.resolve(replies.get(String(input))?.() ?? new Response(null,{status:404}));
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const compare = (id = saved.id, body: object = { revision:1, approved:true }) =>
    original(`http://127.0.0.1:${address.port}/api/projects/${project}/sections/${section}/web-links/${id}/compare`, {
      method:"POST", headers:{ authorization:`Bearer ${token}`, "content-type":"application/json" }, body: JSON.stringify(body),
    });
  return { db, section, saved, calls, replies, compare };
}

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
  const {calls,compare,replies} = await fixture(t);
  const result = await compare();
  assert.equal(result.status,200);
  const body = await result.json();
  assert.equal(body.pinned.text,"기준");
  assert.equal(body.latest.text,"변경");
  assert.equal(body.latest.commit,head);
  assert.equal(body.pinned.commit,pin);
  assert.notEqual(body.pinned.blob,body.latest.blob);
  assert.deepEqual(calls.sort(),[latest,file(pin),file(head)].sort());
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
