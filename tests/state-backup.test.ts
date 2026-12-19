import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Connections } from "../apps/server/src/connections.ts";
import { SessionStore, sessionSchemaVersion } from "../apps/server/src/sessions.ts";

test("백업에서 PR 검토 근거와 판정을 복원하며 주소를 바꾸면 이전 판정을 분리한다", t=>{
  const root=mkdtempSync(join(tmpdir(),"ags-backup-pr-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source=join(root,"source"), target=join(root,"restored"), backup=join(root,"work.ags-backup");
  mkdirSync(source);
  const dbPath=join(source,"sessions.sqlite");
  const store=new SessionStore(dbPath);
  const section=store.addSection(store.addProject("준비"),"검토");
  const link=store.addWebLink(section,{name:"검토",url:"https://github.com/team/demo/pull/42"});
  store.close();
  const db=new DatabaseSync(dbPath);
  const head="a".repeat(40),digest="f".repeat(64);
  const result={head,verdict:"inconclusive",summary:"판단 보류",findings:[],limitations:"자료 부족"};
  const first=randomUUID();
  const insert=db.prepare("INSERT INTO pr_reviews(id,link,base,head,digest,version,created,status,result) VALUES(?,?,?,?,?,?,?,?,?)");
  insert.run(first,link.id,"b".repeat(40),head,digest,"codex-cli 0.177.4",1,"interrupted",null);
  insert.run(randomUUID(),link.id,"b".repeat(40),head,digest,"codex-cli 0.177.4",1,"completed",JSON.stringify(result));
  db.close();
  for (const args of [["export",backup],["restore",backup,target]]) {
    const run=spawnSync(process.execPath,["scripts/state-backup.ts",...args],{env:{...process.env,AGS_STATE_DIR:source}});
    assert.equal(run.status,0,run.stderr.toString());
  }
  const reopened=new SessionStore(join(target,"sessions.sqlite"));
  try {
    assert.equal(reopened.prReviews.tasks()[0]?.digest,digest);
    assert.deepEqual(reopened.prReviews.records(link.id).map(r=>[r.taskId,r.attemptNumber]),[[first,2],[first,1]]);
    assert.deepEqual(reopened.prReviews.records(link.id)[0]?.result,result);
    reopened.changeWebLink(section,link.id,link.revision,{name:"다른 검토",url:"https://github.com/team/demo/pull/44"});
    assert.deepEqual(reopened.prReviews.tasks(),[]);
  } finally {reopened.close();}
});

test("공개 PR 검토 회차는 링크·두 커밋·변경분별로 세고 최근 10건 밖의 최초 승인도 보존한다",t=>{
  const root=mkdtempSync(join(tmpdir(),"ags-pr-attempts-"));
  const path=join(root,"sessions.sqlite");
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=new SessionStore(path);
  const project=store.addProject("준비");
  const section=store.addSection(project,"출시");
  const chat=store.create(undefined,section);
  const input={name:"검토",url:"https://github.com/team/demo/pull/42"};
  const link=store.addWebLink(section,input).id;
  const other=store.addWebLink(store.addSection(project,"기획"),input).id;
  store.close();
  const db=new DatabaseSync(path);
  const insert=db.prepare("INSERT INTO pr_reviews(id,link,session,base,head,digest,version,created,status) VALUES(?,?,?,?,?,?,?,?,?)");
  const add=(base="b",head="a",digest="f",scope=link):string=>{
    const id=randomUUID();
    insert.run(id,scope,scope===link ? chat.id : null,base.repeat(40),head.repeat(40),digest.repeat(64),"fixture",1,"failed");
    return id;
  };
  const first=add();
  const same=[first,...Array.from({length:10},()=>add())];
  const different=[add("c"),add("b","d"),add("b","a","e"),add("b","a","f",other)];
  const latest=add();
  same.push(latest);
  db.close();
  const reopened=new SessionStore(path);
  const {prReviews}=reopened;
  try {
    const records=prReviews.records(link);
    assert.equal(records.length,10);
    assert.ok(!records.some(row=>row.id===first));
    for(const rows of [records,prReviews.tasks()]){
      assert.equal(rows[0]?.id,latest);
      assert.equal(rows[0]?.session,chat.id);
      for(const row of rows) {
        assert.equal(row.taskId,different.includes(row.id) ? row.id : first);
        assert.equal(row.attemptNumber,different.includes(row.id) ? 1 : same.indexOf(row.id)+1);
      }
    }
    assert.deepEqual(prReviews.records(other).map(r=>r.taskId),[different[3]]);
    reopened.changeSessionSection(chat.id,null,section,0);
    assert.equal(prReviews.records(link)[0]?.session,null);
    assert.equal(prReviews.tasks()[0]?.session,null);
  } finally {reopened.close();}
});

test("백업 미리보기는 건수만 공개하고 확인 후 교체된 정상 백업도 복원하지 않는다", t => {
  const root = mkdtempSync(join(tmpdir(), "ags-preview-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root,"비공개 원본");
  const file = join(root,"목록 확인.ags-backup");
  const target = join(root,"새 경로");
  const run = (...args:string[]) => spawnSync(process.execPath, ["scripts/state-backup.ts",...args], {
    encoding:"utf8", env:{...process.env,AGS_STATE_DIR:source},
  });
  mkdirSync(source);
  const db = new SessionStore(join(source,"sessions.sqlite"));
  db.addProject("프로젝트 이름 비공개");
  const chat = db.create();
  db.begin(chat,"one","비공개 질문");
  db.setSessionArchived(db.create().id,true);
  db.close();
  assert.equal(run("export",file).status,0);
  const original = readFileSync(file,"utf8");
  const before = readdirSync(root);
  const preview = run("preview",file);
  assert.equal(preview.status,0,preview.stderr);
  const payload = original.slice(0,original.lastIndexOf('["sha256"'));
  const digest = createHash("sha256").update(payload).digest("hex");
  assert.deepEqual(JSON.parse(preview.stdout),{projects:1,sessions:2,turns:1,digest});
  assert.doesNotMatch(preview.stdout+preview.stderr,/비공개|목록 확인/);
  assert.deepEqual(readdirSync(root),before);
  assert.equal(readFileSync(file,"utf8"),original);

  const changed = payload.replace("비공개 질문","새로운 질문");
  const updated = createHash("sha256").update(changed).digest("hex");
  assert.notEqual(updated,digest);
  for (const broken of [payload,original+"[]\n",original.replace("비공개 질문","새로운 질문"),"비공개 질문"]) {
    writeFileSync(file,broken);
    const failed = run("preview",file);
    assert.notEqual(failed.status,0);
    assert.equal(failed.stdout,"");
    assert.doesNotMatch(failed.stderr,/비공개|새로운 질문|목록 확인/);
  }
  writeFileSync(file,changed+JSON.stringify(["sha256",updated])+"\n");
  assert.equal(run("restore",file,target,"--expect-sha256="+digest).status,2);
  assert.deepEqual(readdirSync(root),before);
  assert.equal(run("restore",file,target,"--expect-sha256="+updated).status,0);
  assert.ok(existsSync(join(target,"sessions.sqlite")));
});

test("백업은 키와 쓰기 권한을 분리하고 새 폴더에 대화·설정·원본 사본을 복원한다", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ags-backup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "기존 작업실"),
    target = join(dir, "새 작업실"),
    file = join(dir, "백업.ags-backup");
  mkdirSync(source);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["scripts/state-backup.ts", ...args], {
      encoding: "utf8",
      env: { ...process.env, AGS_STATE_DIR: source, AGS_LOCAL_TOKEN: "token-fixture" },
    });
  const db = new SessionStore(join(source, "sessions.sqlite"));
  const project = db.addProject("전시 준비");
  db.linkRoot(project, null, { path: dir, identity: "fixture" }, true);
  db.recordFileActivity(project, "entries", "원고", null);
  db.pinLocation(project, "file", "원고/확인.md", true);
  const sectionId = db.catalog().sections.find((section) => section.projectId === project)?.id;
  assert.ok(sectionId);
  const link = db.addWebLink(sectionId, { name: "교정", url: "https://example.org/review" });
  assert.ok(db.project(project)?.writeGrant);
  const session = db.create({ provider: "mock", model: "" }, sectionId);
  const limits = {turns:12, inputBudget:4300, outputBudget:null};
  db.setLimits(session.id, {...limits, logKeepTurns:2});
  const empty = db.create();
  const refId = db.addReference(session.id, project, "확인.md", "v1", 1, 1, "백업 확인");
  const developerKey = db.developerKeys.issue({ name: "합성 외부 앱", session:session.id, ids:[refId], approved:true });
  assert.ok(db.rename(empty.id, empty.title, "새 대화"));
  db.setSessionArchived(empty.id, true);
  db.begin(session, "turn-1", "지난 작업");
  const sourceRead = { tool: "read_file", path: "전시.md", version: "fixture-version", start: 2, end: 2 } as const;
  db.recordToolRead("turn-1", project, 1, sourceRead);
  db.append("turn-1", "초안 내용");
  db.reserveCheckpoint(session.id, "turn-1", "turn-1", "saved.md", "fixture-version");
  db.finishCheckpoint("saved.md", true);
  const attempt = db.beginCheckpointAttempt(session,"fixture-binding","turn-1","turn-1");
  db.completeCheckpointAttempt(session.id,attempt,"미승인 복구 초안");
  const completion = { text: "후속 확인 완료", path: "근거.md", version: "a".repeat(64), start: 1, end: 1, excerpt: "검증됨" };
  db.recordCompletion("saved.md", completion);
  db.finishApprovedWrite(db.beginApprovedWrite(project, "create", "saved.md"), null, null);
  const loggedTime = db.fileActivity(project).find(row => row.path === "saved.md")?.time;
  assert.ok(loggedTime);
  const profile = db.addPreset("실험", "Compare evidence.");
  db.setPreset(session.id, profile.id);
  const savedPreset = db.addProjectChatPreset(project, "전시 검토", session, profile.id);
  db.setPresetArchived(profile.id, true);
  assert.ok(db.setResponseLanguage("en", "auto"));
  db.setFavorite({ provider: "openai", model: "fixture-model" }, true);
  const partialId = randomUUID();
  db.startReview(session.id, partialId, { provider: "gemini", model: "fixture" }, "검토");
  db.finishReview(partialId, "부분 본문", "output_limit");
  const handoff = db.saveHandoff(session.id,0,[{id:randomUUID(),kind:"결정",text:"합성 인수인계",source:{type:"reply",id:"turn-1"}}]);
  db.startCall("chat", { provider: "openai", model: "fixture-model" }, session.id)?.finish("completed");
  const [call] = db.callList();
  assert.ok(call);
  const usageMonth = new Date(call.started + call.durationMs).toISOString().slice(0, 7);
  const monthlyUsage = db.monthlyUsage(usageMonth);
  assert.equal(monthlyUsage[0]?.calls, 1);
  assert.notEqual(run("export", file).status, 0);
  assert.equal(existsSync(file), false);
  db.close();
  const imageDb = new DatabaseSync(join(source,"sessions.sqlite"));
  imageDb.prepare("INSERT INTO github_link_access(link,encrypted) VALUES(?,?)").run(link.id,"github-encrypted-fixture");
  imageDb.prepare("INSERT INTO github_cli_accounts(link,account,login) VALUES(?,?,?)").run(link.id,123,"cli-private-fixture");
  const imageId = randomUUID(), interruptedId = randomUUID();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const imageRow = imageDb.prepare("INSERT INTO image_jobs VALUES(?,?,?,?,?,?,?)");
  imageRow.run(imageId,"fixture","gpt-image-2","완료된 그림",1,"completed",png);
  imageDb.prepare("INSERT INTO media_origins(kind,jobId,sessionId,sectionId,projectId) VALUES('image',?,?,?,?)")
    .run(imageId,session.id,sectionId,project);
  imageRow.run(interruptedId,"pending","gpt-image-2","중단된 그림",2,"running",null);
  const videoId = randomUUID();
  const padding = Buffer.alloc(500_000);
  padding.writeUInt32BE(padding.length); padding.write("free",4);
  const clip = Buffer.concat([readFileSync(new URL("./fixtures/indigo.mp4",import.meta.url)),padding]);
  mkdirSync(join(source,"videos"));
  writeFileSync(join(source,"videos",videoId+".mp4"),clip);
  imageDb.prepare("INSERT INTO video_jobs VALUES(?,?,?,?,?,?,?)").run(videoId,"fixture","gemini-omni-1.2-flash","영상",3,"completed",clip.length);
  imageDb.prepare("INSERT INTO media_details(kind,jobId,settings,favorite,adopted) VALUES('image',?,?,1,1)")
    .run(imageId,JSON.stringify({model:"gpt-image-2",prompt:"원래 입력한 전체 설명",format:"PNG 1장 · 1024 × 1024",references:[]}));
  imageDb.prepare("INSERT INTO media_reviews VALUES(?,?,?,?)").run(partialId,"image",imageId,"a".repeat(64));
  const referenceImage = {id:imageId,sha256:createHash("sha256").update(Buffer.from(png,"base64")).digest("hex")};
  imageDb.prepare("INSERT INTO media_adoptions VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("c".repeat(64),"image",imageId,referenceImage.sha256,"exhibition-promo","b".repeat(64),3,null,"표기 확인","일정 대조",500);
  imageDb.prepare("INSERT INTO media_details(kind,jobId,settings) VALUES('video',?,?)")
    .run(videoId,JSON.stringify({model:"gemini-omni-1.2-flash",prompt:"움직임",format:"MP4 4초 · 720p · 16:9",references:[],referenceImage}));
  imageDb.close();
  const original = `${randomUUID()}.bak`;
  mkdirSync(join(source, "backups"));
  writeFileSync(join(source, "backups", original), Buffer.from([239, 187, 191, 65, 13, 10]));
  writeFileSync(
    join(source, "connection-openai.json"),
    JSON.stringify({
      revision: 8,
      baseUrl: "https://api.openai.com/v1/",
      defaultModel: "fixture-model",
      embeddingModel: "vector-model",
      speech: { model: "gpt-realtime-2.1", voice: "cedar", ignored: "plaintext-fixture" },
      source: "supplied",
      encrypted: "encrypted-fixture",
      key: "plaintext-fixture",
    }),
  );
  writeFileSync(join(source, "connection-voyage.json"), JSON.stringify({
    revision: 2, baseUrl: "https://api.voyageai.com/v1/", defaultModel: "", embeddingModel: "voyage-4",
    source: "supplied", encrypted: "encrypted-fixture", key: "plaintext-fixture",
  }));
  const exported = run("export", file);
  assert.equal(exported.status, 0, exported.stderr);
  const raw = readFileSync(file, "utf8");
  assert.ok(!raw.includes(developerKey.secret) && !raw.includes(developerKey.id));
  assert.ok(!raw.includes(createHash("sha256").update(developerKey.secret).digest("hex")));
  assert.doesNotMatch(raw, /plaintext-fixture|encrypted-fixture|token-fixture|cli-private-fixture|github_cli_accounts/);
  assert.notEqual(run("export", file).status, 0);
  assert.equal(readFileSync(file, "utf8"), raw);
  const restored = run("restore", file, target);
  assert.equal(restored.status, 0, restored.stderr);
  const reopened = new SessionStore(join(target, "sessions.sqlite"));
  assert.deepEqual(reopened.completions("saved.md").map(row => ({ ...row })), [completion]);
  assert.deepEqual(reopened.limits(session.id), {...limits, logKeepTurns:2});
  assert.equal(reopened.recoveredSummary(session.id,attempt),"미승인 복구 초안");
  assert.deepEqual(readFileSync(join(target,"videos",videoId+".mp4")),clip);
  assert.deepEqual(reopened.images.result(imageId), Buffer.from(png,"base64"));
  const savedImage = reopened.images.list().find(row => row.id === imageId);
  assert.deepEqual([savedImage?.projectId,savedImage?.sectionId,savedImage?.sessionId],[project,sectionId,session.id]);
  assert.equal(savedImage?.favorite,true);
  assert.equal(savedImage?.adopted,true);
  assert.equal(reopened.images.adoptions(imageId)[0]?.reason,"표기 확인");
  assert.equal(reopened.images.settings(imageId).prompt,"원래 입력한 전체 설명");
  assert.deepEqual(reopened.videos.settings(videoId).referenceImage,referenceImage);
  assert.equal(reopened.images.list().find(row => row.id === interruptedId)?.status,"interrupted");
  assert.deepEqual(reopened.developerKeys.list(), []);
  assert.deepEqual(reopened.handoffNote(session.id),handoff);
  assert.throws(() => reopened.developerKeys.excerpts(`Bearer ${developerKey.secret}`), /invalid_developer_key/);
  assert.equal(reopened.review(session.id, partialId)?.media?.id,imageId);
  assert.equal(reopened.images.reviews(imageId)[0]?.reply,"부분 본문");
  assert.equal(reopened.review(session.id, partialId)?.finishReason, "output_limit");
  assert.ok(reopened.arrivedReviews().some(item => item.id === partialId));
  assert.equal(reopened.reviewHistory(session.id)[0]?.finishReason, "output_limit");
  assert.deepEqual(reopened.monthlyUsage(usageMonth), monthlyUsage);
  assert.deepEqual(reopened.projectChatPresets(project).map(p => ({ ...p })), [savedPreset]);
  try {
    assert.equal(reopened.catalog().projects.find((item) => item.id === project)?.name, "전시 준비");
    assert.equal(reopened.get(session.id)?.preset, profile.id);
    assert.equal(reopened.get(empty.id)?.archived, true);
    assert.ok(reopened.begin(empty, "fixed", "첫 메시지"));
    assert.equal(reopened.get(empty.id)?.title, "새 대화");
    const definition = reopened.presetContent(profile.id);
    assert.ok(typeof definition === "object");
    assert.deepEqual({...definition}, profile);
    assert.deepEqual(reopened.customPresets(), []);
    assert.deepEqual(reopened.customPresets(true), [{ id: profile.id, name: profile.name, archived: true }]);
    assert.equal(reopened.promptSettings().responseLanguage, "en");
    assert.equal(reopened.project(project)?.writeGrant, null);
    assert.deepEqual(reopened.shortcuts(project),{favorites:[{kind:"file",path:"원고/확인.md"}],recentFolders:["원고"]});
    assert.equal(reopened.get(session.id)?.sectionId, sectionId);
    assert.deepEqual(reopened.webLinks(sectionId), [{...link,github:"disconnected"}]);
    assert.equal(reopened.recentCheckpoints(sectionId)[0]?.path, "saved.md");
    assert.deepEqual(
      reopened.favorites().map((row) => ({ ...row })),
      [{ provider: "openai", model: "fixture-model" }],
    );
    assert.equal(reopened.turns(session.id)[0]?.reply, "초안 내용");
    assert.deepEqual(reopened.turns(session.id)[0]?.workspaceReads, [sourceRead]);
    assert.equal(reopened.turns(session.id)[0]?.status, "interrupted");
    reopened.changeSessionSection(session.id, null, sectionId, 0);
  } finally {
    reopened.close();
  }
  const detachedBackup = join(dir, "연결 해제.ags-backup");
  const detachedTarget = join(dir, "연결 해제 복원");
  assert.equal(spawnSync(process.execPath, ["scripts/state-backup.ts", "export", detachedBackup], {
    env: { ...process.env, AGS_STATE_DIR: target },
  }).status, 0);
  assert.equal(run("restore", detachedBackup, detachedTarget).status, 0);
  const detached = new SessionStore(join(detachedTarget, "sessions.sqlite"));
  try {
    assert.equal(detached.get(session.id)?.sectionId, null);
    assert.equal(detached.get(session.id)?.sectionRevision, 1);
    assert.equal(detached.recentCheckpoints(sectionId)[0]?.path, "saved.md");
  } finally {
    detached.close();
  }
  const connections = new Connections(target, {});
  assert.equal(connections.embeddingTargets().find(t => t.provider === "openai")?.model, "vector-model");
  assert.deepEqual(connections.speechSettings(), { revision: 0, model: "gpt-realtime-2.1", voice: "cedar", hasKey: false });
  const voyage = connections.embeddingTargets().find(t => t.provider === "voyage");
  assert.equal(voyage?.model, "voyage-4");
  assert.equal(voyage?.enabled, false);
  const view = connections.view("openai");
  assert.equal(view.defaultModel, "fixture-model");
  assert.equal(view.needsKey, true);
  assert.equal(view.hasKey, false);
  assert.deepEqual(
    readFileSync(join(target, "backups", original)),
    readFileSync(join(source, "backups", original)),
  );
  assert.notEqual(run("restore", file, target).status, 0);
  const bad = join(dir, "bad"),
    incomplete = join(dir, "미완성");
  const payload = raw.slice(0, raw.lastIndexOf('["sha256"'));
  const preAttempts = payload.replace(/^\["table","checkpoint_attempts",.*\n(?:\["row",.*\n)*/m, "");
  const v33 = preAttempts.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,33]');
  const preLogs = withoutLastColumn(preAttempts, ["context_limits"]);
  const v32 = preLogs.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,32]');
  const preAdoptions = preLogs.replace(/^\["table","media_adoptions",.*\n(?:\["row",.*\n)*/m, "");
  const v31 = preAdoptions.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,31]');
  const prePrReviews = preAdoptions.replace(/^\["table","pr_reviews",.*\n(?:\["row",.*\n)*/m, "");
  const v30 = prePrReviews.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,30]');
  const preMediaReviews = prePrReviews.replace(/^\["table","media_reviews",.*\n(?:\["row",.*\n)*/m, "");
  const v29 = preMediaReviews.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,29]');
  const preDetails = preMediaReviews.replace(/^\["table","media_details",.*\n(?:\["row",.*\n)*/m, "");
  const v28 = preDetails.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,28]');
  const preOrigins = preDetails.replace(/^\["table","media_origins",.*\n(?:\["row",.*\n)*/m, "");
  const v27 = preOrigins.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,27]');
  const preLocations = preOrigins.replace(/^\["table","project_locations",.*\n(?:\["row",.*\n)*/m, "");
  const v26 = preLocations.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,26]');
  const v25 = preLocations.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,25]');
  const preAccess = preLocations.replace(/^\["table","github_link_access",.*\n(?:\["row",.*\n)*/m, "");
  const v24 = preAccess.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,24]');
  const preLinks = preAccess.replace(/^\["table","section_web_links",.*\n(?:\["row",.*\n)*/m, "");
  const v23 = preLinks.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,23]');
  const preAcknowledgement = withoutLastColumn(preLinks, ["reviews"]);
  const v22 = preAcknowledgement.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,22]');
  const preCompletions = preAcknowledgement.replace(/^\["table","section_completions",.*\n(?:\["row",.*\n)*/m, "");
  const v21 = preCompletions.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,21]');
  const v20 = preCompletions.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,20]');
  assert.ok(!payload.includes('"workflow_history"'));
  const preVideos = preCompletions.replace(/^\["video",.*\n/gm,"").replace(/^\["table","video_jobs",.*\n(?:\["row",.*\n)*/m,"");
  const v19 = preVideos.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,19]');
  const preImages = preVideos.replace(/^\["table","image_jobs",.*\n(?:\["row",.*\n)*/m,"");
  const v18 = preImages.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,18]');
  const preHandoff = preImages.replace(/^\["table","handoff_notes",.*\n(?:\["row",.*\n)*/m,"");
  const currentRows = `["table","custom_presets",["id","name","instructions","archived"]]\n["row",1,"${profile.id}","실험","Compare evidence.",1]\n`;
  const legacyRows = `["table","custom_presets",["id","name","instructions"]]\n["row",1,"${profile.id}","실험","Compare evidence."]\n`;
  assert.ok(payload.includes(currentRows));
  const archiveRows = `["table","archived_sessions",["session_id"]]\n["row",1,"${empty.id}"]\n`;
  assert.ok(payload.includes(archiveRows));
  function withoutLastColumn(contents: string, tables: string[]) {
    let trimLast = false;
    return contents.split("\n").map(line => {
      if (!line) return line;
      const row = JSON.parse(line);
      if (row[0] === "table") {
        trimLast = tables.includes(row[1]);
        if (trimLast) row[2].pop();
      } else if (trimLast && row[0] === "row") row.pop();
      return JSON.stringify(row);
    }).join("\n");
  }
  const preCheckpointTimes = withoutLastColumn(preHandoff, ["checkpoints"]);
  const v16 = preHandoff.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,16]');
  const v17 = preHandoff.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,17]');
  const v15 = preCheckpointTimes.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,15]');
  const preReviewFinish = withoutLastColumn(preCheckpointTimes, ["turns"]);
  const preProjectPresets = preReviewFinish.replace(/^\["table","project_chat_presets",.*\n(?:\["row",.*\n)*/m, "");
  const preMonthly = preProjectPresets.replace(/^\["table","monthly_usage",.*\n(?:\["row",.*\n)*/m, "");
  const preReads = preMonthly.replace(/^\["table","turn_workspace_reads",.*\n(?:\["row",.*\n)*/m, "");
  const preSections = withoutLastColumn(preReads, ["sessions", "checkpoints"]);
  const v10 = preSections.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,10]');
  const preArchive = preSections.replace(archiveRows, "");
  const v9 = preArchive.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,9]');
  const v7 = preArchive.replace(currentRows, legacyRows).replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,7]');
  const v8 = preArchive.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,8]');
  const prePresets = preArchive.replace(currentRows, "").replaceAll(profile.id, "general");
  const v5 = prePresets.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,5]')
    .replace('["table","shared_prompt",["id","prompt","responseLanguage"]]\n["row",1,1,"","en"]',
      '["table","shared_prompt",["id","prompt"]]\n["row",1,1,"기존 공용 지침"]');
  const v6 = prePresets.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,6]');
  const v12 = preMonthly.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,12]');
  const v14 = preReviewFinish.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,14]');
  const v13 = preProjectPresets.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,13]');
  for (const [version, contents] of [[5, v5], [6, v6], [7, v7], [8, v8], [9, v9], [10, v10], [11, preReads.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,11]')], [12, v12], [13, v13], [14, v14], [15, v15], [16, v16], [17, v17], [18, v18], [19, v19], [20, v20], [21, v21], [22, v22], [23, v23], [24, v24], [25, v25], [26, v26], [27, v27], [28, v28], [29, v29], [30, v30], [31, v31], [32, v32], [33, v33]] as const) {
    const legacyFile = join(dir, `v${version}.ags-backup`), legacyDir = join(dir, `v${version}-restored`);
    const digest = createHash("sha256").update(contents).digest("hex");
    writeFileSync(legacyFile, `${contents}${JSON.stringify(["sha256", digest])}\n`);
    // The independent review has its own session and turn.
    if (version === 5) assert.deepEqual(JSON.parse(run("preview",legacyFile).stdout),{projects:1,sessions:3,turns:2,digest});
    const legacyRestore = run("restore", legacyFile, legacyDir);
    assert.equal(legacyRestore.status, 0, legacyRestore.stderr);
    const legacy = new SessionStore(join(legacyDir, "sessions.sqlite"));
    try {
      assert.equal(legacy.get(session.id)?.preset, version >= 7 ? profile.id : "general");
      assert.deepEqual(legacy.limits(session.id),version >= 33 ? {...limits,logKeepTurns:2} : limits);
      assert.equal(legacy.checkpointAttempt(session.id),undefined);
      assert.equal(legacy.images.adoptions(imageId).length,version >= 32 ? 1 : 0);
      assert.deepEqual(legacy.shortcuts(project),version >= 27 ? {favorites:[{kind:"file",path:"원고/확인.md"}],recentFolders:["원고"]} : {favorites:[],recentFolders:[]});
      if (version === 28) {
        const job = legacy.images.list().find(row => row.id === imageId);
        assert.deepEqual([job?.sessionId,job?.hasSettings,job?.favorite,job?.adopted],[session.id,false,false,false]);
        assert.throws(() => legacy.images.settings(imageId),/media_settings_unavailable/);
        assert.deepEqual(legacy.images.result(imageId),Buffer.from(png,"base64"));
      }
      if (version === 27) {
        assert.equal(legacy.images.list().find(row => row.id === imageId)?.sessionId,null);
        assert.deepEqual(legacy.images.result(imageId), Buffer.from(png,"base64"));
      }
      assert.deepEqual(legacy.webLinks(sectionId), version >= 25 ? [{...link,github:"disconnected"}] : version === 24 ? [link] : []);
      assert.deepEqual(legacy.projectChatPresets(project).map(p => ({ ...p })), version >= 14 ? [savedPreset] : []);
      assert.equal(legacy.review(session.id, partialId)?.finishReason, version >= 15 ? "output_limit" : null);
      assert.equal(legacy.review(session.id, partialId)?.reply, "부분 본문");
      assert.deepEqual(legacy.arrivedReviews().map(item => item.id), version >= 23 ? [partialId] : []);
      assert.deepEqual(legacy.monthlyUsage(usageMonth), version >= 13 ? monthlyUsage : []);
      assert.deepEqual(legacy.customPresets(), version === 7 ? [{ id: profile.id, name: profile.name }] : []);
      assert.equal(legacy.get(empty.id)?.archived, version >= 10);
      assert.equal(legacy.recentCheckpoints(sectionId)[0]?.path, "saved.md");
      if (version < 16) assert.equal(legacy.comparisonCheckpoints(sectionId)[0]?.savedAt, loggedTime);
      assert.deepEqual(legacy.developerKeys.list(), []);
      assert.ok(legacy.begin(empty, "first", "이전 빈 대화의 첫 메시지"));
      assert.equal(legacy.get(empty.id)?.title, version >= 9 ? "새 대화" : "이전 빈 대화의 첫 메시지");
      assert.equal(legacy.prompt(), version === 5 ? "기존 공용 지침" : "");
      assert.equal(legacy.promptSettings().responseLanguage, version === 5 ? "auto" : "en");
      assert.equal(legacy.turns(session.id)[0]?.reply, "초안 내용");
    } finally {
      legacy.close();
    }
  }
  const missingVideo = payload.replace(/^\["video",.*\n/m,"");
  const orphan = payload.replace(`"turn-1","${session.id}"`, '"turn-1","missing-session"');
  assert.notEqual(orphan, payload);
  for (const damaged of [
    `${missingVideo + JSON.stringify(["sha256", createHash("sha256").update(missingVideo).digest("hex")])}\n`,
    raw.replace("초안 내용", "다른 내용"),
    payload,
    `${orphan + JSON.stringify(["sha256", createHash("sha256").update(orphan).digest("hex")])}\n`,
    raw.replace(`["AGS-private-state",1,${sessionSchemaVersion}]`, '["AGS-private-state",1,999]'),
    raw.replace('["AGS-private-state",1,', '["AGS-private-state",99,'),
  ]) {
    writeFileSync(bad, damaged);
    assert.notEqual(run("restore", bad, incomplete).status, 0);
    assert.equal(existsSync(incomplete), false);
    assert.ok(!readdirSync(dir).some((name) => name.startsWith(".ags-restore-")));
  }
});
