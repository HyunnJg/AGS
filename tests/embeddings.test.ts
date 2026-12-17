import assert from "node:assert/strict";
import test from "node:test";
import { fetchEmbeddings } from "../packages/providers/src/embeddings.ts";
import { CallCapture } from "../packages/providers/src/capture.ts";
import { ProviderError } from "../packages/providers/src/errors.ts";
import type { CallLog } from "../packages/contracts/src/calls.ts";

test("임베딩 오류는 상태와 단계만 분류하고 되돌아온 원문·벡터·비밀값은 기록하지 않는다", async t => {
  const key = "fixture-secret", input = ["질문 원문", "비공개 발췌"];
  let response: Response;
  t.mock.method(globalThis, "fetch", async () => response);
  for (const [status, code] of [[401,"provider_auth"], [403,"provider_auth"], [429,"provider_limit"], [500,"provider_failed"]] as const) {
    const logs: CallLog[] = [];
    const capture = new CallCapture("embedding", {provider:"voyage",model:"fixture"}, null, log => logs.push(log));
    response = Response.json({error:{code:status === 429 ? "insufficient_quota" : key, message:input.join(" ")},
      input, detail:key, data:[{embedding:[0.123456]}]}, {status, headers:{"x-request-id":input.length + "-leaked-source"}});
    await assert.rejects(fetchEmbeddings("voyage","https://fixture.invalid/",key,"fixture",input,
      new AbortController().signal,capture,"document"), e => e instanceof ProviderError && e.code === code);
    assert.equal(logs.length,1);
    const [log] = logs;
    assert.ok(log);
    assert.equal(log.status,"failed");
    assert.equal(log.httpStatus,status);
    assert.deepEqual(JSON.parse(log.body),{stage:"document",code,...(status === 429 && {reason:"insufficient_quota"})});
    assert.doesNotMatch(JSON.stringify(log),/fixture-secret|질문 원문|비공개 발췌|0\.123456|leaked-source/);
  }
});

test("임베딩 기록을 꺼도 Gemini 키 오류를 분류하고, 큰 비정형 응답은 제한 안에서 읽는다", async t => {
  let response = Response.json({error:{details:[{reason:"API_KEY_INVALID"}]}}, {status:400});
  t.mock.method(globalThis,"fetch",async () => response);
  await assert.rejects(fetchEmbeddings("gemini","https://fixture.invalid/","key","demo",["문서"],
    new AbortController().signal), /provider_auth/);
  let cancelled = false;
  response = new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode("private".repeat(10000))); },
    cancel() { cancelled = true; },
  }),{status:403});
  const logs: CallLog[] = [];
  const capture = new CallCapture("embedding",{provider:"custom",model:"demo"},null,l=>logs.push(l));
  await assert.rejects(fetchEmbeddings("custom","https://fixture.invalid/",undefined,"demo",["a","b"],
    new AbortController().signal,capture), /provider_auth/);
  assert.ok(cancelled);
  const [log] = logs;
  assert.ok(log);
  assert.deepEqual(JSON.parse(log.body),{stage:"batch",code:"provider_auth"});
});

test("네트워크 실패에서는 공급자가 반환한 문자열을 버리고 취소는 실패와 구분한다",async t => {
  const logs: CallLog[] = [];
  t.mock.method(globalThis,"fetch",async () => { throw new Error("private transport detail"); });
  for (const signal of [new AbortController().signal, AbortSignal.abort()]) {
    const capture = new CallCapture("embedding",{provider:"voyage",model:"test"},null,l=>logs.push(l));
    await assert.rejects(fetchEmbeddings("voyage","https://fixture.invalid/","fixture","test",["질문"],signal,capture,"query"));
  }
  const [failure, cancel] = logs;
  assert.ok(failure && cancel);
  assert.equal(failure.httpStatus,null);
  assert.deepEqual(JSON.parse(failure.body),{stage:"query",code:"embedding_request_failed"});
  assert.equal(cancel.status,"cancelled");
  assert.equal(cancel.body,"");
  assert.doesNotMatch(JSON.stringify(logs),/private transport detail/);
});

test("Gemini 배치와 호환 API가 같은 입력 순서로 정규화된 벡터를 돌려준다", async t => {
  const input = ["질문", "자료"];
  const signal = new AbortController().signal;
  const send = t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    const headers = new Headers(init.headers);
    const body = JSON.parse(String(init.body));
    if (url.host === "generativelanguage.googleapis.com") {
      assert.equal(headers.get("x-goog-api-key"), "fixture");
      assert.equal(url.pathname, "/v1beta/models/test:batchEmbedContents");
      assert.deepEqual(body.requests, input.map(text => ({model:"models/test", content:{parts:[{text}]}})));
      return Response.json({embeddings:[{values:[0, 2]}, {values:[3, 0]}]});
    }
    assert.equal(headers.get("Authorization"), "Bearer fixture");
    assert.equal(url.pathname, "/v1/embeddings");
    assert.deepEqual(body, {model:"test", input, encoding_format:"float"});
    return Response.json({data:[{index:1, embedding:[3,0]}, {index:0, embedding:[0,2]}]});
  });
  for (const [provider, base] of [
    ["openai", "https://api.openai.com/v1/"], ["gemini", "https://generativelanguage.googleapis.com/v1beta/"],
  ] as const) assert.deepEqual(await fetchEmbeddings(provider, base, "fixture", "test", input, signal), [[0,1],[1,0]]);
  assert.equal(send.mock.callCount(), 2);
});

test("누락·중복 인덱스, 다른 차원, 영벡터는 검색 순위를 만들지 않는다", async t => {
  let rows: unknown[] = [];
  t.mock.method(globalThis, "fetch", () => Promise.resolve(Response.json({data:rows})));
  const first = {index:0, embedding:[1,0]};
  for (const invalid of [[first], [first, first], [first, {index:1, embedding:[1]}], [first, {index:1, embedding:[0,0]}]]) {
    rows = invalid;
    await assert.rejects(fetchEmbeddings("custom", "https://fixture.invalid/", undefined, "test", ["q","d"],
      new AbortController().signal), /embedding_response/);
  }
});
