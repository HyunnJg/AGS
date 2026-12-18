import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionStore } from "../apps/server/src/sessions.ts";
import { recentLocations } from "../packages/contracts/src/workspace.ts";

test("최근 자료는 성공한 첨부 범위를 중복 없이 보여 주고 연결이 바뀌면 이전 기록을 제외한다", t => {
  const tmp = mkdtempSync(join(tmpdir(), "ags-recent-materials-"));
  const store = new SessionStore(join(tmp, "sessions.sqlite"));
  t.after(() => { store.close(); rmSync(tmp, {recursive:true,force:true}); });
  const project = store.addProject("게임 기획");
  const root = { path: "/example", identity: "1:2" };
  const recent = () => recentLocations(store.fileActivity(project));
  store.linkRoot(project, null, root);
  for (const start of [1,2,3,4,5,6,6,4])
    store.recordFileActivity(project, "attach", "기획.md", null, start, start + 1);
  store.recordFileActivity(project, "attach", "비공개.md", "outside_workspace", 10, 11);
  assert.equal(store.linkRoot(project, "/wrong", null), false);
  store.linkRoot(project, root.path, root, true);
  assert.deepEqual(recent().map(r=>r.start), [4,6,5,3,2]);
  store.linkRoot(project, root.path, {...root,identity:"2:3"});
  assert.deepEqual(recent(), []);
  assert.ok(store.fileActivity(project).some(row=>row.path === "기획.md"));
  store.recordFileActivity(project, "attach", "기획.md", null, 11, 12);
  assert.deepEqual(recent(), [{path:"기획.md",start:11,end:12}]);
  store.linkRoot(project, root.path, null);
  store.linkRoot(project, null, root);
  assert.deepEqual(recent(), []);
});

test("폴더 방문과 바로가기는 프로젝트마다 보존하고 연결 대상이 바뀌면 비운다", t => {
  const tmp = mkdtempSync(join(tmpdir(), "ags-locations-"));
  const db = join(tmp,"sessions.sqlite");
  let store = new SessionStore(db);
  t.after(() => { store.close(); rmSync(tmp,{recursive:true,force:true}); });
  const root = { path: "/example", identity: "1:2" };
  const project = store.addProject("기획");
  const other = store.addProject("교정");
  store.linkRoot(project,null,root);
  store.linkRoot(other,null,{path:"/proof",identity:"1:3"});
  const visit = (path:string) => store.recordFileActivity(project,"entries",path,null);
  for (let i=1;i<=8;i++) visit("자료"+i);
  visit("자료6");
  visit("");
  store.recordFileActivity(project,"entries","실패","outside_workspace");
  store.recordFileActivity(project,"file","파일.md",null);
  store.recordFileActivity(other,"entries","",null);
  store.pinLocation(project,"folder","자료6",true);
  store.pinLocation(project,"file","자료6/원고.md",true);
  store.pinLocation(project,"folder","자료6",true);
  store.close();
  store = new SessionStore(db);
  assert.deepEqual(store.recentRoots().map(r => r.name),["교정","기획"]);
  const expected = {
    favorites:[{kind:"file",path:"자료6/원고.md"},{kind:"folder",path:"자료6"}],
    recentFolders:["자료8","자료7","자료5","자료4","자료3"],
  };
  assert.deepEqual(store.shortcuts(project),expected);
  assert.deepEqual(store.shortcuts(other),{favorites:[],recentFolders:[]});
  assert.equal(store.linkRoot(project,root.path,root,true),true);
  assert.deepEqual(store.shortcuts(project),expected);
  store.pinLocation(project,"folder","자료6",false);
  assert.equal(store.shortcuts(project).recentFolders[0],"자료6");
  assert.equal(store.linkRoot(project,root.path,{...root,identity:"1:4"}),true);
  assert.deepEqual(store.shortcuts(project),{favorites:[],recentFolders:[]});
  visit("새 폴더");
  store.pinLocation(project,"folder","새 폴더",true);
  assert.equal(store.linkRoot(project,root.path,null),true);
  assert.deepEqual(store.shortcuts(project),{favorites:[],recentFolders:[]});
  assert.deepEqual(store.recentRoots().map(r => r.name),["교정"]);
  for (let i=0;i<20;i++) store.pinLocation(other,"file",i+".md",true);
  store.pinLocation(other,"file","0.md",true);
  assert.throws(() => store.pinLocation(other,"folder","문서",true),/shortcut_limit/);
  store.pinLocation(other,"file","0.md",false);
  store.pinLocation(other,"folder","문서",true);
  assert.equal(store.shortcuts(other).favorites.length,20);
});
