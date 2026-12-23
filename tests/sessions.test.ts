import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { isFileActivityList, isProjectList, isWorkspaceCatalog } from "../packages/contracts/src/workspace.ts";

test("중복 활성 턴을 막고 비정상 종료된 턴의 부분 텍스트와 프리셋을 복원한다", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ags-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "test.sqlite");
  const first = new SessionStore(path);
  const a = first.create();
  const b = first.create();
  first.setPreset(a.id, "coding");
  const configured = first.get(a.id);
  assert.ok(configured);
  assert.ok(first.begin(configured, "turn1", "첫 작업"));
  first.append("turn1", "받은 조각");
  assert.equal(first.begin(configured, "turn2", "중복"), false);
  assert.throws(() => new SessionStore(path));
  assert.equal(first.turns(a.id)[0]?.status, "streaming");
  first.close();
  const second = new SessionStore(path);
  try {
    assert.equal(second.get(a.id)?.preset, "coding");
    assert.equal(second.get(a.id)?.title, "첫 작업");
    assert.deepEqual(
      second.turns(a.id).map((row) => ({ ...row })),
      [
        {
          id: "turn1",
          message: "첫 작업",
          reply: "받은 조각",
          status: "interrupted",
          finishReason: null,
          preset: "coding",
          provider: "mock",
          model: "",
        },
      ],
    );
    assert.deepEqual(second.turns(b.id), []);
    assert.ok(second.begin(configured, "turn3", "재개"));
  } finally {
    second.close();
  }
});

test("v9 작업실의 기존 대화를 유지하고 보관 상태를 재시작 후 복원한다", t => {
  const dir = mkdtempSync(join(tmpdir(), "ags-session-archive-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "sessions.sqlite");
  let db = new SessionStore(path);
  const project = db.addProject("기존 프로젝트");
  const section = db.addSection(project, "이전 섹션");
  const session = db.create(undefined, section);
  const { id } = session;
  db.begin(session, "source", "기존 결정");
  db.finish("source", "completed");
  db.reserveCheckpoint(id, "source", "source", "saved.md", "version");
  db.finishCheckpoint("saved.md", true);
  db.close();
  const legacy = new DatabaseSync(path);
  legacy.exec("DROP INDEX unacknowledged_reviews; ALTER TABLE reviews DROP COLUMN acknowledged");
  legacy.exec("ALTER TABLE context_limits DROP COLUMN logKeepTurns");
  legacy.exec("ALTER TABLE checkpoints DROP COLUMN savedAt; ALTER TABLE turns DROP COLUMN finishReason; DROP TRIGGER clear_checkpoints; ALTER TABLE checkpoints DROP COLUMN sectionId; ALTER TABLE sessions DROP COLUMN sectionRevision; DROP TABLE archived_sessions; PRAGMA user_version=9");
  legacy.close();
  db = new SessionStore(path);
  assert.equal(db.get(id)?.archived, false);
  db.changeSessionSection(id, null, section, 0);
  assert.equal(db.recentCheckpoints(section)[0]?.path, "saved.md");
  db.setSessionArchived(id, true);
  db.close();
  db = new SessionStore(path);
  try {
    assert.equal(db.list()[0]?.archived, true);
    db.setSessionArchived(id, false);
    assert.equal(db.get(id)?.archived, false);
  } finally {
    db.close();
  }
});

test("이전 CRLF 프리셋의 재등록은 기존 ID와 원본을 보존한다", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ags-preset-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "sessions.sqlite");
  new SessionStore(path).close();
  const old = new DatabaseSync(path);
  const id = "custom-00000000-0000-4000-8000-000000000001";
  const original = "# 원칙\r\n근거를 확인한다.\r\n";
  old.exec("DROP INDEX unacknowledged_reviews; ALTER TABLE reviews DROP COLUMN acknowledged");
  old.exec("ALTER TABLE context_limits DROP COLUMN logKeepTurns");
  old.exec("ALTER TABLE checkpoints DROP COLUMN savedAt; ALTER TABLE turns DROP COLUMN finishReason; DROP TRIGGER clear_checkpoints; ALTER TABLE checkpoints DROP COLUMN sectionId; ALTER TABLE sessions DROP COLUMN sectionRevision; ALTER TABLE custom_presets DROP COLUMN archived; PRAGMA user_version=7");
  old.prepare("INSERT INTO custom_presets VALUES(?,?,?)").run(id, "역사", original);
  old.close();
  const store = new SessionStore(path);
  try {
    const saved = store.addPreset("역사", "# 원칙\n근거를 확인한다.\n");
    assert.equal(saved.id, id);
    assert.equal(saved.instructions, original);
    assert.throws(() => store.addPreset("역사", original.trimEnd()), /preset_name_taken/);
    assert.equal(store.customPresets().length, 1);
  } finally {
    store.close();
  }
});

test("프로젝트별 최신 파일 활동 100건을 재시작 뒤에도 유지한다", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ags-activity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "sessions.sqlite"),
    db = new SessionStore(path);
  const a = db.addProject("첫 프로젝트"),
    b = db.addProject("다른 프로젝트");
  db.recordFileActivity(b, "search", "", null);
  for (let i = 1; i <= 105; i++) db.recordFileActivity(a, "file", "notes.md", null, i, i);
  db.close();
  const reopened = new SessionStore(path);
  try {
    const rows = reopened.fileActivity(a);
    assert.ok(isProjectList(reopened.catalog().projects));
    assert.ok(isWorkspaceCatalog(reopened.catalog()));
    assert.ok(isFileActivityList(rows, a));
    assert.equal(isFileActivityList(rows, b), false);
    assert.ok(isFileActivityList(reopened.fileActivity(b), b));
    assert.equal(rows.length, 100);
    assert.equal(rows[0]?.start, 105);
    assert.equal(rows.at(-1)?.start, 6);
    assert.equal(reopened.fileActivity(b).length, 1);
  } finally {
    reopened.close();
  }
});

test("파일 패널은 섹션의 소속과 중복 ID, 폴더 및 현재 상태 정보를 함께 확인한다", () => {
  const projectId = crypto.randomUUID();
  const project = { id: projectId, name: "교정", writable: false, root: null };
  const section = { id: crypto.randomUUID(), projectId, name: "일반", stateKey: null, statePath: null, stateVersion: null };
  const catalog = { projects: [project], sections: [section] };
  assert.ok(isWorkspaceCatalog({ projects: [], sections: [] }));
  assert.ok(isWorkspaceCatalog(catalog));
  assert.ok(isWorkspaceCatalog({ folderPicker: true, projects: [{ ...project, root: "자료", rootKey: "a".repeat(64) }],
    sections: [{ ...section, stateKey: crypto.randomUUID(), statePath: "자료/현재.md", stateVersion: "b".repeat(64) }] }));
  for (const invalid of [null, [], {}, { ...catalog, folderPicker: "false" }, { ...catalog, sections: [null] },
    { ...catalog, sections: [section, section] }, { ...catalog, projects: [] }, { ...catalog, sections: [] },
    { ...catalog, projects: [{ ...project, rootKey: "invalid" }] }])
    assert.equal(isWorkspaceCatalog(invalid), false);
  for (const change of [{ id: "x" }, { projectId: crypto.randomUUID() }, { name: " " }, { stateKey: crypto.randomUUID() },
    { statePath: "/private" }, { stateVersion: {} }])
    assert.equal(isWorkspaceCatalog({ ...catalog, sections: [{ ...section, ...change }] }), false);
});

test("프로젝트 활동은 중복된 프로젝트와 순서·시각·경로·줄 범위가 잘못된 기록을 거부한다", () => {
  const id = crypto.randomUUID();
  const project = { id, name: "교정", writable: false, root: null };
  assert.ok(isProjectList([project]));
  for (const list of [null, [project, project], [null], [{ ...project, id: "../" }], [{ ...project, name: " " }]])
    assert.equal(isProjectList(list), false);

  const row = { id: 2, projectId: id, time: Date.now(), action: "file", path: "초안/본문.md",
    start: 1, end: 2, error: null, backup: null };
  const write = { ...row, id: 1, action: "write", start: null, end: null, backup: `${crypto.randomUUID()}.bak` };
  assert.ok(isFileActivityList([], id));
  assert.ok(isFileActivityList([row, write], id));
  assert.ok(isFileActivityList([{ ...write, action: "root_changed", path: null, backup: null }], id));
  for (const list of [null, [null], [row, row], [write, row], Array.from({ length: 101 }, (_, i) => ({ ...row, id: 101 - i }))])
    assert.equal(isFileActivityList(list, id), false);
  for (const change of [{ id: 0 }, { projectId: undefined }, { time: 1e20 }, { action: "constructor" },
    { path: "/secret" }, { path: "../원문" }, { path: "C:\\private" }, { start: 0 }, { end: null },
    { start: 3 }, { backup: "../private" }, { error: {} }])
    assert.equal(isFileActivityList([{ ...row, ...change }], id), false);
});

test("첨부 자료는 대화별로 복원되고 같은 요청을 재시도해도 중복되지 않는다", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ags-refs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "sessions.sqlite"),
    db = new SessionStore(path);
  const a = db.create(),
    b = db.create(),
    project = db.addProject("자료");
  const attach = (line: number) => db.addReference(a.id, project, "notes.md", "v", line, line, "선택한 줄");
  const first = attach(1);
  assert.ok(first);
  for (let line = 2; line <= 8; line++) assert.ok(attach(line));
  assert.equal(attach(9), null);
  assert.equal(attach(1), first);
  db.removeReference(b.id, first);
  db.close();
  const next = new SessionStore(path);
  try {
    assert.equal(next.references(a.id).length, 8);
    assert.equal(next.references(b.id).length, 0);
    assert.equal(next.fileActivity(project).length, 8);
    assert.ok(!JSON.stringify(next.fileActivity(project)).includes("선택한 줄"));
    next.removeReference(a.id, first);
    assert.equal(next.references(a.id).length, 7);
  } finally {
    next.close();
  }
});

test("기존 파일 첨부를 유지하고 지식 참조 설정을 재시작 후에도 복원한다", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "ags-knowledge-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "sessions.sqlite");
  let store = new SessionStore(path);
  const session = store.create();
  const project = store.addProject("전시");
  const file = store.addReference(session.id, project, "이전.md", "v1", 1, 1, "파일");
  store.close();
  const old = new DatabaseSync(path);
  old.exec("ALTER TABLE context_limits DROP COLUMN logKeepTurns");
  old.exec("ALTER TABLE checkpoints DROP COLUMN savedAt; ALTER TABLE turns DROP COLUMN finishReason; DROP TRIGGER clear_checkpoints; ALTER TABLE checkpoints DROP COLUMN sectionId; ALTER TABLE sessions DROP COLUMN sectionRevision; DROP TABLE custom_presets; ALTER TABLE shared_prompt DROP COLUMN responseLanguage; ALTER TABLE file_references DROP COLUMN kind; DROP TABLE reviews; PRAGMA user_version=3");
  old.close();
  store = new SessionStore(path);
  try {
    assert.equal(store.references(session.id)[0]?.id, file);
    assert.equal(store.references(session.id)[0]?.kind, "file");
    assert.throws(
      () => store.addReference(session.id, project, "이전.md", "v1", 1, 1, "파일", "knowledge"),
      /reference_kind_conflict/,
    );
    store.addReference(session.id, project, "출처.md", "v2", 3, 3, "지식", "knowledge");
    store.setKnowledgeEnabled(false);
    assert.throws(
      () => store.addReference(session.id, project, "출처.md", "v2", 4, 4, "지식", "knowledge"),
      /knowledge_disabled/,
    );
  } finally {
    store.close();
  }
  store = new SessionStore(path);
  try {
    assert.equal(store.memoryEnabled(), true);
    assert.equal(store.knowledgeEnabled(), false);
    assert.deepEqual(
      store.references(session.id).map((r) => [r.kind, r.paused]),
      [
        ["file", false],
        ["knowledge", true],
      ],
    );
    store.setMemoryEnabled(false);
    store.setKnowledgeEnabled(true);
    assert.equal(store.references(session.id)[1]?.paused, false);
    assert.equal(store.memoryEnabled(), false);
  } finally {
    store.close();
  }
});

test("대화 본문 검색은 한글·기호를 문자 그대로 찾고 턴 위치와 제한된 문맥을 반환한다", async t => {
  const db = new SessionStore(":memory:");
  t.after(() => db.close());
  const a = db.create(), b = db.create();
  const term = "한글 '%_";
  db.begin(a, "a1", "관련 없는 첫 질문");
  db.finish("a1", "completed");
  db.begin(b, "b1", term.normalize("NFD"));
  db.finish("b1", "completed");
  db.begin(a, "a2", `${"📝".repeat(40)}x${term}${"뒤".repeat(60)}`);
  db.append("a2", `부분 답변 ${term}`);
  db.finish("a2", "cancelled");
  for (let i = 0; i < 34; i++) {
    db.begin(b, `other-${i}`, "빈도");
    db.finish(`other-${i}`, "completed");
  }
  const { results, truncated } = await db.searchTurns(term.normalize("NFD"));
  assert.equal(truncated, false);
  assert.deepEqual(results.map(h => [h.sessionId, h.turnId, h.turnNumber, h.field]), [
    [a.id, "a2", 2, "message"], [a.id, "a2", 2, "reply"], [b.id, "b1", 1, "message"],
  ]);
  assert.equal(results[0]?.title, "관련 없는 첫 질문");
  const snippet = results[0]?.snippet;
  assert.ok(snippet?.startsWith("…") && snippet.endsWith("…") && snippet.isWellFormed() && snippet.includes(term));
  assert.equal(results[1]?.snippet, `부분 답변 ${term}`);
  assert.equal(results[2]?.snippet, term);
  assert.deepEqual(await db.searchTurns("%X"), { results: [], truncated: false });
  const common = await db.searchTurns("빈도");
  assert.equal(common.truncated, true);
  assert.equal(common.results.length, 30);
  assert.equal(common.results.at(-1)?.turnId, "other-4");
});

test("보관 대화 삭제는 확인한 상태만 원자적으로 지우고 별도 검토 대화를 보존한다", t => {
  const dir = mkdtempSync(join(tmpdir(), "ags-delete-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "sessions.sqlite");
  const db = new SessionStore(path);
  const source = db.create();
  const model = { provider: "mock", model: "" } as const;
  db.startReview(source.id, "first-review", model, "삭제할 검토 대화");
  db.finishReview("first-review", "결과");
  const id = db.review(source.id)?.reviewer;
  assert.ok(id);
  const target = db.requireSession(id);
  const beforeArchive = db.prepareDeletion(id);
  db.setSessionArchived(id, true);
  assert.throws(() => db.deleteSession(id, beforeArchive.confirmation), /delete_changed/);
  const stale = db.prepareDeletion(id);
  db.setSessionArchived(id, false);
  db.setSessionArchived(id, true);
  assert.throws(() => db.deleteSession(id, stale.confirmation), /delete_changed/);
  const beforeSend = db.prepareDeletion(id);
  assert.ok(db.begin(target, "next-turn", "실험 메모"));
  assert.throws(() => db.deleteSession(id, beforeSend.confirmation), /delete_busy/);
  db.finish("next-turn", "completed");
  assert.throws(() => db.deleteSession(id, beforeSend.confirmation), /delete_changed/);
  db.startReview(id, "second-review", model, "다른 검토에 보낸 발췌");
  assert.throws(() => db.prepareDeletion(id), /delete_busy/);
  db.finishReview("second-review", "별도 검토 결과");
  const separate = db.review(id)?.reviewer;
  assert.ok(separate);
  const project = db.addProject("보존할 폴더");
  const section = db.addSection(project, "요약");
  db.changeSessionSection(id, section, null, 0);
  db.reserveCheckpoint(id, "next-turn", "next-turn", "summary.md", "fixture-version");
  db.finishCheckpoint("summary.md", true);
  db.addReference(id, project, "file.md", "v1", 1, 1, "첨부");
  db.setLimits(id, { turns: 4, inputBudget: null, outputBudget: null });
  db.setSources(id, { memory: "목표", retrieval: "", revision: 0 });
  db.startCall("chat", model, id)?.finish("completed");
  db.startCall("chat", model, source.id)?.finish("completed");
  const approved = db.prepareDeletion(id);
  assert.equal(approved.turns, 2);
  assert.equal(approved.savedSummaries, 1);
  db.recordCompletion("summary.md", { text: "검토 완료", path: "file.md", version: "v1", start: 1, end: 1, excerpt: "근거" });
  assert.throws(() => db.deleteSession(id, approved.confirmation), /delete_changed/);
  const updated = db.prepareDeletion(id);
  assert.equal(updated.completions, 1);
  db.deleteSession(id, updated.confirmation);
  assert.throws(() => db.deleteSession(id, approved.confirmation), /unknown_session/);
  assert.deepEqual(db.reviewHistory(source.id), []);
  assert.equal(db.turns(separate)[0]?.reply, "별도 검토 결과");
  assert.deepEqual(db.recentCheckpoints(section), []);
  assert.deepEqual(db.references(id), []);
  assert.deepEqual(db.callList().map(row => row.session), [source.id]);
  db.close();
  const check = new DatabaseSync(path);
  try {
    assert.deepEqual(check.prepare("PRAGMA foreign_key_check").all(), []);
    for (const table of ["session_sources", "context_limits", "turns", "archived_sessions"]) {
      assert.equal(check.prepare(`SELECT 1 FROM ${table} WHERE session_id=?`).get(id), undefined);
    }
  } finally { check.close(); }
});
