import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CheckpointService } from "../apps/server/src/checkpoints.ts";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { checkpointSource, loadCheckpoints } from "../apps/server/src/section-state.ts";
import { registerFolder } from "../apps/server/src/workspace-files.ts";
import { configureProviders } from "../packages/providers/src/compatible.ts";
import type { CheckpointDraft } from "../packages/contracts/src/checkpoints.ts";

test("긴 질문과 답변의 끝을 같은 출처로 전송하고 승인한 결정을 새 대화에서 읽는다", async t => {
  const base = await mkdtemp(join(tmpdir(), "ags-checkpoint-tail-"));
  const folder = join(base, "project"), privateDir = join(base, "private");
  const store = new SessionStore(":memory:");
  t.after(async () => { store.close(); await rm(base, { recursive: true, force: true }); });
  await mkdir(folder);
  await mkdir(privateDir);
  const project = store.addProject("게임 설계");
  const section = store.addSection(project, "전투");
  store.linkRoot(project, null, await registerFolder(folder, privateDir), true);
  const model = { provider: "openai", model: "fixture-model" } as const;
  const session = store.create(model, section);
  const proposed = "초기 제안은 재도전 5회다.";
  const final = "최종 결정: 재도전은 2회로 확정한다.";
  const pending = "미해결: 재도전 대기 시간은 추가 측정한다.";
  const reply = [proposed, "🧩".repeat(1800), "중간에만 있는 비교표", "🧩".repeat(1800), final, pending].join("\n");
  assert.ok(!Array.from(reply).slice(0, 3000).join("").includes(final));
  const boundary = "🧩".repeat(3000);
  const messages = [boundary, `${boundary}끝`];
  for (const question of messages) {
    const id = randomUUID();
    store.begin(session, id, question);
    store.append(id, reply);
    store.finish(id, "completed");
  }
  let sent: { 번호: number; 질문: string; 답변: string }[] = [];
  const providers = configureProviders({ AGS_OPENAI_API_KEY: "fixture-only" }, async (_url, init) => {
    sent = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    const summary = sent[0]?.답변.split("\n").filter(line => /^(최종 결정|미해결):/.test(line)).join("\n");
    const frame = JSON.stringify({ choices: [{ delta: { content: summary } }] });
    return new Response(`data: ${frame}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const service = new CheckpointService();
  const run = (body: unknown) => service.run(store, session, body, providers, privateDir, new AbortController().signal);
  const draft = await run({ action: "draft", ...model }) as CheckpointDraft;
  assert.deepEqual(sent, draft.sources.map((s, i) => ({ 번호: i + 1, 질문: s.question, 답변: s.reply })));
  assert.equal(sent[0]?.질문, boundary);
  assert.ok(sent[1]?.질문.endsWith("끝") && sent[1].질문.includes("[중간 생략]"));
  for (const { 질문, 답변 } of sent) {
    assert.ok(질문.isWellFormed() && 답변.isWellFormed());
    assert.equal(Array.from(질문).length, 3000);
    assert.equal(Array.from(답변).length, 3000);
    assert.ok(답변.startsWith(proposed) && 답변.endsWith(pending) && !답변.includes("비교표"));
  }
  assert.equal(draft.summary, `${final}\n${pending}`);
  await run({ ...draft, action: "save", approved: true });
  const fresh = store.create(model, section);
  const [memory] = await loadCheckpoints(store, fresh.sectionId);
  assert.ok(memory);
  assert.ok(memory.text.includes(draft.summary));
  const { turns } = await checkpointSource(store, fresh.id, memory.version);
  assert.deepEqual(turns.map(turn => turn.message), messages);
  assert.ok(turns.every(turn => turn.reply === reply));
});

test("체크포인트는 완료 턴 8개 단위로 전진하고 중복 승인과 발행 중단을 복구한다", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "ags-checkpoint-")),
    dir = join(base, "private"),
    folder = join(base, "demo");
  await mkdir(dir);
  await mkdir(folder);
  const database = join(dir, "test.sqlite");
  let db = new SessionStore(database);
  t.after(async () => {
    db.close();
    await rm(base, { recursive: true, force: true });
  });
  const project = db.addProject("전시"),
    section = db.addSection(project, "사료"),
    other = db.addSection(project, "사진");
  const session = db.create(undefined, section),
    root = await registerFolder(folder, dir);
  const service = new CheckpointService(),
    providers = configureProviders({});
  const run = (data: unknown) => service.run(db, session, data, providers, dir, new AbortController().signal);
  const draft = async () => (await run({ action: "draft", provider: "mock", model: "" })) as CheckpointDraft;
  const save = (d: CheckpointDraft) => run({ ...d, action: "save", approved: true });
  for (let i = 0; i < 10; i++) {
    const id = randomUUID();
    db.begin(session, id, `결정: 일정 ${i}`);
    db.append(id, "응답");
    db.finish(id, i === 1 ? "cancelled" : "completed");
  }
  db.linkRoot(project, null, root);
  await assert.rejects(draft(), /write_disabled/);
  db.linkRoot(project, root.path, root, true);
  assert.equal(db.pendingCheckpointCount(session.id), 9);
  const a = await draft();
  assert.equal(a.count, 8);
  assert.equal(a.sources[1]?.question, "결정: 일정 2");
  await assert.rejects(run({ ...a, action: "save", approved: false }), /invalid_checkpoint/);
  assert.equal(db.recentCheckpoints(section).length, 0);
  db.setUpdateMemoryEnabled(false);
  await assert.rejects(save(a), /checkpoint_disabled/);
  db.setUpdateMemoryEnabled(true);
  await save(a);
  await save(a);
  assert.equal(db.pendingCheckpointCount(session.id), 1);
  const file = await readFile(join(folder, a.path), "utf8");
  assert.match(file, /첫 턴/);
  assert.equal(db.recentCheckpoints(section).length, 1);
  assert.deepEqual(await loadCheckpoints(db, other), []);
  // Simulate shutdown between publishing the approved file and confirming its SQLite receipt.
  const entry = db.checkpoint(session.id, a.first);
  assert.ok(entry);
  const viewer = db.create(undefined, section);
  assert.deepEqual((await checkpointSource(db, viewer.id, entry.version)).turns.map(turn => turn.id),
    a.sources.map(source => source.id));
  await assert.rejects(checkpointSource(db, db.create(undefined, other).id, entry.version), /checkpoint_source_unavailable/);
  db.setMemoryEnabled(false);
  await assert.rejects(checkpointSource(db, viewer.id, entry.version), /checkpoint_source_unavailable/);
  db.setMemoryEnabled(true);
  db.close();
  const { DatabaseSync } = await import("node:sqlite");
  const edit = new DatabaseSync(database);
  edit.prepare("UPDATE checkpoints SET saved=0 WHERE path=?").run(a.path);
  edit.close();
  db = new SessionStore(database);
  const b = await draft();
  assert.equal(b.count, 1);
  assert.equal(db.checkpoint(session.id, a.first)?.saved, 1);
  // A reserved but never published file must not consume the range.
  db.reserveCheckpoint(session.id, b.first, b.last, b.path, entry.version);
  assert.equal((await draft()).first, b.first);
  await writeFile(join(folder, b.path), "별도 문서");
  await assert.rejects(save(b), /write_conflict/);
  assert.equal(await readFile(join(folder, b.path), "utf8"), "별도 문서");
  await writeFile(join(folder, a.path), "미확인 변경");
  await assert.rejects(checkpointSource(db, viewer.id, entry.version), /checkpoint_source_unavailable/);
  assert.equal((await loadCheckpoints(db, section))[0]?.text, "");
  db.setMemoryEnabled(false);
  assert.deepEqual(await loadCheckpoints(db, section), []);
  db.changeSessionSection(session.id, null, section, 0);
  const reassigned = db.changeSessionSection(session.id, other, null, 1);
  assert.ok(reassigned);
  assert.equal(db.recentCheckpoints(section)[0]?.path, a.path);
  assert.deepEqual(db.recentCheckpoints(other), []);
  await assert.rejects(service.run(db, reassigned, { ...b, action: "save", approved: true },
    providers, dir, new AbortController().signal), /invalid_checkpoint/);
  db.linkRoot(project, root.path, null);
  assert.deepEqual(db.recentCheckpoints(section), []);
  db.linkRoot(project, null, root, true);
  await assert.rejects(save(b), /invalid_checkpoint/);
});
