import assert from "node:assert/strict";
import test from "node:test";
import { fetchEmbeddings } from "../packages/providers/src/embeddings.ts";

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
