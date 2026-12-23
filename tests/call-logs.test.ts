import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { isCallLog, isCallLogExport, isCallSummaryList, isMonthlyUsageList, matchesCallSource } from "../packages/contracts/src/calls.ts";

test("호출 상세는 선택한 요약과 실패 턴을 대조하고 요청·예산·폴더 조회 형식도 확인한다", t => {
  const db = new SessionStore(":memory:");
  t.after(() => db.close());
  const session = db.create();
  const capture = db.startCall("chat", session, session.id, {
    estimatedInput:7, inputCeiling:null,
    blockUsage:[{block:"system",estimatedTokens:7,includedMessages:1,omittedMessages:0}],
  });
  assert.ok(capture);
  capture.recordRequest([{content:"테스트"}]);
  capture.recordTokens("inputTokens", 0);
  capture.workspaceRead({tool:"search_workspace",path:"",query:"기준",hits:[{path:"a.md",line:1,version:"a".repeat(64)}]});
  capture.finish("timeout","first");
  const [summary] = db.callList(true);
  const [detail] = db.callDetails();
  assert.ok(summary && detail && isCallLog(detail));
  assert.ok(matchesCallSource(detail,summary));
  assert.ok(matchesCallSource(detail,{id:detail.id,kind:"chat",session:session.id,failedTurnId:"first"}));
  assert.ok(!matchesCallSource(detail,{id:detail.id,kind:"chat",session:session.id,failedTurnId:"second"}));
  for (const change of [
    {id:crypto.randomUUID()}, {session:null}, {model:"other"}, {started:0}, {httpStatus:502},
    {usage:{inputTokens:1}}, {status:"completed" as const},
  ]) assert.ok(!matchesCallSource(detail,{...summary,...change}));
  for (const change of [
    {answer:{}}, {body:null}, {bodyLimited:1}, {answerLimited:"true"}, {headers:[1]}, {headers:{test:{}}},
    {request:null}, {request:{messageCount:1,contentBytes:1,maxTokens:-1}},
    {contextBudget:{...detail.contextBudget,blockUsage:[null]}}, {contextBudget:{blockUsage:[]}},
    {workspaceReads:[null]}, {workspaceReads:[{tool:"search_workspace",path:"",query:"a",hits:[{}]}]},
  ]) assert.ok(!isCallLog({...detail,...change}));
});

test("호출 로그 내보내기는 선택한 요약과 같은 순서의 완전한 상세 배열만 허용한다", t => {
  const db = new SessionStore(":memory:");
  t.after(() => db.close());
  const model = {provider:"openai",model:"fixture"} as const;
  db.startCall("chat",model,null)?.finish("completed");
  db.startCall("review",model,null)?.finish("failed");
  const list = db.callList(true);
  const logs = db.callDetails();
  assert.ok(isCallLogExport(logs,list));
  assert.ok(isCallLogExport(logs.slice(1),list.slice(1)));
  const [first,second] = logs;
  assert.ok(first && second);
  for (const invalid of [
    null, {logs}, [], [first], [first,first], [second,first],
    [first,{...second,kind:"review"}], [first,{...second,answer:null}],
    [first,{...second,usage:{inputTokens:0}}],
  ]) assert.ok(!isCallLogExport(invalid,list));
  db.startCall("chat",model,null)?.finish("completed");
  assert.ok(!isCallLogExport(db.callDetails(),list));
  assert.ok(isCallLogExport(db.callDetails(list.map(row=>row.id)),list));
});

test("최근 호출 요약은 저장된 모델 목록과 임베딩을 허용하고 중복 ID와 잘못된 사용량을 거절한다", t => {
  const db = new SessionStore(":memory:");
  t.after(() => db.close());
  const session = db.create();
  db.startCall("catalog", {provider:"gemini", model:""}, null)?.finish("completed");
  const embedding = db.startCall("embedding", {provider:"voyage", model:"voyage-3"}, session.id);
  assert.ok(embedding);
  embedding.recordTokens("inputTokens", 0);
  embedding.finish("completed");
  const rows = db.callList(true);
  assert.equal(rows.length, 2);
  assert.ok(isCallSummaryList(rows));
  assert.ok(isCallSummaryList([]));
  const [first] = rows;
  assert.ok(first);
  const hundred = Array.from({length:100}, () => ({...first, id:crypto.randomUUID()}));
  assert.ok(isCallSummaryList(hundred));
  assert.ok(!isCallSummaryList([...hundred, first]));
  assert.ok(!isCallSummaryList([first, first]));
  assert.ok(!isCallSummaryList({items:rows}));
  for (const change of [
    {id:"invalid"}, {session:""}, {provider:"unknown"}, {model:{}}, {kind:"constructor"},
    {started:1e20}, {durationMs:null}, {status:"unknown"}, {httpStatus:"200"},
    {usage:[]}, {usage:null}, {usage:{inputTokens:"0"}}, {usage:{outputTokens:-1}},
    {usage:{inputTokens:1.5}}, {usage:{totalTokens:Number.MAX_SAFE_INTEGER + 1}},
  ]) assert.ok(!isCallSummaryList([first, {...first, id:crypto.randomUUID(), ...change}]));
});

test("실패 턴은 보관 중인 연결 로그만 가리킨다", t => {
  const db = new SessionStore(":memory:");
  t.after(() => db.close());
  const session = db.create();
  const turn = "failed-turn";
  db.begin(session, turn, "진단");
  db.startCall("chat", session, session.id)?.finish("completed");
  const failure = db.startCall("chat", session, session.id);
  assert.ok(failure);
  failure.finish("failed", turn);
  db.finish(turn, "failed");
  assert.equal(db.turns(session.id)[0]?.failedCallId, failure.id);

  db.setLogsEnabled(false);
  db.begin(session, "unlogged", "기록 끔");
  assert.equal(db.startCall("chat", session, session.id), undefined);
  db.finish("unlogged", "failed");
  db.setLogsEnabled(true);
  db.startCall("chat", session, session.id)?.finish("failed"); // Older logs have no turn ID.
  assert.equal(db.turns(session.id)[1]?.failedCallId, undefined);
  for (let i = 0; i < 100; i++) db.startCall("chat", session, session.id)?.finish("completed");
  assert.equal(db.turns(session.id)[0]?.failedCallId, undefined);
});

test("월간 집계는 같은 그룹의 중복과 잘못된 호출 수·토큰 보고를 거부한다", () => {
  const row = {projectId:"",projectName:null,provider:"openai",model:"교정",kind:"chat",calls:2,tokens:{}};
  const other = {...row,kind:"review"};
  assert.ok(isMonthlyUsageList([]));
  assert.ok(isMonthlyUsageList([row,other,{...row,provider:"voyage",kind:"embedding"}]));
  assert.ok(!isMonthlyUsageList([row,row]));
  assert.ok(!isMonthlyUsageList([{...row,projectId:"a",projectName:"전시"},{...other,projectId:"a",projectName:"출판"}]));
  assert.ok(!isMonthlyUsageList([row,{...other,calls:Number.MAX_SAFE_INTEGER}]));
  for (const patch of [
    {projectId:null}, {projectName:1}, {projectName:"전시"}, {provider:"mock"}, {provider:"unknown"}, {model:{}},
    {kind:"catalog"}, {kind:"unknown"}, {calls:0}, {calls:1.5}, {tokens:[]}, {tokens:null},
    {tokens:{other:{total:"12",reports:1}}},
  ]) assert.ok(!isMonthlyUsageList([row,{...other,...patch}]));
  for (const item of [null, {total:"0",reports:0}, {total:"1",reports:3}, {total:"2",reports:1.5},
    ...[1,"","-1","1.5","0xff","1e3"," 2","9".repeat(33)].map(total=>({total,reports:1})),
  ]) assert.ok(!isMonthlyUsageList([{...row,tokens:{cacheWriteTokens:item}}]));
});

test("월간 사용량은 종료 월과 시작 프로젝트로 합산하고 상세 기록 교체 후에도 유지한다", t => {
  const folder = mkdtempSync(join(tmpdir(), "ags-monthly-"));
  let db = new SessionStore(join(folder, "sessions.sqlite"));
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-30T23:59:59Z") });
  const model = { provider: "custom", model: "fixture" } as const;
  const project = db.addProject("전시");
  const section = db.addSection(project, "검토");
  const session = db.create(model, section);
  const paid = db.startCall("review", model, session.id);
  assert.ok(paid);
  paid.recordTokens("cachedInputTokens", 0);
  paid.recordTokens("inputTokens", Number.MAX_SAFE_INTEGER);
  db.changeSessionSection(session.id, null, section, 0);
  t.mock.timers.tick(2000);
  paid.finish("completed");
  paid.finish("completed");
  db.changeSessionSection(session.id, section, null, 1);
  const next = db.startCall("review", model, session.id);
  next?.recordTokens("inputTokens", 2);
  next?.finish("cancelled");
  for (let i = 0; i < 101; i++) db.startCall("chat", model, null)?.finish("completed");
  db.startCall("catalog", model, null)?.finish("completed");
  db.startCall("chat", { provider: "mock", model: "" }, null)?.finish("completed");
  db.setLogsEnabled(false);
  assert.equal(db.startCall("chat", model, session.id), undefined);
  db.close();
  db = new SessionStore(join(folder, "sessions.sqlite"));
  assert.deepEqual(db.monthlyUsage("2026-11"), []);
  const totals = db.monthlyUsage("2026-12");
  assert.ok(isMonthlyUsageList(totals));
  assert.equal(totals.length, 2);
  assert.deepEqual(totals.find(row => row.projectId === project), {
    ...model, kind: "review", calls: 2, projectId: project, projectName: "전시",
    tokens: { inputTokens: { total: "9007199254740993", reports: 2 }, cachedInputTokens: { total: "0", reports: 1 } },
  });
  assert.equal(totals.find(row => row.projectId === "")?.calls, 101);
  assert.equal(db.callList().length, 100);
  db.clearCallLogs();
  assert.deepEqual(db.monthlyUsage("2026-12"), []);
});

test("호출별 본문과 답변은 독립적으로 제한되며 비밀값 제거 후 재시작까지 유지된다", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "ags-logs-"));
  const path = join(folder, "sessions.sqlite");
  let db = new SessionStore(path);
  t.after(() => {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const start = () => db.startCall("chat", { provider: "custom", model: "fixture" }, null);
  const a = start(),
    b = start();
  assert.ok(a && b);
  a.protect("fixture-password");
  const hit = { path: "자료/fixture-password.md", line: 2, version: "a".repeat(64) };
  a.workspaceRead({ tool: "search_workspace", path: "", query: "fixture-password", hit, matched: true, skipped: true });
  a.workspaceRead({ tool: "search_workspace", path: "", query: "전시", hits: [hit, { ...hit, path: "fixture-password.txt" }] });
  assert.equal(hit.path, "자료/fixture-password.md");
  a.bytes(Buffer.from(`${"a".repeat(65533)}fix`));
  a.bytes(Buffer.from("ture-password"));
  a.answer("답".repeat(70000));
  a.recordTokens("outputTokens", 7);
  a.recordTokens("cachedInputTokens", 0);
  b.answer("두 번째 호출");
  b.finish("cancelled");
  a.finish("timeout");
  const [first, second] = db.callDetails();
  assert.ok(first && second);
  assert.equal(first.bodyLimited, true);
  assert.ok(!first.body.endsWith("fix"));
  assert.equal(first.answerLimited, true);
  assert.equal(first.answer.length, 65536);
  assert.equal(second.answer, "두 번째 호출");
  assert.equal(second.status, "cancelled");
  assert.ok(!("body" in (db.callList()[0] ?? {})));
  db.setLogsEnabled(false);
  assert.equal(start(), undefined);
  db.close();
  db = new SessionStore(path);
  assert.equal(db.logsEnabled(), false);
  const summaries = db.callList();
  assert.ok(summaries.every(row => !("usage" in row)));
  assert.deepEqual(db.callList(true), [
    { ...summaries[0], usage: { outputTokens: 7, cachedInputTokens: 0 } },
    summaries[1],
  ]);
  assert.equal(db.callDetails(first.id)[0]?.body, first.body);
  assert.deepEqual(db.callDetails(first.id)[0]?.workspaceReads, [{
    tool: "search_workspace", path: "", query: "[가림]", hit: { ...hit, path: "자료/[가림].md" }, matched: true, skipped: true,
  }, {
    tool: "search_workspace", path: "", query: "전시",
    hits: [{ ...hit, path: "자료/[가림].md" }, { ...hit, path: "[가림].txt" }],
  }]);
  db.setLogsEnabled(true);
  for (let n = 0; n < 101; n++) start()?.finish("completed");
  assert.equal(db.callList().length, 100);
  assert.deepEqual(db.callDetails(first.id), []);
  const inFlight = start();
  db.setLogsEnabled(false);
  assert.equal(db.clearCallLogs(), 100);
  assert.equal(db.logsEnabled(), false);
  inFlight?.finish("completed");
  assert.equal(db.callList().length, 1);
  assert.equal(db.clearCallLogs(), 1);
  db.close();
  db = new SessionStore(path);
  assert.deepEqual(db.callDetails(), []);
});
