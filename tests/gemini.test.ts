import assert from "node:assert/strict";
import test from "node:test";
import type { CallLog } from "../packages/contracts/src/calls.ts";
import type { Message } from "../packages/contracts/src/context.ts";
import { isModelSelection } from "../packages/contracts/src/providers.ts";
import { configureProviders } from "../packages/providers/src/compatible.ts";
import { CallCapture } from "../packages/providers/src/capture.ts";

const target = { provider: "gemini", model: "test-model.1" } as const;
const env = { AGS_GEMINI_API_KEY: "fixture-google-key", AGS_OPENAI_API_KEY: "fixture-openai-key" };
const frame = (data: unknown) => `data: ${JSON.stringify(data)}\r\n\r\n`;
const finalFrame = frame({ candidates: [{ finishReason: "STOP" }], usageMetadata: { totalTokenCount: 42 } });
const textFrame = frame({
  candidates: [{ content: { parts: [{ thought: true, text: "생각" }, { text: "답변" }] } }],
});

test("Gemini 전송은 지침과 역할·파트 순서를 보존하고 표시할 답변만 복원한다", async () => {
  const messages: Message[] = [
    { role: "system", content: "규칙" },
    { role: "user", content: "기억" },
    { role: "user", content: "과거 입력" },
    { role: "assistant", content: "과거 출력" },
    { role: "user", content: "현재 입력" },
  ];
  let status = 200;
  let wire =
    frame({
      promptFeedback: { blockReason: "BLOCK_REASON_UNSPECIFIED" },
      candidates: [{ finishReason: "FINISH_REASON_UNSPECIFIED" }],
    }) +
    textFrame +
    finalFrame + frame({ usageMetadata: {
      promptTokenCount: 18, cachedContentTokenCount: 0, candidatesTokenCount: 12,
      thoughtsTokenCount: 9, toolUsePromptTokenCount: 3, totalTokenCount: "bad", other: "ignore",
    } });
  const adapters = configureProviders(env, async (url, init) => {
    assert.equal(
      url,
      "https://generativelanguage.googleapis.com/v1beta/models/test-model.1:streamGenerateContent?alt=sse",
    );
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("x-goog-api-key"), env.AGS_GEMINI_API_KEY);
    assert.equal(headers.get("authorization"), null);
    assert.equal(init?.redirect, "error");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      systemInstruction: { parts: [{ text: "규칙" }] },
      contents: [
        { role: "user", parts: [{ text: "기억" }, { text: "과거 입력" }] },
        { role: "model", parts: [{ text: "과거 출력" }] },
        { role: "user", parts: [{ text: "현재 입력" }] },
      ],
      generationConfig: { maxOutputTokens: 100 },
    });
    if (status !== 200)
      return Response.json({ error: env.AGS_GEMINI_API_KEY, "x-goog-api-key": "redact-also" }, { status });
    const bytes = Buffer.from(wire);
    return new Response(
      new ReadableStream({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 5) controller.enqueue(bytes.subarray(i, i + 5));
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const logs: CallLog[] = [];
  const run = async () => {
    const capture = new CallCapture("chat", target, null, (row) => logs.push(row));
    try {
      for await (const part of adapters.stream(
        target,
        messages,
        new AbortController().signal,
        undefined,
        100,
        capture,
      ))
        capture.answer(part);
      capture.finish("completed");
    } catch (error) {
      capture.finish("failed");
      throw error;
    }
  };
  await run();
  assert.equal(logs[0]?.answer, "답변");
  assert.deepEqual(logs[0]?.usage, {
    inputTokens: 18, cachedInputTokens: 0, candidateTokens: 12, reasoningTokens: 9,
    toolPromptTokens: 3, totalTokens: 42,
  });
  assert.ok(logs[0]?.body.includes("usageMetadata"));
  assert.equal(logs[0]?.request?.messageCount, messages.length);
  for (const bad of [
    textFrame,
    frame({ promptFeedback: { blockReason: "SAFETY" } }),
    textFrame + frame({ error: { code: 500 } }),
    frame({ candidates: [{ finishReason: "SAFETY" }] }),
  ]) {
    wire = bad;
    await assert.rejects(run(), /provider_failed/);
    assert.equal(logs.at(-1)?.status, "failed");
  }
  wire = textFrame + frame({ candidates: [{ finishReason: "MAX_TOKENS" }],
    usageMetadata: { promptTokenCount: -1, thoughtsTokenCount: 0.5, totalTokenCount: 2 ** 53 } });
  await run();
  assert.equal(logs.at(-1)?.usage, undefined);
  for (const [code, error] of [
    [403, /provider_auth/],
    [429, /provider_limit/],
    [503, /provider_failed/],
  ] as const) {
    status = code;
    await assert.rejects(run(), error);
    assert.equal(logs.at(-1)?.httpStatus, code);
    assert.doesNotMatch(logs.at(-1)?.body ?? "", /fixture-google-key|redact-also/);
  }
  assert.ok(!isModelSelection({ ...target, model: "../models/x" }));
  let called = false;
  const disabled = configureProviders({ AGS_OPENAI_API_KEY: "openai-only" }, async () => {
    called = true;
    throw new Error();
  });
  await assert.rejects(
    disabled.stream(target, messages, new AbortController().signal).next(),
    /provider_failed/,
  );
  assert.equal(called, false);
});

test("Gemini 모델 목록은 생성 모델만 모으고 페이지별로 기록하며 잘못된 커서를 거부한다", async () => {
  const logs: CallLog[] = [];
  let repeat = false,
    calls = 0;
  const adapters = configureProviders(env, async (path, init) => {
    const url = new URL(String(path));
    calls++;
    assert.equal(url.origin + url.pathname, "https://generativelanguage.googleapis.com/v1beta/models");
    assert.equal(new Headers(init?.headers).get("x-goog-api-key"), env.AGS_GEMINI_API_KEY);
    const next = url.searchParams.get("pageToken");
    if (!next)
      return Response.json({
        models: [
          { name: "models/good", displayName: "A", supportedGenerationMethods: ["generateContent"] },
          { name: "models/embed", supportedGenerationMethods: ["embedContent"] },
        ],
        nextPageToken: "next +/%",
      });
    assert.equal(next, "next +/%");
    return Response.json({
      models: [{ name: "models/second", supportedGenerationMethods: ["generateContent"] }],
      ...(repeat && { nextPageToken: next }),
    });
  });
  const make = () => new CallCapture("catalog", { ...target, model: "" }, null, (row) => logs.push(row));
  const items = await adapters.models("gemini", false, make);
  assert.deepEqual(
    items.map((r) => r.id),
    ["good", "second"],
  );
  assert.equal(logs.length, 2);
  assert.deepEqual(await adapters.models("gemini", false, make), items);
  assert.equal(calls, 2);
  repeat = true;
  await assert.rejects(adapters.models("gemini", true, make), /invalid_catalog_cursor/);
  assert.equal(logs.at(-1)?.status, "failed");
  assert.deepEqual(await adapters.models("gemini"), items);
});

test("Gemini 스트리밍 중 중단하면 이미 받은 텍스트만 남고 재요청하지 않는다", async () => {
  const controller = new AbortController();
  let count = 0;
  const adapters = configureProviders(env, async (_url, init) => {
    count++;
    return new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(Buffer.from(textFrame));
          init?.signal?.addEventListener("abort", () => stream.error(init.signal?.reason), { once: true });
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const stream = adapters.stream(target, [{ role: "user", content: "질문" }], controller.signal);
  assert.equal((await stream.next()).value, "답변");
  const reason = new Error("사용자 중단");
  controller.abort(reason);
  await assert.rejects(stream.next(), (error) => error === reason);
  assert.equal(count, 1);
});

test("Gemini의 400 응답은 구조화된 키 오류만 인증 오류로 분류한다", async () => {
  for (const [reason, expected] of [
    ["API_KEY_INVALID", /provider_auth/],
    ["BAD_REQUEST", /provider_failed/],
  ] as const) {
    const adapters = configureProviders(env, async () =>
      Response.json({ error: { message: "API_KEY_INVALID", details: [{ reason }] } }, { status: 400 }),
    );
    await assert.rejects(
      adapters.stream(target, [{ role: "user", content: "질문" }], new AbortController().signal).next(),
      expected,
    );
    await assert.rejects(adapters.models("gemini"), expected);
  }
});

test("Gemini 목록 공유는 완결된 단일 호출만 사용하고 사고·추가 도구를 답변에서 제외한다", async () => {
  const fn = { name: "list_entries" };
  const call = { functionCall: fn, thoughtSignature: "c2ln" };
  let parts: object[] = [call];
  let finishReason = "STOP";
  let usageMetadata: object = {};
  let blocked = false;
  const api = configureProviders(env, async (url, init) => {
    assert.equal(new Headers(init?.headers).get("x-goog-api-key"), env.AGS_GEMINI_API_KEY);
    if (String(url).endsWith(":generateContent"))
      return Response.json({ candidates: [{ finishReason, content: { role: "model", parts } }], usageMetadata,
        ...(blocked && { promptFeedback: { blockReason: "SAFETY" } }) });
    return new Response(frame({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "숨길 답" }, call] } }] }),
      { headers: { "content-type": "text/event-stream" } });
  });
  const signal = new AbortController().signal;
  const decide = () => api.folderDecision(target, [], signal, () => {}, 100);
  for (const invalid of [[call, call], [{ functionCall: { ...fn, args: { path: "x" } } }],
    [{ functionCall: { ...fn, args: [] } }], [{ functionCall: { ...fn, args: null } }],
    [{ functionCall: { ...fn, id: "" } }], [{ functionCall: { ...fn, willContinue: true } }],
    [{ ...call, executableCode: {} }], [{ thought: true, text: "사고" }]]) {
    parts = invalid;
    await assert.rejects(decide(), /provider_failed/);
  }
  parts = [call];
  blocked = true;
  await assert.rejects(decide(), /provider_failed/);
  blocked = false;
  finishReason = "MAX_TOKENS";
  await assert.rejects(decide(), /provider_failed/);
  parts = [{ text: "사고", thought: true }, { text: "  " }];
  await assert.rejects(decide(), /provider_output_budget/);
  parts = [{ text: "사고", thought: true }, { text: "답" }];
  assert.deepEqual(await decide(), { answer: "답" });
  finishReason = "STOP";
  parts = [call];
  for (const [usage, expected] of [[{}, null], [{ candidatesTokenCount: 3 }, 3],
    [{ candidatesTokenCount: 3, thoughtsTokenCount: -1 }, null],
    [{ candidatesTokenCount: 3, thoughtsTokenCount: 2 }, 5]] as const) {
    usageMetadata = usage;
    const decision = await decide();
    assert.ok("followup" in decision);
    assert.equal(decision.used, expected);
    const extra = decision.followup("{}");
    assert.deepEqual(extra, { provider: "gemini", tool: "list_entries", contents: [
      { role: "model", parts: [call] }, { role: "user", parts: [{ functionResponse: { name: "list_entries", response: {} } }] },
    ] });
    await assert.rejects(api.stream(target, [], signal, undefined, 95, undefined, extra).next(), /provider_failed/);
  }
});

test("Gemini 검색은 한 개의 완결된 검색 호출과 리터럴 검색어만 수락한다", async () => {
  const fn = { name: "search_workspace", args: { query: " 자료 " } };
  let parts: object[] = [{ functionCall: fn }];
  let finishReason = "STOP";
  const api = configureProviders(env, async () => Response.json({
    candidates: [{ finishReason, content: { role: "model", parts } }],
  }));
  const decide = () => api.folderDecision(target, [], new AbortController().signal, () => {}, 100, undefined, "search_workspace");
  const decision = await decide();
  assert.ok("followup" in decision);
  assert.equal(decision.query, "자료");
  assert.deepEqual(decision.followup('{"hit":null}'), { provider: "gemini", tool: "search_workspace", contents: [
    { role: "model", parts }, { role: "user", parts: [{ functionResponse: { name: fn.name, response: { hit: null } } }] },
  ] });
  for (const args of [null, [], {}, { query: " " }, { query: "a\nb" }, { query: "\ud800" },
    { query: "a".repeat(121) }, { query: "자료", path: "extra" }]) {
    parts = [{ functionCall: { ...fn, args } }];
    await assert.rejects(decide(), /provider_failed/);
  }
  for (const invalid of [[{ name: fn.name }], [{ ...fn, name: "list_entries" }], [{ ...fn, name: "read_file" }], [fn, fn]]) {
    parts = invalid.map(functionCall => ({ functionCall }));
    await assert.rejects(decide(), /provider_failed/);
  }
  parts = [{ functionCall: fn }];
  finishReason = "MAX_TOKENS";
  await assert.rejects(decide(), /provider_failed/);
});

test("Gemini 줄 읽기는 검색 호출 ID 재사용과 추가 인자를 거절하고 ID 없는 응답도 연결한다", async () => {
  const signal = new AbortController().signal;
  let functionCall: { name: string; id?: string; args?: object } = { name: "search_workspace", id: "search_1", args: { query: "행사" } };
  const api = configureProviders(env, async () => Response.json({
    candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ functionCall }] } }],
  }));
  const search = await api.folderDecision(target, [], signal, () => {}, 100, undefined, "search_workspace");
  assert.ok("followup" in search);
  const prior = search.followup(JSON.stringify({ hit: { path: "자료.md", line: 2, version: "a".repeat(64) } }));
  assert.equal(prior.provider, "gemini");
  const read = () => api.folderDecision(target, [], signal, () => {}, 88, undefined, "read_file", prior);
  functionCall = { name: "read_file", id: "search_1" };
  await assert.rejects(read(), /provider_failed/);
  for (const args of [{ path: "다른.md" }, { version: "새 버전" }, { line: 3 }]) {
    functionCall = { name: "read_file", args };
    await assert.rejects(read(), /provider_failed/);
  }
  functionCall = { name: "read_file", args: {} };
  const decision = await read();
  assert.ok("followup" in decision);
  const final = decision.followup('{"text":"행사"}');
  assert.equal(final.provider, "gemini");
  assert.deepEqual(final.contents, [...prior.contents, { role: "model", parts: [{ functionCall }] },
    { role: "user", parts: [{ functionResponse: { name: "read_file", response: { text: "행사" } } }] }]);
});
