import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { droppedFile, findFileNames, registerFolder } from "../apps/server/src/workspace-files.ts";

test("파일명 검색과 드롭은 연결 폴더 안의 표시 가능한 경로만 다룬다", async t => {
  // Windows CI can spell TEMP with an 8.3 alias. Use the same canonical parent as registerFolder.
  const temp = await mkdtemp(join(await realpath(tmpdir()), "ags-names-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const base = join(temp, "작업");
  const outside = join(temp, "작업2");
  for (const dir of [outside, base, ...["원고", "dist", "node_modules", ".git", ".메모"].map(name => join(base, name))]) {
    await mkdir(dir);
    await writeFile(join(dir, "Guide.md"), "본문 검색어");
  }
  await writeFile(join(base, ".Guide.md"), "숨김");
  await writeFile(join(base, "원고", "guide2.txt"), "다른 본문");
  const root = await registerFolder(base, "");
  const search = (q: string, exact = false) => findFileNames(root, q, exact, () => {});
  assert.deepEqual((await search("guide.md", true)).paths, ["Guide.md", "원고/Guide.md"]);
  assert.deepEqual((await search("원고/gui")).paths, ["원고/Guide.md", "원고/guide2.txt"]);
  assert.deepEqual((await search("본문 검색어")).paths, []);
  assert.equal(await droppedFile(root, join(base,"원고","Guide.md")), "원고/Guide.md");
  for (const path of [join(outside,"Guide.md"), join(base,".Guide.md"), join(base,"dist","Guide.md"), base, "Guide.md"]) {
    await assert.rejects(droppedFile(root, path), /outside_workspace/);
  }
  await link(join(outside,"Guide.md"), join(base,"linked.md"));
  await assert.rejects(droppedFile(root, join(base,"linked.md")), /hardlink_not_supported/);
  for (let i=0; i<16; i++) await writeFile(join(base, "note"+i+".md"), "");
  const many = await search("note");
  assert.equal(many.paths.length, 12);
  assert.equal(many.limited, true);
  await assert.rejects(findFileNames(root, "", false, () => { throw new Error("cancel"); }), /cancel/);
});
