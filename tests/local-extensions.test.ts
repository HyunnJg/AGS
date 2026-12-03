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
