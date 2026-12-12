import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionStore } from "../apps/server/src/sessions.ts";

test("폴더 시작은 대화 소속 충돌 시 프로젝트와 일반 섹션을 함께 되돌린다", t => {
  const store = new SessionStore(":memory:");
  t.after(() => store.close());
  const { id } = store.create();
  const root = { path: "/example", identity: "1:2" };
  const target = { name: "예제", writable: false };
  assert.throws(() => store.startFolder(id, 1, root, target), /session_section_changed/);
  assert.deepEqual(store.catalog(), { projects: [], sections: [] });
  const first = store.startFolder(id, 0, root, target);
  assert.equal(first.sectionLabel, "예제 / 일반");
  assert.equal(first.sectionRevision, 1);
  assert.equal(store.catalog().projects[0]?.writable, false);
  const other = store.create();
  assert.throws(() => store.startFolder(other.id, 0, root, target), /folder_changed/);
  assert.throws(() => store.startFolder(other.id, 0, { ...root, identity: "1:3" }, target), /folder_changed/);
  assert.equal(store.catalog().projects.length, 1);
  assert.ok(first.sectionId && first.projectId);
  const reuse = { sectionId: first.sectionId, writable: false };
  assert.throws(() => store.startFolder(other.id, 0, root, { ...reuse, writable: true }), /folder_changed/);
  assert.throws(() => store.startFolder(other.id, 0, { path: "/other", identity: "1:4" }, reuse), /folder_changed/);
  assert.equal(store.get(other.id)?.sectionId, null);
  assert.equal(store.startFolder(other.id, 0, root, reuse).sectionId, first.sectionId);
  assert.equal(store.catalog().sections.length, 1);
});
