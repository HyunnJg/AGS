import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { WorkspaceRead } from "../packages/contracts/src/workspace.ts";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { listToolEntries, registerFolder } from "../apps/server/src/workspace-files.ts";
import { mockWorkspaceReply, mockWorkspaceRequest, readSearchContext, workspaceScope, workspaceSearchLocation } from "../apps/server/src/workspace-tools.ts";
import { folderArguments } from "../packages/providers/src/folder-arguments.ts";

test("주변 원문은 선택한 후보와 검색 버전, 합산 한도를 모두 확인한 뒤 반환한다", async t => {
  const folder = await mkdtemp(join(tmpdir(), "ags-read-context-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = await registerFolder(folder, "");
  const reads: WorkspaceRead[] = [];
  const record = (row: WorkspaceRead) => { reads.push(row); };
  for (const args of [{}, { path: "a.md" }, { candidates: [] }, { candidates: [1, 1] },
    { candidates: [0] }, { candidates: ["1"] }, { candidates: [1, 2, 3] }])
    assert.throws(() => folderArguments("read_search_context", args), /provider_failed/);
  const first = join(folder, "a.md");
  const second = join(folder, "b.md");
  async function search() {
    const result = await workspaceSearchLocation(root, "개막", () => {}, record, "documents");
    assert.ok("hits" in result);
    reads.length = 0;
    return result;
  }
  await writeFile(first, "개막\n초안");
  await writeFile(second, "개막\n확정");
  const found = await search();
  await assert.rejects(readSearchContext(root, found, [3], () => {}, record), /invalid_search_candidate/);
  const result = await readSearchContext(root, found, [2], () => {}, record);
  assert.deepEqual(result.excerpts, [{ ...found.hits[1], start: 1, end: 2, totalLines: 2, truncated: false, nextStart: null, text: "개막\n확정" }]);
  reads.length = 0;
  await writeFile(second, "개막\n수정");
  await assert.rejects(readSearchContext(root, found, [1, 2], () => {}, record), /search_result_changed/);
  assert.deepEqual(reads.map(r => [r.path, r.failed]), [["b.md", true]]);
  for (const path of [first, second]) await writeFile(path, `개막\n${"가".repeat(1400)}`);
  const large = await search();
  await assert.rejects(readSearchContext(root, large, [1, 2], () => {}, record), /tool_result_limit/);
  assert.deepEqual(reads.map(r => [r.path, r.failed]), [["b.md", true]]);
  const abort = AbortSignal.abort();
  await assert.rejects(readSearchContext(root, large, [1], () => abort.throwIfAborted(), record), { name: "AbortError" });
});

test("문서 후보는 원문 없이 UTF-8 JSON 한도까지 기록하고 기존 검색은 한 위치만 반환한다", async t => {
  const folder = await mkdtemp(join(tmpdir(), "ags-search-candidates-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = await registerFolder(folder, "");
  const reads: WorkspaceRead[] = [];
  const record = (row: WorkspaceRead) => { reads.push(row); };
  const search = (mode: "first" | "documents") => workspaceSearchLocation(root, "근거", () => {}, record, mode);
  assert.deepEqual(await search("documents"), { hits: [], limited: false, skipped: false });
  // Three matching paths exceed 8 KiB together, without any individual directory name nearing 255 bytes.
  const deep = join(folder, ...Array.from({ length: 14 }, () => "가".repeat(65)));
  await mkdir(deep, { recursive: true });
  for (const file of ["a.md", "b.md", "c.txt"]) await writeFile(join(deep, file), "근거 A\n근거 B");
  const single = await search("first");
  assert.ok(single.hit?.path.endsWith("/a.md") && !("hits" in single));
  const result = await search("documents");
  assert.ok("hits" in result);
  assert.deepEqual(result.hits.map(h => h.path.split("/").at(-1)), ["a.md", "b.md"]);
  assert.equal(result.limited, true);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 8192);
  const last = reads.at(-1);
  assert.ok(last?.tool === "search_workspace");
  assert.deepEqual(last.hits, result.hits);
  assert.doesNotMatch(JSON.stringify(result), /근거|excerpt/);
});

test("폴더 읽기 범위는 프로젝트의 연결과 서버 실행 기간에 속한다", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ags-read-registration-"));
  const path = join(dir, "sessions.sqlite");
  const folder = join(dir, "docs");
  await mkdir(folder);
  const root = await registerFolder(folder, "");
  let store = new SessionStore(path);
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const project = store.addProject("전시");
  const other = store.addProject("도록");
  const session = store.create(undefined, store.addSection(project, "준비"));
  const scope = () => {
    const grant = workspaceScope(store, store.requireSession(session.id)).grant;
    assert.ok(grant);
    return grant.scope;
  };
  assert.ok(store.linkRoot(project, null, root));
  const first = scope();
  assert.ok(store.linkRoot(other, null, root));
  assert.equal(store.linkRoot(project, null, root), false);
  assert.equal(scope(), first);
  assert.ok(store.linkRoot(project, root.path, root, true));
  const updated = scope();
  assert.notEqual(updated, first);
  store.close();
  store = new SessionStore(path);
  assert.notEqual(scope(), updated);
});

test("mock 검색은 숨김 문서와 다른 형식을 제외하고 중단·줄 길이 제한을 지킨다", async t => {
  const path = await mkdtemp(join(tmpdir(), "ags-mock-read-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const root = await registerFolder(path, "");
  assert.deepEqual(mockWorkspaceRequest('“인용 문구” 확인'), { tool: "search_workspace", query: "인용 문구" });
  assert.throws(() => mockWorkspaceRequest("가".repeat(121)), /invalid_tool_query/);
  await writeFile(join(path, ".private.txt"), "찾을 문구");
  await writeFile(join(path, "config.json"), "찾을 문구");
  const reads: WorkspaceRead[] = [];
  async function collect(onRead = (r: WorkspaceRead) => { reads.push(r); }, signal = new AbortController().signal) {
    const chunks = [];
    for await (const chunk of mockWorkspaceReply(root, mockWorkspaceRequest("찾을 문구"), () => signal.throwIfAborted(), onRead)) chunks.push(chunk);
    return chunks;
  }
  assert.match((await collect()).join(""), /찾지 못했습니다/);
  assert.equal(reads.length, 1);
  const file = join(path, "guide.md");
  await writeFile(file, "찾을 문구".padEnd(2100, "가"));
  await assert.rejects(collect(), /tool_result_limit/);
  assert.equal(reads.at(-1)?.failed, true);
  await writeFile(file, "찾을 문구");
  const abort = new AbortController();
  await assert.rejects(collect(r => {
    reads.push(r);
    if (r.tool === "search_workspace") abort.abort();
  }, abort.signal), { name: "AbortError" });
  const last = reads.at(-1);
  assert.ok(last?.tool === "read_file" && last.failed);
  assert.match(last.version, /^[a-f0-9]{64}$/);
});

test("mock 검색과 줄 읽기의 JSON 합계는 8192바이트까지 허용하고 한 바이트 초과하면 원문을 반환하지 않는다", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ags-result-budget-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = await registerFolder(dir, "");
  const path = "안내.md";
  const query = "행사";
  // SHA-256 hex digests have the same wire length for every fixture version.
  const hit = { path, line: 1, version: "0".repeat(64) };
  const searchBytes = Buffer.byteLength(JSON.stringify({ hit, limited: false, skipped: false }));
  const room = 8192 - searchBytes - Buffer.byteLength(JSON.stringify({ path, line: 1, text: query }));
  // Vertical tabs are valid file text and use six bytes in JSON, keeping this line below the character limit.
  const exact = query + "\v".repeat(Math.floor(room / 6)) + "x".repeat(room % 6);
  for (const text of [exact, `${exact}x`]) {
    await writeFile(join(dir, path), text);
    const reads: WorkspaceRead[] = [];
    const reply = mockWorkspaceReply(root, { tool: "search_workspace", query }, () => {}, row => reads.push(row));
    if (text === exact) {
      assert.ok((await reply.next()).value?.endsWith(text));
    } else {
      await assert.rejects(reply.next(), /tool_result_limit/);
    }
    assert.deepEqual(reads.map(r => [r.tool, !!r.failed]), [["search_workspace", false], ["read_file", text !== exact]]);
  }
});

test("로컬 원문은 대화에 보관하고 이후 모델 입력과 구간 요약에서는 제외한다", t => {
  const store = new SessionStore(":memory:");
  t.after(() => store.close());
  const project = store.addProject("테스트");
  const session = store.create();
  assert.ok(store.begin(session, "local", "문서 확인"));
  store.recordToolRead("local", project, 1, { tool: "read_file", path: "guide.md", version: "v", start: 1, end: 1 });
  store.append("local", "합성 원문");
  store.finish("local", "completed");
  assert.equal(store.turns(session.id)[0]?.reply, "합성 원문");
  assert.equal(store.history(session.id)[0]?.content, "문서 확인");
  assert.doesNotMatch(JSON.stringify(store.history(session.id)), /합성 원문/);
  assert.doesNotMatch(JSON.stringify(store.checkpointTurns(session.id, 1)), /합성 원문/);
});

test("mock 폴더 목록은 지정한 폴더의 이름만 반환하고 건수·바이트·중단을 기록한다", async t => {
  const path = await mkdtemp(join(tmpdir(), "ags-mock-list-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const root = await registerFolder(path, "");
  const reads: WorkspaceRead[] = [];
  async function list(message: string, check = () => {}) {
    const chunks = [];
    for await (const text of mockWorkspaceReply(root, mockWorkspaceRequest(message), check, row => reads.push(row)))
      chunks.push(text);
    return chunks.join("");
  }
  await mkdir(join(path, "자료"));
  for (const name of ["dist", ".hidden", "node_modules"]) await mkdir(join(path, name));
  await writeFile(join(path, "settings.json"), "private");
  await writeFile(join(path, "INDEX.md"), "본문 생략 확인");
  const [heading, ...entries] = (await list("폴더 목록")).split("\n");
  assert.equal(heading, "폴더 목록 · 작업 폴더");
  assert.deepEqual(entries.sort(), ["INDEX.md", "자료/"]);
  assert.deepEqual(reads.at(-1), { tool: "list_entries", path: "", count: 2, limited: false });
  assert.match(await list('폴더 목록 "자료"'), /표시할 폴더나 문서가 없습니다/);
  assert.throws(() => mockWorkspaceRequest('폴더 목록 "dist"'), /invalid_tool_folder/);
  assert.deepEqual(mockWorkspaceRequest('“폴더 목록” 찾아줘'), { tool: "search_workspace", query: "폴더 목록" });
  for (let i = 0; i < 32; i++) await writeFile(join(path, "자료", `문서${i}.txt`), "내용");
  const listed = await list("폴더 목록 “자료”");
  assert.match(listed, /일부 항목만/);
  assert.equal(listed.split("\n").filter(line => line.endsWith(".txt")).length, 30);
  assert.deepEqual(reads.at(-1), { tool: "list_entries", path: "자료", count: 30, limited: true });
  const small = await listToolEntries(root, "자료", () => {}, 160);
  assert.ok(small.entries.length > 0 && small.entries.length < 30);
  assert.equal(small.limited, true);
  assert.ok(Buffer.byteLength(JSON.stringify(small)) <= 160);
  let checks = 0;
  await assert.rejects(list("폴더 목록", () => { if (++checks === 2) throw new Error("중단"); }), /중단/);
  assert.deepEqual(reads.at(-1), { tool: "list_entries", path: "", failed: true });
});
