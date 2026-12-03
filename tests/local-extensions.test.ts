import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { LocalExtensions, verifiedSource } from "../apps/server/src/local-extensions.ts";
import type { FileReference } from "../packages/contracts/src/workspace.ts";

test("배포 스크립트의 변경과 누락을 차단하고 줄바꿈 형식만 허용한다", t => {
  const root = mkdtempSync(join(tmpdir(), "ags-integrity-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const file = pathToFileURL(join(root, "sample.py"));
  const digest = createHash("sha256").update("# sample\n").digest("hex");
  assert.throws(() => verifiedSource(file, digest), /extension_integrity/);
  writeFileSync(file, "# sample\r\n");
  assert.equal(verifiedSource(file, digest), "# sample\n");
  writeFileSync(file, "# modified\n");
  assert.throws(() => verifiedSource(file, digest), /extension_integrity/);
});

test("JS 확장은 승인한 배포본과 가동 중인 발췌만 처리하며 실행 중에도 회수된다", async t => {
  const root = mkdtempSync(join(tmpdir(), "ags-extension-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const host = new LocalExtensions(root, "");
  const item = host.list().find(row => row.id === "word-rank");
  assert.ok(item?.available);
  const refs: FileReference[] = ["북쪽", "남쪽 정원"].map((text,i) => ({
    id: String(i), project:"예시", path:"sample.md", start:i+1, end:i+1, kind:"file", version:"v1", paused:false, text,
  }));
  const input = {ids:["0","1"], input:"정원", approved:true, digest:item.digest};
  const run = () => host.run(item.id, input, () => refs, new AbortController().signal);
  await assert.rejects(run(), /extension_disabled/);
  assert.throws(() => host.configure(item.id, {enabled:true,approved:true,digest:"old"}), /extension_consent/);
  const enable = () => host.configure(item.id, {...input, enabled:true});
  enable();
  assert.equal(new LocalExtensions(root, "").list().find(row => row.id === item.id)?.enabled, true);
  assert.deepEqual(await run(), {protocol:1,rows:[{id:"1",value:1},{id:"0",value:0}]});
  const pending = run();
  host.configure(item.id, {enabled:false});
  await assert.rejects(pending, /extension_stopped|extension_disabled/);
  await assert.rejects(run(), /extension_disabled/);
  enable();
  const stale = run();
  if (refs[0]) refs[0].paused = true;
  await assert.rejects(stale, /extension_selection/);
  await assert.rejects(run(), /extension_selection/);
  assert.throws(() => host.configure("unlisted", {...input,enabled:true}), /unknown_extension/);
});

test("매니페스트 설정은 승인과 별도로 보관하고 오래된 수정과 선언 밖 값을 거절한다", t => {
  const root = mkdtempSync(join(tmpdir(), "ags-args-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const host = new LocalExtensions(root, "");
  const [citation, ranker] = host.list();
  assert.ok(citation && ranker);
  writeFileSync(join(root, "extension-word-rank.approval"), ranker.sourceDigest);
  assert.equal(host.list()[1]?.enabled, false);
  const save = (item: typeof ranker, values: unknown) => host.saveArgs(item.id, {digest:item.digest, revision:item.revision, values});
  assert.throws(() => save(citation, {caseSensitive:0, occurrence:"last"}), /extension_args/);
  assert.throws(() => save(citation, {caseSensitive:false, occurrence:"any"}), /extension_args/);
  for (const bad of [{}, {...ranker.values, minWordLength:0}, {...ranker.values, ignoredWords:"x".repeat(201)},
    {...ranker.values, extra:true}]) assert.throws(() => save(ranker, bad), /extension_args/);
  const values = {minWordLength:3, ignoredWords:"정원"};
  save(ranker, values);
  assert.throws(() => save(ranker, ranker.values), /extension_settings_changed/);
  const restored = new LocalExtensions(root, "").list();
  assert.deepEqual(restored[1]?.values, values);
  assert.equal(restored[1]?.enabled, false);
  assert.deepEqual(restored[0]?.values, citation.values);
  const previous = "597aef75402bdad9d1587751c8a0f64cb6f875291f84890e792ab990bd6dcc21";
  writeFileSync(join(root,"extension-word-rank.approval"), previous);
  writeFileSync(join(root,"extension-word-rank.settings.json"), JSON.stringify({digest:previous,values}));
  const upgraded = new LocalExtensions(root, "").list()[1];
  assert.deepEqual(upgraded?.values,values);
  assert.equal(upgraded?.enabled,false);
});

test("요약은 허용된 순위 확장만 읽으며 결과 공개 전에도 선택을 재확인한다", async t => {
  const root = mkdtempSync(join(tmpdir(), "ags-ranker-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const host = new LocalExtensions(root, process.execPath);
  const [citation, ranker] = host.list();
  assert.ok(citation && ranker);
  for (const item of [citation, ranker]) host.configure(item.id, {enabled:true, approved:true, digest:item.digest});
  const request = {ids:["one"], input:"정원", approved:true};
  let reads = 0;
  const source = {summaries: async () => {
    if (++reads > 1) throw new Error("memory_candidates_changed");
    return [{id:"one",text:"정원"}];
  }};
  const run = (item: typeof ranker) => host.run(item.id, {...request, digest:item.digest}, source, new AbortController().signal);
  await assert.rejects(run(citation), /extension_scope/);
  assert.equal(reads,0);
  await assert.rejects(run(ranker), /memory_candidates_changed/);
  assert.equal(reads,2);
});
