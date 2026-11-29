import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionStore } from "../apps/server/src/sessions.ts";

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
