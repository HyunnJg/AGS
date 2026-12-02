import assert from "node:assert/strict";
import test from "node:test";
import { configureProviders } from "../packages/providers/src/compatible.ts";
import { CallCapture } from "../packages/providers/src/capture.ts";
import { folderFollowupCost } from "../packages/providers/src/folder-tools.ts";
import type { CallLog } from "../packages/contracts/src/calls.ts";

const env = { AGS_ANTHROPIC_API_KEY: "claude-fixture-key", AGS_OPENAI_API_KEY: "fixture-other-key" };
const target = { provider: "anthropic", model: "fixture-model" } as const;
const complete = [
  { type: "message_start", message: { usage: {
    input_tokens: 8, cache_read_input_tokens: 48, cache_creation_input_tokens: 0, output_tokens: 1,
  } } },
  { type: "ping" },
  { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "internal" } },
  { type: "content_block_delta", delta: { type: "text_delta", text: "본문" } },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } },
  { type: "message_stop" },
];
test("Claude는 전용 키·버전·출력 예산을 보내고 완결된 텍스트와 부분 실패를 구분한다", async () => {
  let events: Record<string, unknown>[] = complete;
  let status = 200;
  const logs: CallLog[] = [];
  let budget: number | undefined;
  let limitsReported = 0;
  const api = configureProviders(env, async (url, init) => {
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("anthropic-version"), "2026-10-21");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${env.AGS_ANTHROPIC_API_KEY}`);
    assert.deepEqual(JSON.parse(String(init?.body)), {
      model: target.model,
      system: [{ type: "text", text: "규칙" }],
      stream: true,
      max_tokens: budget ?? 4096,
      messages: [
        { role: "user", content: "지난 질문" },
        { role: "assistant", content: "응답" },
        { role: "user", content: "새 요청" },
      ],
    });
    if (status !== 200)
      return Response.json({ error: { message: Object.values(env).join(" ") } }, { status });
    const bytes = Buffer.from(events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join(""));
    return new Response(
      new ReadableStream({
        start(c) {
          for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.subarray(i, i + 3));
          c.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const run = async () => {
    const capture = new CallCapture("chat", target, null, (row) => logs.push(row));
    try {
      for await (const part of api.stream(
        target,
        [
          { role: "system", content: "규칙" },
          { role: "user", content: "지난 질문" },
          { role: "assistant", content: "응답" },
          { role: "user", content: "새 요청" },
        ],
        new AbortController().signal,
        undefined,
        budget,
        capture,
        undefined,
        () => { limitsReported++; },
      ))
        capture.answer(part);
      capture.finish("completed");
    } catch (e) {
      capture.finish("failed");
      throw e;
    }
  };
  await run();
  assert.equal(logs.at(-1)?.answer, "본문");
  assert.equal(logs.at(-1)?.request?.maxTokens, 4096);
  assert.deepEqual(logs.at(-1)?.usage, {
    uncachedInputTokens: 8, cachedInputTokens: 48, cacheWriteTokens: 0, outputTokens: 4,
  });
  assert.equal(limitsReported, 0);
  events = complete.map(event => event.type === "message_delta" ? { ...event, delta: { stop_reason: "max_tokens" } } : event);
  await run();
  assert.equal(limitsReported, 1);
  budget = 1200;
  events = [
    { type: "message_start" },
    { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "internal" } },
    { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 1200 } },
    { type: "message_stop" },
  ];
  await assert.rejects(run(), /provider_output_budget/);
  for (const suffix of [[], [{ type: "error" }]]) {
    events = [...complete.slice(0, 4), ...suffix];
    await assert.rejects(run(), /provider_failed/);
    assert.equal(logs.at(-1)?.answer, "본문");
    assert.equal(logs.at(-1)?.status, "failed");
    assert.equal(logs.at(-1)?.usage?.outputTokens, 1);
  }
  for (const [code, expected] of [
    [401, /provider_auth/],
    [429, /provider_limit/],
    [529, /provider_failed/],
  ] as const) {
    status = code;
    await assert.rejects(run(), expected);
    assert.doesNotMatch(logs.at(-1)?.body ?? "", /fixture-key|other-key/);
  }
});

test("Claude 모델 페이지는 이름·다음 커서를 해석하고 완결된 목록만 캐시한다", async () => {
  let requests = 0,
    invalid = false;
  const api = configureProviders(env, async (path, init) => {
    const url = new URL(String(path));
    assert.equal(url.origin + url.pathname, "https://api.anthropic.com/v1/models");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${env.AGS_ANTHROPIC_API_KEY}`);
    requests++;
    const after = url.searchParams.get("after_id");
    if (!after)
      return Response.json({ data: [{ id: "a", display_name: "A" }], has_more: true, last_id: "a" });
    assert.equal(after, "a");
    return Response.json({
      data: [{ id: "b", display_name: "B" }],
      has_more: invalid,
      last_id: invalid ? "a" : "b",
    });
  });
  const models = await api.models("anthropic");
  assert.deepEqual(models, [
    { id: "a", name: "A" },
    { id: "b", name: "B" },
  ]);
  assert.deepEqual(await api.models("anthropic"), models);
  assert.equal(requests, 2);
  invalid = true;
  await assert.rejects(api.models("anthropic", true), /invalid_catalog_cursor/);
  assert.deepEqual(await api.models("anthropic"), models);
});

test("Claude 폴더 조회는 단일 빈 인자 호출만 수락하고 결과 전송 뒤의 추가 도구를 거부한다", async () => {
  const call = { type: "tool_use", id: "toolu_fixture", name: "list_entries", input: {} };
  let content: object[] = [call];
  let stopReason = "tool_use";
  const api = configureProviders(env, async (_url, init) => {
    if (!JSON.parse(String(init?.body)).stream)
      return Response.json({ type: "message", role: "assistant", content, stop_reason: stopReason, usage: { output_tokens: 4 } });
    const events = [complete[0], { type: "content_block_start", content_block: call }, ...complete.slice(2)];
    return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  });
  const signal = new AbortController().signal;
  const decide = () => api.folderDecision(target, [{ role: "user", content: "목록" }], signal, () => {}, 100);
  for (const invalid of [[call, { ...call, id: "second" }], [{ ...call, input: { path: "notes" } }],
    [{ ...call, input: [] }], [{ ...call, id: "" }], [{ type: "text", text: "호출 누락" }]]) {
    content = invalid;
    await assert.rejects(decide(), /provider_failed/);
  }
  content = [call];
  stopReason = "max_tokens";
  await assert.rejects(decide(), /provider_failed/);
  content = [{ type: "redacted_thinking", data: "opaque" }];
  await assert.rejects(decide(), /provider_output_budget/);
  content.push({ type: "text", text: "부분 답변" });
  assert.deepEqual(await decide(), { answer: "부분 답변" });
  content = [call];
  stopReason = "tool_use";
  const decision = await decide();
  assert.ok("followup" in decision);
  await assert.rejects(async () => {
    for await (const _ of api.stream(target, [], signal, () => {}, 96, undefined, decision.followup("{}"))) {
      assert.fail("추가 도구 요청 뒤에 텍스트가 표시됐습니다.");
    }
  }, /provider_failed/);
});

test("Claude 폴더 조회의 첫 로그에는 실제 전송한 기본 출력 한도가 남는다", async () => {
  const logs: CallLog[] = [];
  const api = configureProviders(env, async (_url, init) => {
    assert.equal(JSON.parse(String(init?.body)).max_tokens, 4096);
    return Response.json({ type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "답" }] });
  });
  const capture = new CallCapture("chat", target, null, log => logs.push(log));
  await api.folderDecision(target, [], new AbortController().signal, () => {}, null, capture);
  capture.finish("completed");
  assert.equal(logs[0]?.request?.maxTokens, 4096);
});

test("Claude 검색은 허용한 도구의 리터럴 검색어 한 개만 수락한다", async () => {
  const call = { type: "tool_use", id: "toolu_search", name: "search_workspace", input: { query: "  행사  " } };
  let content: object[] = [call];
  const api = configureProviders(env, async () => Response.json({
    type: "message", role: "assistant", stop_reason: "tool_use", content, usage: { output_tokens: 7 },
  }));
  const decide = () => api.folderDecision(target, [], new AbortController().signal, () => {}, 100, undefined, "search_workspace");
  const decision = await decide();
  assert.ok("followup" in decision);
  assert.equal(decision.query, "행사");
  assert.equal(decision.used, 7);
  for (const input of [{}, [], null, { query: 1 }, { query: " " }, { query: "\ud800" }, { query: "a\nb" },
    { query: "a".repeat(121) }, { query: "행사", path: "extra" }]) {
    content = [{ ...call, input }];
    await assert.rejects(decide(), /provider_failed/);
  }
  for (const invalid of [[{ ...call, name: "read_file" }], [call, { ...call, id: "second" }]]) {
    content = invalid;
    await assert.rejects(decide(), /provider_failed/);
  }
});

test("Claude 줄 읽기는 새 호출 ID와 빈 인자만 허용하고 두 번째 요청의 실제 입력으로 예산을 계산한다", async () => {
  const signal = new AbortController().signal;
  let id = "search_id";
  let name = "search_workspace";
  let input: object = { query: "행사" };
  let cost = 0;
  const api = configureProviders(env, async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    if (request.tools[0].name === "read_file") {
      const { tools, tool_choice, messages } = request;
      assert.equal(cost, 8 * messages.length + Buffer.byteLength(JSON.stringify(messages)) + 8 + Buffer.byteLength(JSON.stringify({ tools, tool_choice })));
    }
    return Response.json({ type: "message", role: "assistant", stop_reason: "tool_use",
      content: [{ type: "tool_use", id, name, input }], usage: { output_tokens: 5 } });
  });
  const search = await api.folderDecision(target, [], signal, () => {}, 100, undefined, "search_workspace");
  assert.ok("followup" in search);
  const prior = search.followup(JSON.stringify({ hit: { path: "자료.md", line: 1, version: "a".repeat(64) } }));
  cost = folderFollowupCost(prior, "read_file").estimatedTokens;
  const read = () => api.folderDecision(target, [], signal, () => {}, 95, undefined, "read_file", prior);
  name = "read_file";
  input = {};
  await assert.rejects(read(), /provider_failed/);
  id = "read_id";
  for (input of [{ path: "다른.md" }, { line: 2 }, { version: "다른 버전" }]) await assert.rejects(read(), /provider_failed/);
  input = {};
  assert.ok("followup" in await read());
});
