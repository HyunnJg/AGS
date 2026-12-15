import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { assembleContext } from "../apps/server/src/context.ts";
import {
  defaultLimits,
  emptySources,
  isLimits,
  systemPolicy,
  presetsText,
  type Message,
  defaultOrder,
  type Block,
} from "../packages/contracts/src/context.ts";

test("이번 전송의 첨부 수는 직접 입력 자료와 참조 중지·예산 제외를 구별한다", () => {
  const ref = {kind:"file" as const, id:"a", version:"v1", path:"A.md", project:"전시", start:1, end:1, text:"발췌", paused:false};
  const sources = {memory:"", retrieval:"직접 입력", revision:0};
  const refs = [ref, {...ref, id:"b", paused:true}, {...ref, id:"c", text:"긴 내용".repeat(500)}];
  const preview = assembleContext("general", "", {...defaultLimits, inputBudget:1000}, [], "질문", null, defaultOrder, sources, refs);
  assert.deepEqual(preview.referenceUsage, {saved:3, included:1, paused:1, omitted:1});
  assert.equal(preview.blockUsage.find(row => row.block === "retrieval")?.includedMessages, 2);
  assert.equal(preview.messages.filter(m => m.content.includes("발췌")).length,1);
});

test("예산은 가장 최근의 완결된 턴부터 포함하고 지침·현재 메시지를 보존한다", () => {
  const history: Message[] = [
    { role: "user", content: "먼저" },
    { role: "assistant", content: "긴 응답".repeat(90) },
    { role: "user", content: "최근" },
    { role: "assistant", content: "짧게" },
  ];
  const prompt = "한국어",
    message = "  코드\n",
    output = 100;
  const recent = assembleContext("coding", prompt, { ...defaultLimits, turns: 1 }, history, message);
  const limited = assembleContext(
    "coding",
    prompt,
    { ...defaultLimits, inputBudget: recent.estimatedInput },
    history,
    message,
  );
  assert.deepEqual(limited.messages, recent.messages);
  assert.equal(limited.includedTurns, 1);
  assert.equal(limited.inputCeiling, recent.estimatedInput);
  assert.equal(recent.inputCeiling, null);
  assert.deepEqual(limited.blockUsage.find(row => row.block === "history"), {
    block: "history", estimatedTokens: Buffer.byteLength("최근짧게") + 16, includedMessages: 2, omittedMessages: 2,
  });
  assert.equal(recent.blockUsage.find(row => row.block === "history")?.omittedMessages, 0);
  assert.equal(limited.messages.at(-1)?.content, message);
  assert.deepEqual(
    limited.messages[0]?.content,
    [systemPolicy, "공용 지침\n한국어", `분야 프리셋: ${presetsText.coding}`].join("\n\n"),
  );
  const windowed = assembleContext(
    "coding",
    prompt,
    { ...defaultLimits, outputBudget: output },
    history,
    message,
    recent.estimatedInput + output,
  );
  assert.deepEqual(windowed.messages, recent.messages);
  assert.equal(windowed.inputCeiling, recent.estimatedInput);
  assert.equal(
    assembleContext("coding", prompt, { ...defaultLimits, outputBudget: output }, history, message, output)
      .fits,
    false,
  );
  assert.equal(isLimits({ ...defaultLimits, turns: -1 }), false);
  assert.equal(isLimits({ ...defaultLimits, inputBudget: 0 }), false);
});

test("구간 요약은 최신 것부터 예산을 확보하고 채택한 요약은 승인 순서로 전달한다", () => {
  const sources = { memory: "장기 메모", retrieval: "", revision: 0 };
  const make = (summaries: string[], inputBudget: number | null = null) =>
    assembleContext("general", "", { ...defaultLimits, inputBudget }, [], "재개", null,
      defaultOrder, sources, [], "현재 상태", summaries);
  const memory = (preview: ReturnType<typeof make>) =>
    preview.messages.filter((_, i) => preview.blocks[i] === "memory").map(m => m.content);
  const prefix = memory(make([]));
  const middle = "중간 검토".repeat(50);
  const summaries = ["최종 결정", middle, "초기 제안"];
  assert.deepEqual(memory(make(summaries)), [...prefix, "초기 제안", middle, "최종 결정"]);
  const limited = make(summaries, make(["최종 결정", "초기 제안"]).estimatedInput);
  assert.deepEqual(memory(limited), [...prefix, "초기 제안", "최종 결정"]);
  assert.equal(limited.blockUsage.find(row => row.block === "memory")?.omittedMessages, 1);
  assert.deepEqual(memory(make(summaries, make(["최종 결정"]).estimatedInput)), [...prefix, "최종 결정"]);
});

test("반복 로그는 보호 범위 밖에서만 접고 승인 요약과 근거에 쓰던 예산을 지킨다", () => {
  const line = "[INFO] 배포 대기 중…";
  const log = (line + "\r\n").repeat(25);
  const proposal = "초안 · 토요일 개막";
  const record = "승인 결정 · 일요일 개막\n근거 · 일정.md 7–8줄\n남은 일 · 공지 확인";
  const question = proposal + "\r\n" + log + "질문";
  const reply = log + "[INFO] 상태 변경\r\n" + record;
  const pair: Message[] = [{role:"user", content:question}, {role:"assistant", content:reply}];
  const history: Message[] = [{role:"user", content:"더 오래된 요청"}, {role:"assistant", content:"x".repeat(1300)},
    ...pair, ...pair];
  const refs = [{id:"f", project:"일정", path:"일정.md", version:"a", start:7, end:8,
    kind:"file" as const, paused:false, text:"근거 원문"}];
  const build = (limits: typeof defaultLimits) => assembleContext("general", "", limits, history, question, null,
    ["history", "retrieval", "memory", "input"], emptySources, refs, "", [record]);
  const baseline = build({...defaultLimits, turns:2});
  const limits = {...defaultLimits, inputBudget:baseline.estimatedInput};
  assert.deepEqual(build(limits).messages, baseline.messages);
  const folded = build({...limits, logKeepTurns:1});
  assert.equal(folded.includedTurns, 2);
  assert.deepEqual(folded.messages.slice(3), baseline.messages.slice(3));
  assert.equal(folded.referenceUsage.included, 1);
  assert.ok(folded.messages.some(m=>m.content===record));
  assert.equal(folded.messages.at(-1)?.content, question);
  assert.ok(folded.messages[1]?.content.startsWith(proposal+"\r\n"+line+"\r\n[동일 로그 23줄 생략]\r\n"+line));
  assert.ok(folded.messages[2]?.content.endsWith("[INFO] 상태 변경\r\n"+record));
  const saved = baseline.estimatedInput-folded.estimatedInput;
  assert.ok(saved > 0);
  assert.deepEqual(folded.logFolds,[{fromLatest:2, hiddenLines:46, savedTokens:saved}]);
  assert.deepEqual(build({...limits, logKeepTurns:2}), build(limits));
  assert.deepEqual(build({...limits, logKeepTurns:1, inputBudget:1}).logFolds, undefined);
  assert.deepEqual(build({...limits, logKeepTurns:1, turns:0}).logFolds, undefined);
  for (const logKeepTurns of [null, 0, 3, 1.5, -1, "1", true]) assert.equal(isLimits({...limits,logKeepTurns}),false);
});

test("반복 로그를 먼저 줄이면 예산에 밀린 결정을 복구하고 일반 문장과 서로 다른 로그는 유지한다", () => {
  const original = "WARN: retry\n".repeat(40)+"결정 보류";
  const literal = "결정 보류\n".repeat(20)+"INFO 1\nINFO 2\nINFO 3\n"+"WARN x\n".repeat(3);
  const history: Message[] = [{role:"user",content:literal},{role:"assistant",content:original},
    {role:"user",content:"최근"},{role:"assistant",content:"그대로"}];
  const limits = {...defaultLimits, logKeepTurns:1 as const};
  const build = (options: typeof defaultLimits) => assembleContext("general","",options,history,"현재");
  const exact = build(limits).estimatedInput;
  assert.equal(build({...defaultLimits,inputBudget:exact}).includedTurns,1);
  const compact = build({...limits,inputBudget:exact});
  assert.equal(compact.includedTurns,2);
  assert.equal(compact.messages[1]?.content,literal);
  assert.ok(compact.messages[2]?.content.endsWith("결정 보류"));
  assert.deepEqual(compact.excluded,[]);
  assert.equal(compact.blockUsage.find(row=>row.block==="history")?.omittedMessages,0);
  assert.equal(build({...limits,inputBudget:exact-1}).logFolds,undefined);
  assert.equal(history[1]?.content,original);
});

test("공용 지침과 대화별 예산은 재시작 뒤에도 복원된다", () => {
  const dir = mkdtempSync(join(tmpdir(), "ags-settings-"));
  const file = join(dir, "test.sqlite");
  let store = new SessionStore(file);
  try {
    const a = store.create(),
      b = store.create();
    const limits = { turns: 0, inputBudget: 1234, outputBudget: 333 };
    assert.ok(store.setPrompt("공용", ""));
    store.setLimits(a.id, limits);
    const order: Block[] = ["retrieval", "memory", "input", "history"];
    assert.ok(store.setPromptSettings({ prompt: "줄1\n줄2", order }, "공용", defaultOrder));
    assert.ok(!store.setPromptSettings({ prompt: "충돌", order }, "줄1\n줄2", defaultOrder));
    assert.ok(store.setSources(a.id, { memory: "A의 메모", retrieval: "A의 참고", revision: 0 }));
    assert.ok(!store.setSources(a.id, { memory: "낡은 값", retrieval: "", revision: 0 }));
    store.close();
    store = new SessionStore(file);
    assert.deepEqual(store.promptSettings(), { responseLanguage: "auto", prompt: "줄1\n줄2", order });
    assert.equal(store.sources(a.id).memory, "A의 메모");
    assert.equal(store.sources(b.id).memory, "");
    assert.deepEqual({ ...store.limits(a.id) }, limits);
    assert.deepEqual(store.limits(b.id), defaultLimits);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("고정 지침과 안정적인 앞부분은 초안 변경에도 같고 자료는 실제 지정 위치에만 들어간다", () => {
  const sources = { memory: "지속 메모", retrieval: "검색 결과", revision: 1 };
  const order: Block[] = ["memory", "history", "input", "retrieval"];
  const make = (input: string) =>
    assembleContext("general", "줄1\n- 줄2", defaultLimits, [], input, null, order, sources);
  const a = make("첫 입력"),
    b = make("다음 입력");
  assert.deepEqual(a.messages.slice(0, 2), b.messages.slice(0, 2));
  assert.match(a.messages[0]?.content ?? "", /줄1\n- 줄2/);
  assert.deepEqual(a.blocks, ["system", "memory", "input", "retrieval"]);
  const small = assembleContext(
    "general",
    "줄1\n- 줄2",
    { ...defaultLimits, inputBudget: a.estimatedInput - 1 },
    [],
    "첫 입력",
    null,
    order,
    sources,
  );
  assert.deepEqual(small.excluded, ["retrieval"]);
  assert.deepEqual(small.blockUsage.map(row => row.block), ["system", ...order]);
  assert.equal(small.fits, true);
});

test("첨부 발췌는 예산을 넘으면 통째로 제외하고 수동 참고 자료는 유지한다", () => {
  const manual = { memory: "", retrieval: "메모", revision: 0 };
  const normal = assembleContext("general", "", defaultLimits, [], "현재", null, defaultOrder, manual);
  const limited = assembleContext(
    "general",
    "",
    { ...defaultLimits, inputBudget: normal.estimatedInput },
    [],
    "현재",
    null,
    defaultOrder,
    manual,
    [{ id: "example", kind: "file", version: "v1", paused: false, project: "자료", path: "doc.txt", start: 1, end: 1, text: "긴 문장".repeat(100) }],
  );
  assert.deepEqual(limited.messages, normal.messages);
  assert.deepEqual(limited.excluded, ["retrieval"]);
  assert.equal(limited.blockUsage.find(row => row.block === "retrieval")?.omittedMessages, 1);
  assert.equal(limited.blockUsage.find(row => row.block === "retrieval")?.includedMessages, 1);
  assert.equal(limited.blockUsage.reduce((sum, row) => sum + row.estimatedTokens, 0), limited.estimatedInput);
});
