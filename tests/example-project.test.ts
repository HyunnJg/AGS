import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createExampleProject } from "../apps/server/src/example-project.ts";
import { SessionStore } from "../apps/server/src/sessions.ts";

test("첫 예제를 동시에 요청해도 완성된 복사본과 일반 섹션은 하나만 남는다", async t => {
  const directory = await mkdtemp(join(tmpdir(), "ags-first-project-"));
  const state = join(directory, "private");
  const store = new SessionStore(":memory:");
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  await assert.rejects(createExampleProject(store, state), /example_unavailable/);
  assert.equal(store.hasProjects(), false);
  await mkdir(state);
  const results = await Promise.allSettled([createExampleProject(store, state), createExampleProject(store, state)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.ok(results.some(result => result.status === "rejected" && result.reason.message === "workspace_not_empty"));
  const { projects, sections } = store.catalog();
  assert.equal(projects.length, 1);
  const project = projects[0];
  assert.ok(project?.root);
  assert.equal(dirname(project.root), await realpath(directory));
  assert.equal(project.writable, false);
  assert.equal(sections.length, 1);
  assert.equal(sections[0]?.projectId, project.id);
  assert.equal((await readdir(directory)).length, 2);
});
