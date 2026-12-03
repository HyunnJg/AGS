import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openBrowserWorkspace } from "./fixtures/browser-workspace.mjs";

test("사용자 JS의 권한 미리보기와 등록·설정·실행·삭제", {timeout:60_000}, async t => {
  const {page,base,token,stop,start,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:`Bearer ${token}`};
  const plugins = base + "/api/settings/plugins";
  const catalog = async () => (await page.request.get(base + "/api/settings/extensions",{headers})).json();
  const original = await readFile(resolve("examples/extensions/user-prefix.js"),"utf8");
  // This synthetic plugin checks that its guest environment contains no browser or Node APIs.
  const source = original.replace("return args.prefix",`if ([typeof fetch,typeof document,typeof sessionStorage,typeof process,typeof Worker,typeof WebSocket].some(v => v !== "undefined")) throw Error();
  return args.prefix`);
  const button = name => page.getByRole("button",{name,exact:true});
  const settings = async () => { await button("설정").click(); await button("확장 관리").click(); };
  const upload = async data => page.getByLabel("플러그인 파일 (.js)").setInputFiles({
    name:"prefix.js",mimeType:"text/javascript",buffer:Buffer.from(data),
  });
  const find = async () => (await catalog()).find(row => row.id === "user-prefix");
  const preview = async () => (await page.request.post(plugins + "/preview",{headers,data:{source}})).json();
  await settings();
  await upload(source.replace("reply-display:read","selected-excerpts:read"));
  await page.getByText("사용자 JS는 답변 표시 기능과 완료된 답변 표시문 읽기 권한만 요청할 수 있습니다.").waitFor();
  await upload(source);
  await page.getByText("등록 전 권한 미리보기").waitFor();
  await page.getByText(/기본값 작업 노트/).waitFor();
  assert.equal(await find(),undefined);
  await button("등록 취소").click();
  assert.equal(await find(),undefined);
  const {digest} = await preview();
  const install = data => page.request.post(plugins,{headers,data});
  assert.equal((await install({source,digest})).status(),409);
  assert.equal((await install({source:source+"\n",digest,reviewed:true})).status(),409);
  await upload(source);
  await button("확인하고 꺼진 상태로 등록").click();
  await button("답변 머리말 권한 확인하고 켜기").waitFor();
  assert.equal((await find()).enabled,false);
  assert.equal((await find()).displayScript,undefined);
  assert.equal((await install({source,digest,reviewed:true})).status(),409);
  await button("답변 머리말 권한 확인하고 켜기").click();
  await button("답변 머리말 끄기").waitFor();
  const item = await find();
  const oldURL = base + item.displayScript;
  assert.equal((await page.request.get(oldURL.replace("/display-script/","/display-frame/"))).status(),403);
  const card = page.locator("section").filter({has:button("답변 머리말 끄기")}).last();
  await card.getByText("모든 대화에 적용할 설정").click();
  await card.getByLabel("머리말",{exact:true}).fill("검토 메모");
  await card.getByRole("button",{name:"설정 저장"}).click();
  await card.getByText("모든 대화에 적용했습니다.").waitFor();
  const session = await (await page.request.post(base + "/api/sessions",{headers,data:{provider:"mock",model:""}})).json();
  const sessionURL = base + "/api/sessions/" + session.id;
  await (await page.request.post(sessionURL + "/chat",{headers,data:{message:"샘플 대화"}})).text();
  await stop(); await start(Number(new URL(base).port));
  assert.equal((await page.request.get(oldURL)).status(),403);
  assert.equal((await find()).enabled,true);
  await page.reload();
  const reply = page.locator("article .reply");
  await reply.getByText("검토 메모",{exact:true}).waitFor();
  const saved = (await (await page.request.get(sessionURL,{headers})).json()).turns[0].reply;
  assert.ok(!saved.includes("검토 메모"));
  await settings();
  const activeURL = base + (await find()).displayScript;
  await button("답변 머리말 삭제").click();
  await button("등록 사본 삭제 확인").click();
  await button("답변 머리말 끄기").waitFor({state:"detached"});
  assert.equal(await find(),undefined);
  assert.equal((await page.request.get(activeURL)).status(),403);
  await button("설정 닫기").click();
  await reply.getByText(/샘플 대화/).waitFor();
  assert.ok(!(await reply.innerText()).includes("검토 메모"));
  assert.equal((await install({source,digest,reviewed:true})).status(),201);
  const fresh = await find();
  assert.equal(fresh.enabled,false);
  assert.equal(fresh.values.prefix,"작업 노트");
  assert.deepEqual(pageErrors,[]);
});

test("표시 확장만 격리 실행하고 체크리스트를 끄면 원래 표시로 돌아간다", {timeout:60_000}, async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:`Bearer ${token}`};
  async function api(method,path,data) {
    const response = await page.request.fetch(base + path,{method,headers,data});
    assert.ok(response.ok(), `${path} ${response.status()}`);
    return response;
  }
  const session = await (await api("POST","/api/sessions",{provider:"mock",model:""})).json();
  const path = `/api/sessions/${session.id}`;
  const sample = "회의 메모\nACTION: 초안 작성\n완료: 자료 검토\n\n```text\nTODO: 코드 예시\n```";
  await (await api("POST",path + "/chat",{message:sample})).text();
  const original = (await (await api("GET",path)).json()).turns[0].reply;
  const rules = "/api/settings/display-rules";
  const {revision} = await (await api("GET",rules)).json();
  await api("PUT",rules,{revision,rules:[{id:"tasks",name:"할 일",pattern:"ACTION:",replacement:"할 일:",flags:"g",enabled:true}]});
  await page.reload();
  const reply = page.locator("article .reply");
  await reply.getByText(/할 일: 초안 작성/).waitFor();
  assert.equal(await reply.locator("li").count(),0);
  const button = name => page.getByRole("button",{name,exact:true});
  const settings = async () => { await button("설정").click(); await button("확장 관리").click(); };
  await settings();
  await button("답변 체크리스트 권한 확인하고 켜기").click();
  await button("답변 체크리스트 끄기").waitFor();
  await button("설정 닫기").click();
  await reply.locator("li").filter({hasText:"초안 작성"}).waitFor();
  assert.equal(await reply.locator("li").count(),2);
  assert.match(await reply.locator("li").nth(0).innerText(),/☐\s*초안 작성/);
  assert.match(await reply.locator("li").nth(1).innerText(),/☑\s*자료 검토/);
  assert.equal(await reply.locator("pre").innerText(),"TODO: 코드 예시");
  await button("원문 보기").click();
  assert.equal(await reply.innerText(),original);
  await button("서식 보기").click();
  assert.equal((await (await api("GET",path)).json()).turns[0].reply,original);

  const catalog = "/api/settings/extensions";
  const item = (await (await api("GET",catalog)).json()).find(e => e.slots.includes("display"));
  const frameURL = base + item.displayFrame;
  const shell = await page.request.get(frameURL);
  assert.match(shell.headers()["content-security-policy"], /connect-src 'none'/);
  assert.equal((await page.request.post(`${base}${path}/extensions/${item.id}`,{headers,data:{}})).status(),403);
  // Exercise the actual approved frame and worker, using an empty loopback network probe.
  let connections = 0;
  const probe = createServer((_req,res) => { connections++; res.end(); });
  probe.listen(0,"127.0.0.1"); await once(probe,"listening");
  t.after(() => new Promise(resolve => probe.close(resolve)));
  await page.evaluate(url => new Promise(resolve => {
    const frame = document.createElement("iframe");
    frame.id = "isolation-check";
    frame.sandbox.add("allow-scripts");
    frame.onload = () => resolve();
    frame.src = url; document.body.append(frame);
  }),frameURL);
  const child = page.frames().find(f => f.url() === frameURL);
  assert.ok(child);
  assert.deepEqual(await child.evaluate(() => {
    function blocked(read) { try { read(); return false; } catch { return true; } }
    return [self.origin, blocked(() => parent.document.title), blocked(() => sessionStorage.length), blocked(() => document.cookie)];
  }),["null",true,true,true]);
  const workerReady = page.waitForEvent("worker",{predicate:w => w.url().startsWith("blob:null/"), timeout:5000});
  await page.evaluate(() => {
    const channel = new MessageChannel();
    document.getElementById("isolation-check").contentWindow.postMessage(null,"*",[channel.port2]);
  });
  const worker = await workerReady;
  assert.deepEqual(await worker.evaluate(async url => {
    let denied = false;
    try { await fetch(url,{mode:"no-cors"}); } catch { denied = true; }
    return [typeof document, typeof sessionStorage, typeof parent, denied];
  }, `http://127.0.0.1:${probe.address().port}/probe`),["undefined","undefined","undefined",true]);
  assert.equal(connections,0);
  await page.evaluate(() => document.getElementById("isolation-check").remove());
  const other = await page.context().newPage();
  await other.goto(base);
  await other.getByLabel("로컬 인증 토큰").fill(token);
  const otherButton = name => other.getByRole("button",{name,exact:true});
  await otherButton("작업실 열기").click();
  await otherButton("설정").click();
  await otherButton("확장 관리").click();
  await otherButton("답변 체크리스트 끄기").click();
  await otherButton("답변 체크리스트 권한 확인하고 켜기").waitFor();
  await reply.getByText(/할 일: 초안 작성/).waitFor();
  assert.equal(await reply.locator("li").count(),0);
  assert.equal((await page.request.get(frameURL)).status(),403);
  await page.route("**/display-frame/**",route => route.fulfill({status:503,body:"unavailable"}));
  await otherButton("답변 체크리스트 권한 확인하고 켜기").click();
  await page.getByText("표시 확장을 실행하지 못했습니다. 원문을 표시합니다.").waitFor();
  assert.equal(await reply.innerText(),original);
  assert.deepEqual(pageErrors,[]);
});

test("동봉한 Python 인용 검증기와 JS 검색 확장을 승인하고 실행한 뒤 끈다", {timeout:60_000}, async t => {
  const python = execFileSync(process.platform === "win32" ? "python" : "python3",
    ["-I", "-c", "import sys; print(sys.executable)"], {encoding:"utf8"}).trim();
  const {page, base, token, pageErrors, stop, start} = await openBrowserWorkspace(t, undefined, python);
  const folder = await mkdtemp(join(tmpdir(), "ags-excerpts-"));
  t.after(() => rm(folder, {recursive:true,force:true}));
  async function api(method,path,data) {
    const response = await page.request.fetch(base + path,{method,data,headers:{authorization:`Bearer ${token}`}});
    assert.ok(response.ok(), `${path} ${response.status()}`);
    return response.json();
  }
  const project = await api("POST","/api/projects",{name:"검증 예제"});
  const route = `/api/projects/${project.id}`;
  const {root} = await api("PUT",route + "/root",{previous:null,path:folder});
  const session = await api("POST","/api/sessions",{provider:"mock",model:""});
  const path = "일정.md";
  await writeFile(join(folder,path),"초안\n일정표\n개장일은 금요일이다.\nGARDEN\nGARDEN");
  const {version} = await api("POST",route + "/file",{path,root});
  await api("POST",route + "/attach",{path,root,session:session.id,version,start:2,end:5,kind:"file"});
  await page.reload();
  const button = name => page.getByRole("button",{name,exact:true});
  await button("설정").click();
  await button("확장 관리").click();
  assert.equal(await button("인용 검증기").count(),0);
  const preferences = async title => {
    const section = page.locator(".developer-api section").filter({has:page.getByRole("heading",{name:new RegExp(title)})});
    await section.getByText("모든 대화에 적용할 설정",{exact:true}).click();
    return section;
  };
  const citationOptions = await preferences("인용 검증기");
  await citationOptions.getByLabel("대소문자 구분").uncheck();
  await citationOptions.getByLabel("표시할 일치 위치").selectOption("last");
  await citationOptions.getByRole("button",{name:"설정 저장"}).click();
  await citationOptions.getByText("모든 대화에 적용했습니다.").waitFor();
  const rankOptions = await preferences("낱말 순위");
  await rankOptions.getByLabel("최소 낱말 길이").fill("2");
  await rankOptions.getByLabel("제외할 낱말").fill("기타");
  await rankOptions.getByRole("button",{name:"설정 저장"}).click();
  await rankOptions.getByText("모든 대화에 적용했습니다.").waitFor();
  await stop(); await start(new URL(base).port);
  await page.reload();
  await button("설정").click();
  await button("확장 관리").click();
  assert.equal(await (await preferences("인용 검증기")).getByLabel("표시할 일치 위치").inputValue(),"last");
  await button("인용 검증기 권한 확인하고 켜기").click();
  await button("낱말 순위 권한 확인하고 켜기").click();
  await button("인용 검증기").click();
  const quote = page.getByLabel("확인할 인용문");
  await quote.fill("개장일은 금요일이다.");
  await page.getByRole("checkbox",{name:/일정.md/}).check();
  await button("선택한 발췌로 인용 검증기 실행").click();
  await page.getByText("검증 예제 / 일정.md · 3줄", {exact:true}).waitFor();
  await quote.fill("garden");
  await button("선택한 발췌로 인용 검증기 실행").click();
  await page.getByText("검증 예제 / 일정.md · 5줄", {exact:true}).waitFor();
  await quote.fill("개장일은 월요일이다.");
  await button("선택한 발췌로 인용 검증기 실행").click();
  await page.getByText("선택한 발췌에 일치하는 문구가 없습니다.").waitFor();
  await button("설정 닫기").click();
  const composer = page.getByRole("textbox",{name:"메시지",exact:true});
  await composer.fill("garden");
  await button("전송 ↑").click();
  const reply = page.locator("article").filter({has:page.locator(".user-message",{hasText:"garden"})});
  const runRequests = [];
  page.on("request", r => {
    if (r.method() === "POST" && r.url().endsWith("/extensions/citation")) runRequests.push(r.postDataJSON());
  });
  await reply.getByRole("button",{name:"인용 검증기"}).click();
  const action = page.getByRole("dialog",{name:"답변에서 인용 검증기"});
  const field = action.getByLabel("확인할 인용문");
  const original = await field.inputValue();
  assert.match(original, /\[mock\].*garden$/);
  await field.press("Control+End");
  await field.press("Control+Shift+ArrowLeft");
  await action.getByRole("button",{name:"선택한 문구만 사용"}).click();
  assert.equal(await field.inputValue(),"garden");
  const run = action.getByRole("button",{name:"선택한 발췌로 인용 검증기 실행"});
  assert.equal(await run.isDisabled(),true);
  await action.getByRole("checkbox",{name:/일정.md/}).check();
  assert.equal(runRequests.length,0);
  await run.click();
  await action.getByText("검증 예제 / 일정.md · 5줄",{exact:true}).waitFor();
  assert.equal(runRequests.length,1);
  assert.equal(runRequests[0].input,"garden");
  await action.getByRole("button",{name:"일치한 원문 열기"}).click();
  const source = page.getByRole("dialog",{name:"근거 원문"});
  assert.equal(await source.locator("pre").innerText(),"GARDEN");
  await page.keyboard.press("Escape");
  await source.waitFor({state:"hidden"});
  assert.equal(await action.isVisible(),true);
  assert.equal(await field.inputValue(),"garden");
  assert.equal(await action.getByRole("checkbox",{name:/일정.md/}).isChecked(),true);
  await writeFile(join(folder,path),"지금은 다른 기록");
  await action.getByRole("button",{name:"일치한 원문 열기"}).click();
  await source.getByRole("alert").filter({hasText:"원본이 변경"}).waitFor();
  await source.getByRole("button",{name:"근거 원문 닫기"}).click();
  await action.getByRole("button",{name:"답변에서 인용 검증기 닫기"}).click();
  await reply.getByText(original,{exact:true}).waitFor();
  await button("설정").click();
  await button("확장 관리").click();
  await button("인용 검증기 끄기").click();
  await button("인용 검증기 권한 확인하고 켜기").waitFor();
  assert.equal(await button("인용 검증기").count(),0);
  await button("설정 닫기").click();
  assert.equal(await reply.getByRole("button",{name:"인용 검증기"}).count(),0);
  await page.getByText("첨부 자료 1개",{exact:true}).click();
  await button("문구·의미 검색 비교").click();
  await page.getByLabel("비교 질문").fill("일정표 x 기타");
  await page.getByRole("checkbox",{name:/일정.md/}).check();
  await button("선택한 발췌로 낱말 순위 실행").click();
  await page.getByText("검증 예제 / 일정.md · 순위 점수 100%").waitFor();
  assert.deepEqual(pageErrors,[]);
});

test("외부 앱은 발급한 키로 선택한 발췌만 읽고 회수하면 접근이 끝난다", {timeout:60_000}, async t => {
  const {page, base, token, stop, start, pageErrors} = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(), "ags-developer-api-"));
  t.after(() => rm(folder, {recursive:true,force:true}));
  const admin = {authorization:`Bearer ${token}`};
  const send = (method,path,data,headers=admin) => page.request.fetch(base + path,{method,headers,data});
  async function api(method,path,data) {
    const result = await send(method,path,data);
    assert.ok(result.ok(), `${method} ${path} ${result.status()}`);
    return result.json();
  }
  const project = await api("POST","/api/projects",{name:"발췌 공유"});
  const projectPath = `/api/projects/${project.id}`;
  const {root} = await api("PUT",`${projectPath}/root`,{previous:null,path:folder});
  const session = await api("POST","/api/sessions",{provider:"mock",model:""});
  const file = "기록.md";
  await writeFile(join(folder,file),"승인한 줄\n비공개 줄\n지식 줄");
  const {version} = await api("POST",`${projectPath}/file`,{path:file,root});
  const attach = (line,kind) => api("POST",`${projectPath}/attach`,{path:file,root,session:session.id,version,start:line,end:line,kind});
  await attach(1,"file"); await attach(2,"file"); await attach(3,"knowledge");
  await page.reload();
  const settings = async () => {
    await page.getByRole("button",{name:"설정",exact:true}).click();
    await page.getByRole("button",{name:"개발자 API",exact:true}).click();
  };
  await settings();
  await page.getByLabel("외부 앱 이름").fill("검색 실험");
  await page.getByRole("checkbox",{name:/기록.md · 1–1줄/}).check();
  await page.getByRole("checkbox",{name:/기록.md · 3–3줄/}).check();
  assert.equal(await page.locator(".developer-api pre").first().textContent(),"승인한 줄");
  await page.getByRole("button",{name:"선택한 발췌 읽기 승인 및 키 발급"}).click();
  const secret = await page.getByLabel("새 개발자 키").inputValue();
  const external = {authorization:`Bearer ${secret}`};
  const endpoint = "/api/developer/v1/excerpts";
  const read = async () => {
    const response = await send("GET",endpoint,undefined,external);
    assert.equal(response.status(),200);
    const {excerpts} = await response.json();
    assert.ok(excerpts.every(row => Object.keys(row).sort().join(",") === "id,text"));
    return excerpts;
  };
  const rows = await read();
  assert.deepEqual(rows.map(row => row.text),["승인한 줄","지식 줄"]);
  assert.equal((await send("GET","/api/settings/developer-keys",undefined,external)).status(),401);
  assert.equal((await send("GET",endpoint)).status(),401);
  assert.equal((await send("POST",endpoint,{},external)).status(),405);
  await stop(); await start(new URL(base).port);
  assert.deepEqual(await read(),rows);
  await api("PUT","/api/settings/knowledge",{enabled:false});
  assert.deepEqual(await read(),rows.slice(0,1));
  await api("DELETE",`/api/sessions/${session.id}/references/${rows[0].id}`);
  await attach(1,"file");
  assert.deepEqual(await read(),[]);
  await page.reload();
  await settings();
  assert.equal(await page.getByLabel("새 개발자 키").count(),0);
  await page.getByRole("button",{name:"검색 실험 키 회수"}).click();
  await page.getByText("발급한 키가 없습니다.").waitFor();
  assert.equal((await send("GET",endpoint,undefined,external)).status(),401);
  assert.deepEqual(pageErrors,[]);
});

test("같은 구간 요약의 의미 순위와 저장 시각을 더한 순위를 한 번에 비교한다", {timeout:60_000}, async t => {
  const query = "개막일 결정은?";
  const old = "종전 기록은 토요일 개막이다.", fresh = "새 기록은 일요일 개막이다.";
  const calls = [];
  let beforeReply;
  const fixture = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const {input} = JSON.parse(Buffer.concat(chunks));
    calls.push(input);
    await beforeReply?.();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({data:input.map((text,index) => ({index, embedding:text === fresh ? [0.9, Math.sqrt(0.19)] : [1,0]}))}));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => new Promise(resolve => fixture.close(resolve)));
  const port = fixture.address().port;
  const {page, base, token, dir, stop, start, pageErrors} = await openBrowserWorkspace(t, port);
  const folder = await mkdtemp(join(tmpdir(),"ags-memory-comparison-"));
  t.after(() => rm(folder, {recursive:true,force:true}));
  const headers = {authorization:`Bearer ${token}`};
  const send = (method, path, data) => page.request.fetch(base + path,{method,headers,data});
  async function api(method, path, data) {
    const response = await send(method,path,data);
    assert.ok(response.ok(), `${path} ${response.status()}`);
    return response.json();
  }
  const connection = await api("PUT","/api/settings/connections/custom",{revision:0, defaultModel:"", baseUrl:`http://127.0.0.1:${port}/v1/`});
  const targets = await api("PUT","/api/settings/embeddings",{provider:"custom",revision:connection.view.revision,model:"vector-test"});
  const target = targets.find(model => model.provider === "custom");
  const project = await api("POST","/api/projects",{name:"전시 기록"});
  const section = (await api("GET","/api/projects")).sections.find(s => s.projectId === project.id);
  await api("PUT",`/api/projects/${project.id}/root`,{previous:null,path:folder,writable:true});
  const session = await api("POST","/api/sessions",{sectionId:section.id});
  const path = `/api/sessions/${session.id}`;
  const files = [];
  for (const summary of [old, fresh, "선택하지 않은 기억"]) {
    assert.match(await (await send("POST",`${path}/chat`,{message:"로컬 원본 질문"})).text(), /event: done/);
    const draft = await api("POST",`${path}/checkpoint`,{action:"draft",provider:"mock",model:""});
    await api("POST",`${path}/checkpoint`,{...draft,action:"save",approved:true,summary});
    files.push(draft.path);
  }
  await stop();
  const db = new DatabaseSync(join(dir,"sessions.sqlite"));
  try { db.prepare("UPDATE checkpoints SET savedAt=? WHERE path=?").run(Date.now()-28*86_400_000,files[0]); }
  finally { db.close(); }
  await start(new URL(base).port);
  const comparePath = `${path}/memory-comparison`;
  const {scope,candidates} = await api("GET",comparePath);
  const consent = {...target,approved:true,query,scope,ids:candidates.map(c => c.id)};
  const ranker = (await api("GET","/api/settings/extensions")).find(item => item.slots.includes("ranker"));
  const rankPath = `${path}/extensions/${ranker.id}/memory-rank`;
  const rankConsent = {scope,ids:candidates.filter(c => c.summary === old || c.summary === fresh).map(c => c.id),
    input:"일요일",approved:true,digest:ranker.digest};
  assert.equal((await send("POST",rankPath,rankConsent)).status(),403);
  await api("PUT",`/api/settings/extensions/${ranker.id}`,{enabled:true,approved:true,digest:ranker.digest});
  assert.equal((await send("POST",comparePath,{...consent,approved:false})).status(),400);
  const other = await api("POST",`/api/projects/${project.id}/sections`,{name:"다른 섹션"});
  const separate = await api("POST","/api/sessions",{sectionId:other.id});
  assert.equal((await send("POST",`/api/sessions/${separate.id}/memory-comparison`,consent)).status(),409);
  assert.equal((await send("POST",`/api/sessions/${separate.id}/extensions/${ranker.id}/memory-rank`,rankConsent)).status(),409);
  await page.evaluate(id => sessionStorage.setItem("ags-session",id),session.id);
  await page.reload();
  await page.locator(".checkpoint-editor:visible").getByText("구간 요약",{exact:true}).click();
  await page.getByRole("button",{name:"장기기억 검색 비교"}).click();
  const dialog = page.getByRole("dialog",{name:"장기기억 검색 비교"});
  await dialog.getByLabel("비교 질문").fill(query);
  await dialog.getByRole("checkbox",{name:new RegExp(old)}).check();
  await dialog.getByRole("checkbox",{name:new RegExp(fresh)}).check();
  assert.equal(calls.length,0);
  const approve = dialog.getByRole("button",{name:"승인하고 기억 비교"});
  await dialog.getByLabel("비교 질문").fill("일요일");
  const local = dialog.getByRole("button",{name:"선택한 요약으로 낱말 순위 실행"});
  await local.click();
  const ranked = dialog.locator("li").filter({hasText:"순위 점수"});
  assert.match(await ranked.first().innerText(),/새 기록.*100%/);
  assert.equal(await ranked.count(),2);
  assert.equal(calls.length,0);
  await ranked.first().getByRole("button",{name:"원본 대화 열기"}).click();
  await page.getByRole("dialog",{name:"요약의 원본 대화"}).getByText("로컬 원본 질문",{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await dialog.getByLabel("비교 질문").fill(query);
  assert.equal(await ranked.count(),0);
  const response = page.waitForResponse(r => r.url().endsWith(comparePath) && r.request().method() === "POST");
  await approve.click();
  const ranking = await (await response).json();
  assert.ok(Math.abs(ranking.recent[0].bonus - 0.2) < 0.0001);
  assert.ok(Math.abs(ranking.recent[1].bonus - 0.0125) < 0.0001);
  const lists = dialog.locator(".comparison-results ol");
  await lists.first().waitFor();
  assert.match(await lists.first().locator("li").first().innerText(),/종전 기록/);
  assert.match(await lists.last().locator("li").first().innerText(),/새 기록/);
  assert.deepEqual(calls,[[query,fresh,old]]);
  await lists.last().getByRole("button",{name:"원본 대화 열기"}).first().click();
  const source = page.getByRole("dialog",{name:"요약의 원본 대화"});
  await source.getByText("로컬 원본 질문",{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await source.waitFor({state:"hidden"});
  beforeReply = () => api("PUT","/api/settings/section-memory",{enabled:false});
  await approve.click();
  await dialog.getByRole("alert").filter({hasText:"섹션 기억 참조"}).waitFor();
  assert.equal(await lists.count(),0);
  beforeReply = undefined;
  await api("PUT","/api/settings/section-memory",{enabled:true});
  await writeFile(join(folder,files[0]),"다른 내용");
  assert.equal((await send("POST",rankPath,rankConsent)).status(),409);
  await approve.click();
  await dialog.getByRole("alert").filter({hasText:"선택한 기억"}).waitFor();
  await api("PUT","/api/settings/section-memory",{enabled:false});
  assert.equal((await send("POST",comparePath,consent)).status(),409);
  assert.equal((await send("POST",rankPath,rankConsent)).status(),409);
  assert.deepEqual(calls,[[query,fresh,old],[query,fresh,old]]);
  assert.deepEqual(pageErrors,[]);
});

test("게임 문서 검색 결과에서 일치한 한 줄을 첨부하고 필요하면 범위를 늘린다", { timeout: 60_000 }, async t => {
  const { page, pageErrors } = await openBrowserWorkspace(t);
  await page.setViewportSize({ width: 900, height: 800 });
  const openProject = page.getByRole("button", { name: "프로젝트 · 파일", exact: true });
  const panel = page.getByRole("dialog", { name: "프로젝트 · 파일" });
  const button = name => panel.getByRole("button", { name, exact: true });
  await openProject.click();
  await panel.getByLabel("프로젝트 이름").fill("게임 규칙 확인");
  await button("프로젝트 만들기").click();
  await panel.getByLabel("작업 폴더 절대 경로").fill(resolve("examples/P2-game-design"));
  await button("읽기 전용 연결").click();
  await button("02-출시-결정.md").waitFor();
  await button("섹션에서 새 대화").click();
  await panel.waitFor({ state: "hidden" });
  await openProject.click();
  await panel.getByText("파일 내용 검색", { exact: true }).click();
  await panel.getByLabel("검색 문구").fill("달빛 여관 귀환");
  await button("검색").click();
  await panel.getByRole("button", { name: /02-출시-결정.md · 79줄/ }).click();
  await panel.locator("pre").filter({ hasText: "튜토리얼 예외" }).waitFor();
  const end = panel.getByLabel("첨부 끝 줄");
  assert.equal(await panel.getByLabel("첨부 시작 줄").inputValue(), "79");
  assert.equal(await end.inputValue(), "79");
  await button("현재 대화에 첨부").click();
  await panel.getByText("79–79줄을 첨부했습니다.", { exact: true }).waitFor();
  await end.fill("83");
  await button("현재 대화에 첨부").click();
  await panel.getByText("79–83줄을 첨부했습니다.", { exact: true }).waitFor();
  await button("작업공간 닫기").click();
  await page.getByText("첨부 자료 2개", { exact: true }).click();
  const excerpts = page.locator("details").filter({ has: page.getByText("첨부 자료 2개", { exact: true }) }).locator("pre");
  await excerpts.filter({ hasText: /^## 달빛 여관 귀환$/ }).waitFor();
  await excerpts.filter({ hasText: "튜토리얼 예외" }).waitFor();
  assert.deepEqual(pageErrors, []);
});

test("배포 예제의 전시 기록을 질문하고 대화·활동·호출 로그에서 근거를 확인한다", { timeout: 60_000 }, async t => {
  const { page, pageErrors, start, stop, base } = await openBrowserWorkspace(t);
  await page.setViewportSize({ width: 900, height: 800 });
  const example = await mkdtemp(join(tmpdir(), "ags-grounding-"));
  t.after(() => rm(example, {recursive:true, force:true}));
  await cp("examples/P2-workspace", example, {recursive:true});
  const openProject = page.getByRole("button", { name: "프로젝트 · 파일", exact: true });
  const project = page.getByRole("dialog", { name: "프로젝트 · 파일" });
  await openProject.click();
  await project.getByLabel("프로젝트 이름").fill("전시 기록 확인");
  await project.getByRole("button", { name: "프로젝트 만들기" }).click();
  await project.getByLabel("작업 폴더 절대 경로").fill(example);
  await project.getByRole("button", { name: "읽기 전용 연결" }).click();
  await project.getByRole("button", { name: "INDEX.md", exact: true }).waitFor();
  await project.getByRole("button", { name: "섹션에서 새 대화" }).click();
  const grant = page.getByRole("checkbox", { name: "이번 요청에서 작업 폴더 읽기 허용" });
  assert.equal(await grant.isChecked(), false);
  await grant.click();
  await page.getByText(/문구 검색은 “검색어”/).waitFor();
  const question = "“인쇄본”을 언제 어디로 옮겼는지 찾아줘";
  const input = page.getByRole("textbox", { name: "메시지", exact: true });
  await input.fill(question);
  await input.press("Enter");
  const turn = page.getByRole("article").filter({ has: page.getByText(question, { exact: true }) });
  await turn.getByText(/원문 · notes\/register\.md · 5줄\s+11월 9일 · 인쇄본을 자료실로 이관했다\./).waitFor();
  assert.equal(await grant.isChecked(), false);
  async function checkReads(container) {
    await container.getByText("작업 폴더 조회 · 2회", { exact: true }).click();
    await container.getByText("본문 검색 · “인쇄본” · notes/register.md · 5줄", { exact: true }).waitFor();
    await container.getByText("파일 읽기 · notes/register.md · 5–5줄", { exact: true }).waitFor();
  }
  await checkReads(turn);
  const openSource = turn.getByRole("button", {name:"notes/register.md · 5줄 원문 열기"});
  const source = page.getByRole("dialog", {name:"근거 원문"});
  const closeSource = source.getByRole("button", {name:"근거 원문 닫기"});
  await stop();
  await start(new URL(base).port);
  await page.reload();
  await openSource.click();
  assert.equal(await source.locator("pre").innerText(), "11월 9일 · 인쇄본을 자료실로 이관했다.");
  await closeSource.click();
  await writeFile(join(example, "notes/register.md"), "교체된 새 파일");
  await openSource.click();
  await source.getByText(/인용 후 원본이 변경됐습니다/).waitFor();
  assert.equal(await source.locator("pre").count(), 0);
  await closeSource.click();
  await openProject.click();
  await project.getByRole("button", { name: "활동 기록", exact: true }).click();
  const activity = project.getByRole("region", { name: "프로젝트 활동 기록" });
  for (const action of ["대화 도구 · 본문 검색", "대화 도구 · 파일 읽기"]) {
    const row = activity.getByRole("listitem").filter({ hasText: action });
    await row.getByText("notes/register.md · 5–5줄", { exact: true }).waitFor();
  }
  await project.getByRole("button", { name: "작업공간 닫기" }).click();
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("button", { name: "호출 로그", exact: true }).click();
  await checkReads(page.getByRole("region", { name: "호출 상세" }));
  await page.getByRole("button", {name:"설정 닫기"}).click();
  await grant.click();
  await page.getByText(/문구 검색은 “검색어”/).waitFor();
  await input.fill("“어느 문서에도 없는 표식”을 찾아줘");
  await input.press("Enter");
  const noHit = page.getByRole("article").filter({hasText:"어느 문서에도 없는 표식"});
  await noHit.getByText("검색한 범위에서 일치하는 근거를 찾지 못했습니다.", {exact:true}).waitFor();
  assert.equal(await noHit.getByRole("button", {name:/원문 열기/}).count(), 0);
  await openProject.click();
  await project.getByText("연결 폴더 변경", {exact:true}).click();
  await project.getByLabel("작업 폴더 절대 경로").fill(resolve("examples/P2-workspace"));
  const relink = page.waitForResponse(r => r.url().endsWith("/root") && r.request().method() === "PUT");
  await project.getByRole("button", {name:"읽기 전용 연결"}).click();
  assert.ok((await relink).ok());
  await project.getByRole("button", {name:"작업공간 닫기"}).click();
  await openSource.click();
  await source.getByRole("alert").filter({hasText:"연결 폴더가 바뀌었습니다"}).waitFor();
  assert.equal(await source.locator("pre").count(), 0);
  assert.deepEqual(pageErrors, []);
});

test("OpenAI·Gemini 연결에서 조회한 임베딩 모델을 선택해 저장하고 직접 입력도 유지한다", {timeout:60_000}, async t => {
  let empty = false;
  const fixture = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/openai/v1/models") {
      assert.equal(req.headers.authorization, "Bearer fixture-openai");
      const data = [{ id: "chat-only" }];
      if (!empty) data.push({ id: "text-embedding-fixture" });
      return res.end(JSON.stringify({ data }));
    }
    assert.equal(req.headers["x-goog-api-key"], "fixture-gemini");
    if (req.url === "/gemini/v1beta/models?pageSize=1000") {
      return res.end(JSON.stringify({ models: [{ name: "models/chat", supportedGenerationMethods: ["generateContent"] }],
        nextPageToken: "next" }));
    }
    assert.equal(req.url, "/gemini/v1beta/models?pageSize=1000&pageToken=next");
    res.end(JSON.stringify({ models: [{ name: "models/vector", displayName: "Vector", supportedGenerationMethods: ["embedContent"] }] }));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => new Promise(resolve => fixture.close(resolve)));
  const { page, base, token, pageErrors } = await openBrowserWorkspace(t, fixture.address().port);
  const headers = { authorization: `Bearer ${token}` };
  for (const provider of ["openai", "gemini"]) {
    const url = `${base}/api/settings/connections/${provider}`;
    const view = await (await page.request.get(url, { headers })).json();
    assert.ok((await page.request.put(url, { headers, data: { ...view, defaultModel: "chat-only", key: `fixture-${provider}` } })).ok());
  }
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("button", { name: "기억·지식 검색" }).click();
  const load = page.getByRole("button", { name: "임베딩 모델 목록 불러오기" });
  const candidates = page.getByLabel("계정에서 조회한 임베딩 모델");
  for (const [provider, id] of [["openai", "text-embedding-fixture"], ["gemini", "vector"]]) {
    await page.getByLabel("임베딩 공급자").selectOption(provider);
    await load.click();
    await candidates.selectOption(id);
    assert.equal(await candidates.locator("option").count(), 2);
    await page.getByRole("button", { name: "임베딩 모델 저장" }).click();
    await page.getByText("임베딩 모델 설정을 저장했습니다.").waitFor();
    const rows = await (await page.request.get(`${base}/api/settings/embeddings`, { headers })).json();
    assert.equal(rows.find(r => r.provider === provider).model, id);
    const connection = await (await page.request.get(`${base}/api/settings/connections/${provider}`, { headers })).json();
    assert.equal(connection.defaultModel, "chat-only");
  }
  empty = true;
  await page.getByLabel("임베딩 공급자").selectOption("openai");
  await load.click();
  await page.getByText("조회된 임베딩 모델이 없습니다.", { exact: false }).waitFor();
  assert.equal(await page.getByLabel("임베딩 모델 ID").inputValue(), "text-embedding-fixture");
  assert.deepEqual(pageErrors, []);
});

test("Voyage 기본 후보를 확인하고 승인한 질문과 발췌를 서로 다른 요청으로 보낸다", {timeout:60_000}, async t => {
  const calls = [];
  let mode = "ok";
  const folder = await mkdtemp(join(tmpdir(), "ags-voyage-"));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const fixture = createServer(async (req, res) => {
    assert.equal(req.url, "/voyage/v1/embeddings");
    assert.equal(req.headers.authorization, "Bearer fixture-voyage");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push(body);
    const question = body.input_type === "query";
    if (mode === "edit" && question) await writeFile(join(folder, "보관.md"), "변경된 원본");
    if (mode === "reject" && !question) return res.writeHead(429).end();
    const embedding = mode === "dimension" && !question ? [1] : [1,0];
    res.writeHead(200, {"content-type":"application/json"}).end(JSON.stringify({
      data:body.input.map((_, index) => ({index, embedding})), usage:{total_tokens:3},
    }));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => new Promise(resolve => fixture.close(resolve)));
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t, fixture.address().port);
  async function api(method, path, data) {
    const r = await page.request.fetch(base + path, {method, data, headers:{authorization:`Bearer ${token}`}});
    assert.ok(r.ok(), `${method} ${path} ${r.status()}`);
    return r.json();
  }
  const project = await api("POST", "/api/projects", {name:"Voyage 실험"});
  const path = `/api/projects/${project.id}`;
  const {root} = await api("PUT", `${path}/root`, {path:folder, previous:null});
  const session = await api("POST", "/api/sessions", {provider:"mock", model:""});
  const file = "보관.md", text = "인쇄본은 자료실에 있다.";
  await writeFile(join(folder, file), text);
  const {version} = await api("POST", `${path}/file`, {path:file, root});
  await api("POST", `${path}/attach`, {session:session.id, root, path:file, version, start:1, end:1});
  await api("PUT", "/api/settings/call-logs", {enabled:true});
  await page.reload();
  await page.getByRole("button", {name:"설정", exact:true}).click();
  await page.getByRole("button", {name:"Voyage AI · 임베딩 전용"}).click();
  await page.getByLabel("API 키", {exact:true}).fill("fixture-voyage");
  await page.getByRole("button", {name:"연결 저장"}).click();
  await page.getByText("연결 설정을 저장했습니다.").waitFor();
  assert.ok(!(await api("GET", "/api/providers")).some(p => p.id === "voyage"));
  await page.getByRole("button", {name:"기억·지식 검색"}).click();
  await page.getByLabel("임베딩 공급자").selectOption("voyage");
  await page.getByLabel("기본 제공 임베딩 모델").selectOption("voyage-4-lite");
  const id = page.getByLabel("임베딩 모델 ID");
  assert.equal(await id.inputValue(), "voyage-4-lite");
  await id.fill("voyage-fixture-manual");
  await page.getByRole("button", {name:"임베딩 모델 저장"}).click();
  await page.getByText("임베딩 모델 설정을 저장했습니다.").waitFor();
  await page.getByRole("button", {name:"설정 닫기"}).click();
  await page.getByText("첨부 자료 1개", {exact:true}).click();
  await page.getByRole("button", {name:"문구·의미 검색 비교"}).click();
  const dialog = page.getByRole("dialog", {name:"문구·의미 검색 비교"});
  await dialog.getByText(/질문을 먼저 보내고/).waitFor();
  await dialog.getByLabel("비교 질문").fill("인쇄본");
  await dialog.getByRole("checkbox", {name:/보관.md/}).check();
  const approve = dialog.getByRole("button", {name:"승인하고 검색 비교"});
  assert.equal(calls.length, 0);
  await approve.click();
  await dialog.locator("ol li").filter({hasText:"1.000"}).waitFor();
  const fields = {model:"voyage-fixture-manual", output_dtype:"float", truncation:false};
  assert.deepEqual(calls, [{...fields, input:["인쇄본"], input_type:"query"}, {...fields, input:[text], input_type:"document"}]);
  const logs = await api("GET", "/api/call-logs/export");
  assert.equal(logs.length, 2);
  assert.ok(logs.every(log => log.provider === "voyage" && log.kind === "embedding" && log.usage.totalTokens === 3));
  assert.ok(!JSON.stringify(logs).includes(text));
  for (const [failure, status] of [["reject",502], ["dimension",502], ["edit",409]]) {
    mode = failure;
    const response = page.waitForResponse(r => r.url().endsWith("/search-comparison"));
    await approve.click();
    assert.equal((await response).status(), status);
    await dialog.getByRole("alert").waitFor();
    assert.equal(await dialog.locator("ol li").count(), 0);
  }
  assert.deepEqual(calls.map(c => c.input_type), ["query","document","query","document","query","document","query"]);
  assert.deepEqual(pageErrors, []);
});

test("등록된 임베딩 모델로 승인한 발췌만 비교하고 오래된 원본·모델을 거부한다", {timeout:60_000}, async t => {
  const calls = [];
  let beforeReply;
  const fixture = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push({path:req.url, body});
    await beforeReply?.();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({usage:{prompt_tokens:12,total_tokens:12}, data:body.input.map((text, index) => ({
      index, embedding: text.includes("온도") ? [0, 1] : [1, 0],
    })).reverse()}));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => new Promise(resolve => fixture.close(resolve)));
  const port = fixture.address().port;
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t, port);
  const folder = await mkdtemp(join(tmpdir(), "ags-vector-"));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const headers = {authorization:`Bearer ${token}`};
  const api = async (method, path, data) => {
    const r = await page.request.fetch(base + path, {method, headers, data});
    assert.ok(r.ok(), `${method} ${path} ${r.status()}`);
    return r.json();
  };
  await api("PUT", "/api/settings/connections/custom", {revision:0, defaultModel:"chat-only", baseUrl:`http://127.0.0.1:${port}/v1/`});
  const project = await api("POST", "/api/projects", {name:"전시 비교"});
  const path = `/api/projects/${project.id}`;
  const {root} = await api("PUT", `${path}/root`, {path:folder, previous:null});
  await api("PUT", "/api/settings/call-logs", {enabled:true});
  const session = await api("POST", "/api/sessions", {provider:"mock", model:""});
  for (const [file, text] of [["보관.md","인쇄본은 자료실로 이관했다."], ["냉장.md","냉장고 온도를 점검했다."], ["제외.md","공유하지 않는 메모"]]) {
    await writeFile(join(folder, file), text);
    const {version} = await api("POST", `${path}/file`, {path:file, root});
    await api("POST", `${path}/attach`, {session:session.id, root, path:file, version, start:1, end:1});
  }
  await page.reload();
  await page.getByRole("button", {name:"설정",exact:true}).click();
  await page.getByRole("button", {name:"기억·지식 검색"}).click();
  await page.getByLabel("임베딩 공급자").selectOption("custom");
  await page.getByLabel("임베딩 모델 ID").fill("vector-a");
  await page.getByRole("button", {name:"임베딩 모델 저장"}).click();
  await page.getByText("임베딩 모델 설정을 저장했습니다.").waitFor();
  assert.equal((await api("GET", "/api/settings/connections/custom")).defaultModel, "chat-only");
  await page.getByRole("button", {name:"설정 닫기"}).click();
  await page.getByText("첨부 자료 3개", {exact:true}).click();
  const launch = page.getByRole("button", {name:"문구·의미 검색 비교"});
  const dialog = page.getByRole("dialog", {name:"문구·의미 검색 비교"});
  const approve = dialog.getByRole("button", {name:"승인하고 검색 비교"});
  const query = "책자를 어디로 옮겼나요?";
  async function prepare() {
    await launch.click();
    await dialog.getByLabel("비교 질문").fill(query);
    await dialog.getByRole("checkbox", {name:/보관.md/}).check();
    await dialog.getByRole("checkbox", {name:/냉장.md/}).check();
  }
  await prepare();
  assert.equal(calls.length, 0);
  await approve.click();
  await dialog.getByText("질문과 일치하는 문구가 없습니다.").waitFor();
  assert.match(await dialog.locator("ol li").first().innerText(), /보관.md.*1\.000/);
  assert.deepEqual(calls, [{path:"/v1/embeddings", body:{model:"vector-a", encoding_format:"float",
    input:[query, "인쇄본은 자료실로 이관했다.", "냉장고 온도를 점검했다."]}}]);
  const [target] = (await api("GET", "/api/settings/embeddings")).filter(t => t.provider === "custom");
  await api("PUT", "/api/settings/embeddings", {...target, model:"vector-b"});
  await approve.click();
  await dialog.getByRole("alert").filter({hasText:"모델 연결이 변경"}).waitFor();
  assert.equal(calls.length, 1);
  await dialog.getByRole("button", {name:"문구·의미 검색 비교 닫기"}).click();
  await prepare();
  await dialog.getByLabel("비교 질문").fill("인쇄본");
  await approve.click();
  assert.match(await dialog.locator("ul li").innerText(), /보관.md/);
  const source = page.getByRole("dialog", {name:"근거 원문", exact:true});
  for (const list of ["ul", "ol"]) {
    await dialog.locator(list).getByRole("button", {name:/보관.md.*원문 열기/}).click();
    await source.locator("pre").filter({hasText:"인쇄본은 자료실로 이관했다."}).waitFor();
    if (list === "ol") await page.keyboard.press("Escape");
    else await source.getByRole("button", {name:"근거 원문 닫기"}).click();
    await source.waitFor({state:"hidden"});
    assert.equal(await dialog.getByLabel("비교 질문").inputValue(), "인쇄본");
  }
  await writeFile(join(folder, "보관.md"), "편집된 근거");
  await dialog.locator("ul").getByRole("button", {name:/원문 열기/}).click();
  await source.getByRole("alert").filter({hasText:"원본이 변경"}).waitFor();
  assert.equal(await source.locator("pre").count(), 0);
  await source.getByRole("button", {name:"근거 원문 닫기"}).click();
  await writeFile(join(folder, "보관.md"), "인쇄본은 자료실로 이관했다.");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.model, "vector-b");
  const logs = await api("GET", "/api/call-logs/export");
  const usage = logs.filter(row => row.kind === "embedding");
  assert.equal(usage.length, 2);
  assert.ok(usage.every(row => row.session === session.id && row.usage.totalTokens === 12 && row.request.messageCount === 3));
  assert.ok(!JSON.stringify(usage).includes("인쇄본은 자료실로 이관했다."));
  beforeReply = () => writeFile(join(folder, "보관.md"), "원문 변경");
  await approve.click();
  await dialog.getByRole("alert").filter({hasText:"발췌 원본이나 연결 상태가 바뀌었습니다"}).waitFor();
  assert.equal(calls.length, 3);
  assert.equal(await dialog.locator("ol li").count(), 0);
  beforeReply = undefined;
  const staleRequest = page.waitForResponse(r => r.url().endsWith("/search-comparison"));
  await approve.click();
  assert.equal((await staleRequest).status(), 409);
  await dialog.getByRole("alert").filter({hasText:"발췌 원본이나 연결 상태가 바뀌었습니다"}).waitFor();
  assert.equal(calls.length, 3);
  assert.deepEqual(pageErrors, []);
});
