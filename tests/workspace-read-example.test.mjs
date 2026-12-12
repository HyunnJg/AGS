import { WebSocketServer } from "ws";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { panelCloseName, projectAction, reachSidebar, startSectionChat, openBrowserWorkspace, openSidebar, closeSidebar, openSectionTask, openConversationTask, checkFolderStatus, openFolderReadOptions } from "./fixtures/browser-workspace.mjs";

test("자료 모음에서 폴더 권한과 GitHub 고정본·일반 링크를 구분하고 대화로 돌아온다", async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer "+token};
  const post = async (path,data) => (await page.request.post(base+path,{headers,data})).json();
  const {id} = await post("/api/projects",{name:"전시 준비"});
  const section = await post(`/api/projects/${id}/sections`,{name:"인쇄"});
  const path = `/api/projects/${id}/sections/${section.id}/web-links`;
  await post("/api/sessions",{sectionId:section.id});
  await post(path,{name:"작업 중인 안내",url:"https://github.com/team/docs/blob/main/guide.md"});
  await post(path,{name:"확정 안내",url:`https://github.com/team/docs/blob/${"a".repeat(40)}/guide.md#L2-L3`});
  await post(path,{name:"전시 일정",url:"https://example.org/exhibition"});
  const folder = await mkdtemp(join(tmpdir(),"ags-source-"));
  t.after(() => rm(folder,{recursive:true,force:true}));
  await writeFile(join(folder,"교정.md"),"인쇄 교정지");
  const root = base+`/api/projects/${id}/root`;
  const connect = async (previous,writable) => {
    const result = await page.request.put(root,{headers,data:{previous,path:folder,writable}});
    assert.equal(result.status(),200);
    return (await result.json()).root;
  };
  await page.reload();
  const button = (name,scope=page) => scope.getByRole("button",{name,exact:true});
  const dialog = page.getByRole("dialog",{name:"자료 모음",exact:true});
  const local = dialog.getByRole("region",{name:"작업 폴더"});
  const git = dialog.getByRole("region",{name:"GitHub 문서"});
  const web = dialog.getByRole("region",{name:"웹 링크"});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("쓰던 초안");
  const calls = [];
  page.on("request", r => {
    if (!r.url().startsWith(base+"/") || /\/(chat|approve|entries|file|root|attach|workspace-read|compare|github)$/.test(r.url()))
      calls.push(r.url());
  });
  const rail = button("자료 모음 바로가기");
  await rail.click({timeout:3000});
  await button("작업 폴더 연결",local).waitFor();
  await git.getByText("고정본 · aaaaaaaaaa",{exact:true}).waitFor();
  await git.getByText("인증 없이 대조",{exact:true}).waitFor();
  await git.getByRole("link",{name:/확정 안내/}).waitFor();
  await web.getByRole("link",{name:/작업 중인 안내/}).waitFor();
  await web.getByRole("link",{name:/전시 일정/}).waitFor();
  assert.equal(await button("최신본 대조",dialog).count(),1);
  assert.equal(await button("최신본 대조",web).count(),0);
  await page.keyboard.press("Escape");
  await rail.and(page.locator(":focus")).waitFor();
  const connected = await connect(null,false);
  await rail.click();
  await local.getByText("읽기 전용",{exact:true}).waitFor();
  await local.getByText(connected,{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await connect(connected,true);
  await page.setViewportSize({width:375,height:812});
  const add = button("자료 추가");
  await add.click();
  await button("연결 폴더 변경",page.getByRole("dialog",{name:"자료 추가"})).waitFor({timeout:2500});
  await button("자료 모음",page.getByRole("dialog",{name:"자료 추가"})).click();
  await local.getByText("승인 후 저장",{exact:true}).waitFor();
  await git.getByRole("link").waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  const more = button("확정 안내 링크 옵션",git);
  await more.click({timeout:3000});
  await button("발췌 가져오기",git).waitFor();
  await page.keyboard.press("Escape");
  await more.and(page.locator(":focus")).waitFor();
  assert.equal(await dialog.isVisible(),true);
  assert.deepEqual(calls,[]);
  await button("프로젝트 파일 열기",local).click();
  const panel = page.getByRole("dialog",{name:"프로젝트 · 파일",exact:true});
  await button("교정.md",panel).waitFor();
  await button(panelCloseName,panel).click();
  await add.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"쓰던 초안");
  assert.ok(calls.length && calls.every(url => url.endsWith("/entries")));
  // Reuse an already open panel, with a permission change from another window.
  await page.setViewportSize({width:1366,height:820});
  await rail.click();
  await button("연결 폴더 변경",local).click();
  const grant = panel.getByLabel("승인형 저장 허용");
  await grant.waitFor();
  assert.equal(await grant.isChecked(),true);
  const before = calls.length;
  await connect(connected,false);
  await rail.click();
  await local.getByText("읽기 전용",{exact:true}).waitFor();
  assert.equal(calls.length,before);
  await button("연결 폴더 변경",local).click();
  await button("읽기 전용 연결",panel).waitFor({timeout:3000});
  assert.equal(await grant.isChecked(),false);
  assert.equal(await draft.inputValue(),"쓰던 초안");
  assert.deepEqual(pageErrors,[]);
});

test("GitHub 문서 대조는 요청할 때만 읽고 재시작 뒤 최신본 변경과 연결 실패를 구분한다", async t => {
  const pin = "a".repeat(40), head = "b".repeat(40);
  const calls = [];
  let current = "확정";
  const fixture = createServer((req,res) => {
    calls.push(req.url);
    assert.equal(req.method,"GET");
    assert.equal(req.headers.authorization,undefined);
    if (!current) return res.writeHead(503).end();
    res.setHeader("content-type","application/json");
    if (req.url === "/github/repos/team/notes/commits?per_page=1") return res.end(JSON.stringify([{sha:head}]));
    const text = `기획\n${req.url.endsWith(pin) ? "초안" : current}\n<img src="https://example.org/remote">`;
    const bytes = Buffer.from(text);
    const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    res.end(JSON.stringify({path:"안내.md", type:"file", encoding:"base64", sha, size:bytes.length, content:bytes.toString("base64")}));
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(() => { fixture.closeAllConnections(); fixture.close(); });
  const {page, base, token, pageErrors, stop, start} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:`Bearer ${token}`};
  const post = async (path, data) => (await page.request.post(base + path, {headers,data})).json();
  const project = await post("/api/projects",{name:"기획"});
  const section = await post(`/api/projects/${project.id}/sections`,{name:"교정"});
  await post("/api/sessions",{sectionId:section.id});
  await post(`/api/projects/${project.id}/sections/${section.id}/web-links`,{
    name:"검토한 안내",url:`https://github.com/team/notes/blob/${pin}/안내.md#L2`,
  });
  await page.reload();
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("로컬 초안");
  await openSectionTask(page,"자료 모음");
  const button = name => page.getByRole("button",{name,exact:true});
  await button("최신본 대조").waitFor({timeout:5000});
  assert.deepEqual(calls,[]);
  await button("최신본 대조").click();
  const dialog = page.getByRole("dialog",{name:"자료 모음",exact:true});
  await dialog.getByText("문서 변경됨",{exact:true}).waitFor();
  assert.equal(await dialog.locator(".removed").innerText(),"− 초안");
  assert.equal(await dialog.locator(".added").innerText(),"+ 확정");
  assert.equal(calls.length,3);
  await dialog.getByText("최신본 전체 보기").click();
  assert.equal(await dialog.locator("img").count(),0);
  assert.ok((await dialog.getByRole("link",{name:/최신본/}).getAttribute("href")).includes(head));
  await stop(); await start(Number(new URL(base).port)); await page.reload();
  await page.setViewportSize({width:375,height:812});
  await openConversationTask(page,"자료 모음");
  current = "초안";
  await button("최신본 대조").click();
  await dialog.getByText("문서 내용 동일",{exact:true}).waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  current = "";
  await button("다시 대조").click();
  await dialog.getByRole("alert").filter({hasText:/GitHub/}).waitFor();
  assert.equal(await dialog.getByText("문서 내용 동일",{exact:true}).count(),0);
  await button("목록으로").click();
  await dialog.getByRole("link",{name:/검토한 안내/}).waitFor();
  await button("자료 모음 닫기").click();
  assert.equal(await draft.inputValue(),"로컬 초안");
  assert.deepEqual(pageErrors,[]);
});

test("GitHub 대조에서 선택한 문장에 해당 버전과 원문 줄만 붙여 확인 후 초안에 더한다", async t => {
  const pin="a".repeat(40),head="b".repeat(40);
  const calls=[];
  const fixture=createServer((req,res)=>{
    calls.push(req.url);
    res.setHeader("content-type","application/json");
    if(req.url.endsWith("commits?per_page=1")) return res.end(JSON.stringify([{sha:head}]));
    const text=req.url.endsWith(pin) ? "서문\r\n같은 문장\r\n예전 안내\r\n같은 문장\r\n마침" :
      "서문\r\n같은 문장\r\n새 안내입니다. 인용 시작\r\n+ 원문 기호 유지\r\n같은 문장\r\n마침";
    const bytes=Buffer.from(text);
    const sha=createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    res.end(JSON.stringify({path:"안 내.md",type:"file",encoding:"base64",sha,size:bytes.length,content:bytes.toString("base64")}));
  });
  fixture.listen(0,"127.0.0.1");await once(fixture,"listening");
  t.after(()=>{fixture.closeAllConnections();fixture.close();});
  const {page,base,token,pageErrors}=await openBrowserWorkspace(t,fixture.address().port);
  const headers={authorization:`Bearer ${token}`};
  const post=async(path,data)=>(await page.request.post(base+path,{headers,data})).json();
  const project=await post("/api/projects",{name:"출처"});
  const section=await post(`/api/projects/${project.id}/sections`,{name:"검토"});
  const session=await post("/api/sessions",{sectionId:section.id});
  const path=`/api/projects/${project.id}/sections/${section.id}/web-links`;
  const url=sha=>`https://github.com/team/docs/blob/${sha}/${encodeURIComponent("안 내.md")}`;
  const link=await post(path,{name:"가이드",url:`${url(pin)}#L1`});
  await page.reload();
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("기존 초안");
  const dialog=page.getByRole("dialog",{name:"자료 모음",exact:true});
  const preview=page.getByRole("dialog",{name:"발췌 미리보기",exact:true});
  const button=name=>page.getByRole("button",{name,exact:true});
  const open=async()=>{
    await openConversationTask(page,"자료 모음");
    await button("최신본 대조").click();
    await dialog.getByText("문서 변경됨",{exact:true}).waitFor();
  };
  const pick=async(block,from,to,reverse=false)=>{
    await block.evaluate((el,[start,end,reverse])=>{
      const text=el.firstChild;
      window.getSelection().setBaseAndExtent(text,reverse?end:start,text,reverse?start:end);
    },[from,to,reverse]);
    await button("발췌 미리보기").click();
    await preview.waitFor();
  };
  await open();
  assert.equal(await button("발췌 미리보기").count(),1);
  await button("발췌 미리보기").click();
  await dialog.getByRole("alert").waitFor();
  await dialog.evaluate(el=>{
    window.getSelection().setBaseAndExtent(el.querySelector(".removed").firstChild,0,el.querySelector(".added").firstChild,3);
  });
  await button("발췌 미리보기").click();
  await dialog.getByRole("alert").waitFor();
  assert.equal(await preview.count(),0);
  await pick(dialog.locator(".removed"),0,7);
  assert.ok((await preview.innerText()).includes(`${url(pin)}#L3`));
  await button("취소").click();
  assert.equal(await draft.inputValue(),"기존 초안");
  const added=dialog.locator(".added");
  const rendered=await added.textContent();
  await pick(added,rendered.indexOf("인용"),rendered.length,true);
  const value=await preview.locator("pre").innerText();
  assert.equal(value.split("\n출처 · ")[0],"인용 시작\n+ 원문 기호 유지");
  assert.match(value,/최신본 · b{10} · 3–4줄/);
  assert.ok(value.endsWith(`${url(head)}#L3-L4`));
  assert.equal(await draft.inputValue(),"기존 초안");
  await button("초안에 추가").click();
  await dialog.waitFor({state:"hidden"});
  const first=`기존 초안\n\n${value}`;
  assert.equal(await draft.inputValue(),first);
  assert.equal(calls.length,3);
  assert.ok(await draft.evaluate(el=>el===document.activeElement));
  await page.setViewportSize({width:375,height:812});
  await open();
  await dialog.getByText("고정본 전체 보기").click();
  const full=dialog.locator("details[open] pre");
  const text=await full.textContent();
  await pick(full,text.lastIndexOf("같은"),text.indexOf("마침"));
  const second=await preview.locator("pre").innerText();
  assert.ok(second.startsWith("같은 문장\n출처 · "));
  assert.match(second,/고정본.*4줄/);
  assert.ok(second.endsWith(`${url(pin)}#L4`));
  assert.ok(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await button("초안에 추가").click();
  await dialog.waitFor({state:"hidden"});
  const combined=`${first}\n\n${second}`;
  assert.equal(await draft.inputValue(),combined);
  await open();
  await dialog.locator(".added").selectText();
  await button("다시 대조").click();
  await dialog.getByText("문서 변경됨",{exact:true}).waitFor();
  await button("발췌 미리보기").click();
  await dialog.getByRole("alert").waitFor();
  assert.equal(await preview.count(),0);
  await dialog.getByText("최신본 전체 보기").click();
  await pick(full,0,2);
  assert.ok((await preview.innerText()).includes(`${url(head)}#L1`));
  assert.ok((await page.request.put(`${base}${path}/${link.id}`,{headers,data:{revision:link.revision,name:"수정",url:url(pin)}})).ok());
  await button("초안에 추가").click();
  await preview.getByRole("alert").filter({hasText:/출처 링크/}).waitFor();
  assert.equal(await draft.inputValue(),combined);
  await button("취소").click();
  await button("목록으로").click();
  await button("최신본 대조").click();
  await pick(dialog.locator(".added"),2,5);
  const sessionUrl=`${base}/api/sessions/${session.id}`;
  assert.ok((await page.request.put(`${sessionUrl}/section`,{headers,data:{
    sectionId:null,previousSectionId:section.id,sectionRevision:session.sectionRevision,
  }})).ok());
  await button("초안에 추가").click();
  await preview.getByRole("alert").filter({hasText:/대화 소속/}).waitFor();
  assert.equal(await draft.inputValue(),combined);
  assert.equal((await (await page.request.get(base+path,{headers})).json()).length,1);
  assert.equal((await (await page.request.get(sessionUrl,{headers})).json()).turns.length,0);
  assert.deepEqual(pageErrors,[]);
});

test("GitHub CLI 계정으로 토큰 입력 없이 연결하고 재시작 후 원문 확인과 해제까지 진행한다",async t=>{
  const {page,base,token,stop,start,pageErrors} = await openBrowserWorkspace(t);
  const post=async(path,data)=>(await page.request.post(base+path,{headers:{authorization:`Bearer ${token}`},data})).json();
  const project=await post("/api/projects",{name:"업무"});
  const section=await post(`/api/projects/${project.id}/sections`,{name:"교정"});
  await post("/api/sessions",{sectionId:section.id});
  const path=`/api/projects/${project.id}/sections/${section.id}/web-links`;
  await post(path,{name:"기획서",url:`https://github.com/team/cli-demo/blob/${"a".repeat(40)}/guide.md`});
  const requests=[];
  page.on("request",req=>{if(req.url().endsWith("/github")) requests.push(req.method());});
  await page.reload();
  const btn=name=>page.getByRole("button",{name,exact:true});
  const dialog=page.getByRole("dialog",{name:"자료 모음",exact:true});
  await openConversationTask(page,"자료 모음");
  await btn("비공개 연결").waitFor();
  assert.deepEqual(requests,[]);
  await btn("비공개 연결").click();
  await dialog.getByText("@demo-user",{exact:true}).waitFor({timeout:5000});
  assert.equal(await dialog.getByLabel("GitHub 세분화 토큰").isVisible(),false);
  assert.deepEqual(requests,["GET"]);
  await btn("현재 계정으로 연결").click();
  await dialog.getByText("GitHub CLI · @demo-user",{exact:true}).waitFor();
  assert.deepEqual(requests,["GET","PUT"]);
  await stop();await start(Number(new URL(base).port));await page.reload();
  await page.setViewportSize({width:375,height:812});
  await openConversationTask(page,"자료 모음");
  await btn("최신본 대조").click();
  await dialog.getByText("고정본 전체 보기").click();
  await dialog.getByText("인증된 원문",{exact:true}).first().waitFor();
  await dialog.locator("details[open] pre").selectText();
  await btn("발췌 미리보기").click();
  const preview=page.getByRole("dialog",{name:"발췌 미리보기",exact:true});
  await preview.getByText(/인증된 원문/).waitFor();
  const [saved]=await (await page.request.get(base+path,{headers:{authorization:`Bearer ${token}`}})).json();
  assert.ok((await page.request.delete(`${base}${path}/${saved.id}/github`,{
    headers:{authorization:`Bearer ${token}`},data:{revision:saved.revision,approved:true},
  })).ok());
  await btn("초안에 추가").click();
  await preview.getByRole("alert").filter({hasText:/연결 상태/}).waitFor();
  await btn("취소").click();
  await btn("목록으로").click();
  await btn("비공개 연결").click();
  await btn("현재 계정으로 연결").click();
  await btn("연결 관리").click();
  await dialog.getByText("@demo-user",{exact:true}).waitFor();
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await btn("연결 해제").click();
  await dialog.getByText("연결 해제됨",{exact:true}).waitFor();
  assert.equal(await btn("최신본 대조").count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("비공개 문서의 재시작·인증 거부·재연결·연결 해제 후에도 로컬 초안을 유지한다", async t => {
  const key = "github_pat_synthetic_browser_only_123456";
  const sha = "a".repeat(40);
  const calls = [];
  let rejected = false;
  const fixture = createServer((req,res) => {
    calls.push(req.url);
    assert.equal(req.headers.authorization,`Bearer ${key}`);
    if (rejected) return res.writeHead(401).end(key);
    res.setHeader("content-type","application/json");
    if (req.url.endsWith("/commits?per_page=1")) return res.end(JSON.stringify([{sha}]));
    const bytes = Buffer.from("비공개 문서");
    res.end(JSON.stringify({path:"guide.md",type:"file",encoding:"base64",size:bytes.length,
      sha:createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"),content:bytes.toString("base64")}));
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(() => { fixture.closeAllConnections(); fixture.close(); });
  const {page,base,token,stop,start,pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const post = async (path,data) => (await page.request.post(base+path,{headers:{authorization:`Bearer ${token}`},data})).json();
  const project = await post("/api/projects",{name:"업무"});
  const section = await post(`/api/projects/${project.id}/sections`,{name:"교정"});
  await post("/api/sessions",{sectionId:section.id});
  await post(`/api/projects/${project.id}/sections/${section.id}/web-links`,{
    name:"비공개 가이드",url:`https://github.com/team/private/blob/${sha}/guide.md`,
  });
  await page.reload();
  await page.setViewportSize({width:375,height:812});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("비공개 대조 중인 초안");
  await openConversationTask(page,"자료 모음");
  const dialog = page.getByRole("dialog",{name:"자료 모음",exact:true});
  const button = name => dialog.getByRole("button",{name,exact:true});
  async function connect() {
    await button("비공개 연결").click({timeout:5000});
    await dialog.getByText("고급 옵션 · 토큰 직접 입력",{exact:true}).click({timeout:5000});
    const input = dialog.getByLabel("GitHub 세분화 토큰");
    assert.equal(await input.inputValue(),"");
    await input.fill(key);
    await button("확인 후 연결").click();
    await button("연결 관리").waitFor();
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await connect();
  assert.equal(calls.length,1);
  await stop(); await start(Number(new URL(base).port)); await page.reload();
  await openConversationTask(page,"자료 모음");
  if (process.platform !== "win32") {
    await dialog.getByText("연결 해제됨",{exact:true}).waitFor();
    await connect();
  }
  await button("최신본 대조").click();
  await dialog.getByText("문서 내용 동일",{exact:true}).waitFor();
  rejected=true;
  await button("다시 대조").click();
  await dialog.getByRole("alert").filter({hasText:/만료/}).waitFor();
  assert.equal(await button("다시 대조").count(),0);
  assert.ok(!(await dialog.textContent()).includes(key));
  await button("목록으로").click();
  await dialog.getByText("재인증 필요",{exact:true}).waitFor();
  assert.equal(await button("최신본 대조").count(),0);
  rejected=false;
  await connect();
  calls.length=0;
  await button("연결 관리").click();
  await button("연결 해제").click();
  await dialog.getByText("연결 해제됨",{exact:true}).waitFor();
  assert.equal(await button("최신본 대조").count(),0);
  await button("자료 모음 닫기").click();
  assert.equal(await draft.inputValue(),"비공개 대조 중인 초안");
  assert.deepEqual(calls,[]);
  assert.deepEqual(pageErrors,[]);
});

test("자료 모음에서 같은 섹션의 링크만 다시 열고 확인한 발췌와 출처를 초안에 더한다", async t => {
  const {page, base, token, stop, start, pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:`Bearer ${token}`};
  const post = async (path, data) => (await page.request.post(base + path, {headers, data})).json();
  const project = await post("/api/projects", {name:"기획"});
  const section = await post(`/api/projects/${project.id}/sections`, {name:"교정"});
  const other = await post(`/api/projects/${project.id}/sections`, {name:"기록"});
  const enter = async sectionId => {
    const chat = await post("/api/sessions", {sectionId});
    await page.evaluate(id => sessionStorage.setItem("ags-session",id), chat.id);
    await page.reload();
    await page.locator(".section-shortcut").waitFor();
    return chat.id;
  };
  const dialog = page.getByRole("dialog", {name:"자료 모음",exact:true});
  const click = name => dialog.getByRole("button", {name,exact:true}).click();
  const input = page.getByRole("textbox", {name:"메시지",exact:true});
  const source = "https://example.org/review?step=2#final";
  let calls = 0;
  page.on("request", request => { if (/\/(chat|cli-review)(\?|$)/.test(request.url())) calls++; });
  await enter(section.id);
  await openSectionTask(page,"자료 모음");
  await click("링크 추가");
  await dialog.getByLabel("링크 이름").fill("초안");
  await dialog.getByLabel("HTTPS 주소").fill("https://example.org/draft");
  await click("저장");
  await click("초안 링크 옵션");
  await click("수정");
  await dialog.getByLabel("링크 이름").fill("교정 검토");
  await dialog.getByLabel("HTTPS 주소").fill(source);
  await click("저장");
  await dialog.getByRole("link",{name:/교정 검토/}).waitFor();
  await stop(); await start(Number(new URL(base).port));
  await enter(other.id);
  await openConversationTask(page,"자료 모음");
  await dialog.getByText(/등록한 링크가 없습니다/).waitFor();
  assert.equal(await dialog.getByRole("link").count(),0);
  const id = await enter(section.id);
  await page.setViewportSize({width:375,height:812});
  await input.fill("기존 초안");
  await openConversationTask(page,"자료 모음");
  const link = dialog.getByRole("link",{name:/교정 검토/});
  await link.waitFor();
  assert.equal(await link.getAttribute("href"),source);
  assert.equal(await link.getAttribute("target"),"_blank");
  assert.match(await link.getAttribute("rel"),/noreferrer/);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.context().route("https://example.org/**", route => route.fulfill({ contentType:"text/html; charset=utf-8",body:"교정 원문" }));
  const [tab] = await Promise.all([page.waitForEvent("popup"), link.click()]);
  await tab.getByText("교정 원문").waitFor();
  assert.equal(tab.url(),source);
  assert.equal(await tab.evaluate(() => document.referrer),"");
  assert.equal(await tab.evaluate(() => window.opener),null);
  await tab.close();
  await click("발췌 가져오기");
  await dialog.getByLabel("선택한 발췌").fill("두 번째 안을 채택합니다.");
  await click("미리보기");
  assert.equal(await input.inputValue(),"기존 초안");
  await click("초안에 추가");
  await dialog.waitFor({state:"hidden"});
  assert.equal(await input.inputValue(),`기존 초안\n\n두 번째 안을 채택합니다.\n출처 · 교정 검토\n${source}`);
  assert.ok(await input.evaluate(el => el === document.activeElement));
  await openSectionTask(page,"자료 모음");
  const previous = await input.inputValue();
  await click("발췌 가져오기");
  await dialog.getByLabel("선택한 발췌").fill("바뀐 출처로는 보내지 않을 문장");
  await click("미리보기");
  const links = `${base}/api/projects/${project.id}/sections/${section.id}/web-links`;
  const [saved] = await (await page.request.get(links,{headers})).json();
  assert.ok((await page.request.put(`${links}/${saved.id}`,{headers,data:{
    revision:saved.revision, name:"다른 검토", url:"https://example.org/new",
  }})).ok());
  await click("초안에 추가");
  await dialog.getByRole("alert").filter({hasText:/출처 링크/}).waitFor();
  assert.equal(await input.inputValue(),previous);
  await click("발췌 수정");
  assert.equal(await dialog.getByLabel("선택한 발췌").inputValue(),"바뀐 출처로는 보내지 않을 문장");
  await click("취소");
  await click("다른 검토 링크 옵션");
  await click("삭제");
  await click("삭제 확인");
  await dialog.getByText(/등록한 링크가 없습니다/).waitFor();
  assert.equal(calls,0);
  assert.equal((await (await page.request.get(`${base}/api/sessions/${id}`,{headers})).json()).turns.length,0);
  assert.deepEqual(pageErrors,[]);
});

test("프로젝트·섹션·대화의 글자 위계와 고정 메뉴를 유지하며 목록만 스크롤한다", async t => {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:`Bearer ${token}`};
  const post = async (path, data) => {
    const response = await page.request.post(base + path, {headers, data});
    assert.ok(response.ok());
    return response.json();
  };
  const project = await post("/api/projects", {name:"전시 준비"});
  const section = await post(`/api/projects/${project.id}/sections`, {name:"인쇄 교정"});
  for (let i = 1; i <= 24; i++) await post(`/api/projects/${project.id}/sections`, {name:`자료 ${i}`});
  await post("/api/sessions", {sectionId:section.id});
  await page.reload();
  const nav = page.getByRole("navigation", {name:"대화 목록"});
  const footer = page.getByRole("region", {name:"작업실 메뉴"});
  const labels = ["작업 목록", "이미지 작업실", "영상 작업실", "기록", "설정"];
  for (const width of [1440,375]) {
    await page.setViewportSize({width, height:812});
    if (width === 375) await openSidebar(page);
    const size = locator => locator.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    const parent = await size(nav.getByRole("button", {name:"전시 준비", exact:true}));
    const child = await size(nav.getByRole("button", {name:"인쇄 교정", exact:true}));
    assert.ok(parent >= child && child >= await size(nav.locator(".session-link")));
    const buttons = footer.getByRole("button");
    assert.equal(await buttons.count(), labels.length);
    let previousBottom = 0;
    for (const [index,label] of labels.entries()) {
      const button = buttons.nth(index).and(footer.getByRole("button", {name:label, exact:true}));
      const bounds = await button.boundingBox();
      assert.ok(bounds && bounds.y >= previousBottom && bounds.y + bounds.height <= 812);
      assert.ok((await button.locator('span[aria-hidden=true]').first().innerText()).trim());
      previousBottom = bounds.y + bounds.height;
    }
    const before = await footer.boundingBox();
    await nav.evaluate(el => { el.scrollTop = 0; });
    await nav.hover();
    await page.mouse.wheel(0, 500);
    await page.waitForFunction(() => document.querySelector('nav[aria-label="대화 목록"]').scrollTop > 0);
    assert.deepEqual(await footer.boundingBox(), before);
    const other = nav.getByRole("button", {name:"전시 준비 / 자료 1 섹션 관리", exact:true});
    await other.click();
    const menu = page.getByRole("dialog", {name:"전시 준비 / 자료 1 섹션 대화", exact:true});
    assert.equal(await menu.getByRole("button", {name:"폴더 읽기"}).count(), 0);
    await page.keyboard.press("Escape");
    if (width === 375) await closeSidebar(page);
  }
  assert.equal(await page.locator(".composer").getByRole("button", {name:/폴더 읽기|대화 작업/}).count(), 0);
  assert.deepEqual(pageErrors, []);
});

test("오른쪽 작업 바로가기는 읽던 파일과 검토 초안을 보존하고 좁은 화면에서 자리를 비운다", {timeout:60_000}, async t => {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:1366,height:820});
  const headers = {authorization:`Bearer ${token}`};
  assert.ok((await page.request.put(`${base}/api/settings/collaboration`,{headers,data:{enabled:true}})).ok());
  const rail = page.getByRole("group",{name:"작업 바로가기"});
  const shortcut = name => rail.getByRole("button",{name:`${name} 바로가기`,exact:true});
  const files = shortcut("프로젝트 파일");
  const review = shortcut("독립 검토");
  const web = shortcut("자료 모음");
  const panel = page.locator(".workspace-panel[open]");
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await page.getByRole("button",{name:"첫 대화 시작"}).waitFor();
  assert.equal(await files.count(),1);
  assert.equal(await review.count(),0);
  await files.hover();
  assert.equal(await files.getByText("프로젝트 파일",{exact:true}).isVisible(),true);
  await files.click();
  await panel.getByRole("button",{name:"예제 프로젝트로 둘러보기"}).click();
  await startSectionChat(page);
  await draft.fill("대화에 남긴 초안");
  const label = await page.locator(".conversation:visible .section-shortcut").innerText();
  const sends = [];
  page.on("request",r => {
    if (r.method() !== "GET" && /\/(chat|review|checkpoint|compare|workspace-read|root)$/.test(r.url())) sends.push(r.url());
  });
  assert.equal(await shortcut("인수인계 노트").count(),0);
  const selected = async name => {
    await panel.and(page.getByRole("dialog",{name,exact:true})).waitFor();
    assert.equal(await panel.count(),1);
    assert.equal(await rail.locator('[aria-pressed="true"]').count(),1);
  };
  await selected("프로젝트 · 파일");
  await panel.getByRole("button",{name:"STATUS.md",exact:true}).click();
  const line = panel.getByRole("button",{name:"3줄 선택",exact:true});
  await line.click();
  const reloads = [];
  page.on("request", r => {
    if (r.url().endsWith("/file") && r.postDataJSON()?.path === "STATUS.md") reloads.push(r.url());
  });
  await review.click();
  await selected("독립 검토");
  const request = panel.getByLabel("검토 모델에 보낼 내용");
  await request.fill("결정의 근거를 확인할 것");
  await web.click();
  const workspace = page.getByRole("dialog",{name:"자료 모음"});
  await workspace.getByText(label,{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await web.and(page.locator(":focus")).waitFor();
  await web.press("Enter");
  await workspace.waitFor();
  await page.setViewportSize({width:375,height:812});
  await workspace.getByRole("button",{name:"링크 추가"}).click();
  await page.keyboard.press("Escape");
  await panel.and(page.locator(":modal")).waitFor();
  await page.setViewportSize({width:1366,height:820});
  await panel.and(page.locator(":not(:modal)")).waitFor();
  assert.equal(await request.inputValue(),"결정의 근거를 확인할 것");
  for (const name of ["첨부 자료","지식 안내도","구간 요약","독립 검토"]) {
    await shortcut(name).click();
    await selected(name);
    assert.equal(await shortcut(name).getAttribute("aria-pressed"),"true");
  }
  assert.equal(await request.inputValue(),"결정의 근거를 확인할 것");
  await files.click();
  await selected("프로젝트 · 파일");
  await panel.getByText("3줄 · 범위 직접 입력",{exact:true}).waitFor();
  await files.click();
  await panel.waitFor({state:"hidden"});
  await files.and(page.locator(":focus")).waitFor();
  assert.equal(await files.getAttribute("aria-pressed"),"false");
  await files.press("Enter");
  await line.waitFor();
  await panel.getByText("3줄 · 범위 직접 입력",{exact:true}).waitFor();
  assert.deepEqual(reloads,[], "탭 전환이나 접기만으로 발췌 대상 버전을 교체하지 않는다");
  await page.keyboard.press("Escape");
  await files.and(page.locator(":focus")).waitFor();
  await review.press("Enter");
  await selected("독립 검토");
  await page.keyboard.press("F8");
  await review.and(page.locator(":focus")).waitFor();
  await draft.press("F8");
  await selected("독립 검토");
  assert.equal(await request.inputValue(),"결정의 근거를 확인할 것");
  for (const width of [1366,1000,999,375]) {
    await page.setViewportSize({width,height:812});
    await panel.and(page.locator(width < 1000 ? ":modal" : ":not(:modal)")).waitFor();
    assert.equal(await rail.isVisible(),width >= 1000);
    if (width >= 1000) {
      const bounds = await rail.boundingBox();
      const dock = await panel.boundingBox();
      assert.ok(bounds.x >= dock.x + dock.width - 1 && bounds.x + bounds.width <= width + 1);
    }
  }
  await page.keyboard.press("F8");
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"대화에 남긴 초안");
  await page.setViewportSize({width:1366,height:820});
  await files.click();
  await files.click();
  await page.getByRole("button",{name:"＋ 새 대화",exact:true}).click();
  await page.locator(".conversation:visible .section-shortcut").waitFor({state:"hidden"});
  assert.equal(await web.count(),0);
  assert.equal(await shortcut("구간 요약").count(),0);
  await files.click();
  await panel.getByRole("button",{name:"STATUS.md",exact:true}).waitFor();
  assert.equal(await line.count(),0);
  assert.deepEqual(sends,[]);
  assert.deepEqual(pageErrors,[]);
});

test("작업 패널의 닫기 문구가 열린 상태에서도 화면 폭에 맞게 바뀐다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("패널을 닫고 이어 쓸 초안");
  await draft.press("F8");
  const panel = page.locator(".workspace-panel[open]");
  const closeButton = name => panel.getByRole("button", {name, exact:true});
  for (const width of [1000, 999, 375, 1440]) {
    await page.setViewportSize({width, height:812});
    const label = width < 1000 ? "대화로 돌아가기" : "패널 닫기";
    await panel.and(page.locator(width < 1000 ? ":modal" : ":not(:modal)")).waitFor();
    await closeButton(label).waitFor();
    assert.equal(await closeButton(label).innerText(), label);
  }
  await panel.getByRole("button", {name:"넓게 보기"}).click();
  await panel.and(page.locator(":modal")).waitFor();
  await closeButton("패널 닫기").click();
  await draft.and(page.locator(":focus")).waitFor();

  await page.setViewportSize({width:375, height:812});
  await draft.press("F8");
  await closeButton("대화로 돌아가기").click();
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "패널을 닫고 이어 쓸 초안");
  assert.deepEqual(pageErrors, []);
});

test("섹션 설정을 보는 중 화면이 좁아져도 작업 패널은 설정을 닫을 때까지 기다린다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:1440, height:900});
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("설정 확인 후 이어 쓸 초안");
  await draft.press("F8");
  const panel = page.locator(".workspace-panel[open]");
  await panel.getByRole("button", {name:"지식 안내도", exact:true}).click();
  await page.getByRole("button", {name:"섹션 설정", exact:true}).click();
  const settings = page.getByRole("dialog", {name:"섹션 설정", exact:true});
  await settings.getByRole("button", {name:"내보내기", exact:true}).click();
  await page.setViewportSize({width:375, height:812});
  // Wait for the resize event and dialog layout before checking the top layer.
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await panel.evaluate(el => el.matches(":modal")), false);
  await settings.getByRole("button", {name:"외부 앱 공유", exact:true}).click();
  await settings.getByRole("heading", {name:"읽기 전용 키 발급"}).waitFor();
  await page.keyboard.press("F8");
  await page.keyboard.press("Escape");
  await settings.waitFor({state:"hidden"});
  await panel.and(page.locator(":modal")).waitFor();
  assert.equal(await panel.getByRole("button", {name:"지식 안내도", exact:true}).getAttribute("aria-current"), "page");
  await panel.getByRole("button", {name:"대화로 돌아가기", exact:true}).click();
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "설정 확인 후 이어 쓸 초안");
  assert.deepEqual(pageErrors, []);
});

test("모바일 작업 패널 위로 답변 끝이 보이고 손잡이와 키보드로 높이를 바꾼다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:375, height:812});
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("대조할 문장입니다. ".repeat(80) + "마지막 근거");
  await draft.press("Enter");
  await page.getByRole("button", {name:"답변 복사", exact:true}).waitFor();
  await draft.fill("검토 후 이어 쓸 초안");
  await draft.press("F8");
  const sheet = page.locator(".workspace-panel:modal");
  const expand = sheet.getByRole("button", {name:"작업 패널 전체 화면으로"});
  const reduce = sheet.getByRole("button", {name:"작업 패널 반 화면으로"});
  const bounds = await sheet.boundingBox();
  assert.equal(bounds.y, 406);
  assert.equal(bounds.y + bounds.height, 812);
  const tabBoxes = await sheet.getByRole("group", {name:"작업 패널 전환"}).getByRole("button").evaluateAll(
    buttons => buttons.map(button => button.getBoundingClientRect().toJSON()));
  assert.ok(tabBoxes.length >= 4);
  assert.ok(tabBoxes.every(box => box.top === tabBoxes[0].top && box.width >= 44 && box.height >= 44 && box.right <= 375));
  const reply = await page.locator(".reply").boundingBox();
  assert.ok(reply.y + reply.height > 64 && reply.y + reply.height <= bounds.y);
  const touch = await page.context().newCDPSession(page);
  async function swipe(handle, delta) {
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await touch.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[{x,y}]});
    await touch.send("Input.dispatchTouchEvent", {type:"touchMove", touchPoints:[{x,y:y+delta}]});
    await page.waitForFunction(expected => Math.abs(document.querySelector(".workspace-panel:modal").getBoundingClientRect().top - expected) < 2,
      Math.round(box.y + delta));
    await touch.send("Input.dispatchTouchEvent", {type:"touchEnd", touchPoints:[]});
  }
  await swipe(expand, -120);
  await reduce.waitFor();
  assert.equal((await sheet.boundingBox()).y, 0);
  await sheet.getByRole("button", {name:"독립 검토", exact:true}).click();
  await reduce.waitFor();
  await swipe(reduce, 120);
  await expand.waitFor();
  assert.equal((await sheet.boundingBox()).y, 406);
  await expand.press("Enter");
  await reduce.press("Space");
  await expand.waitFor();
  await page.keyboard.press("Escape");
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "검토 후 이어 쓸 초안");
  await openSidebar(page);
  const createProject = page.getByRole("button", {name:"＋ 새 프로젝트"});
  await createProject.click();
  await expand.waitFor();
  assert.equal(await page.locator(".sidebar-drawer:modal").isVisible(), false);
  await page.keyboard.press("F8");
  await createProject.and(page.locator(":focus")).waitFor();
  await closeSidebar(page);
  assert.deepEqual(pageErrors, []);
});

for (const width of [390, 1280]) {
  test(`답변 문장 검토에서 근거를 확인하고 초안의 커서로 돌아온다 (${width}px)`, { timeout: 60_000 }, async t => {
    const { page, base, token, pageErrors } = await openBrowserWorkspace(t);
    const headers = { authorization: `Bearer ${token}` };
    assert.ok((await page.request.put(base + "/api/settings/collaboration", { headers, data: { enabled: true } })).ok());
    await page.setViewportSize({ width, height: 800 });
    await page.getByRole("button", { name: /^작업 패널 / }).click();
    const project = page.getByRole("dialog", { name: "프로젝트 · 파일" });
    await project.getByRole("button", { name: "예제 프로젝트로 둘러보기" }).click();
    await startSectionChat(page);
    await openFolderReadOptions(page);
    await page.getByRole("checkbox", { name: "이번 요청에서 작업 폴더 읽기 허용" }).click();
    await page.getByText(/문구 검색은 “검색어”/).waitFor();
    const draft = page.getByRole("textbox", { name: "메시지", exact: true });
    await draft.fill("“인쇄본”을 언제 어디로 옮겼는지 찾아줘");
    await draft.press("Enter");
    const turn = page.getByRole("article").first();
    const trigger = turn.getByRole("button", { name: "문장 독립 검토", exact:true });
    await trigger.waitFor();
    const row = await Promise.all(["답변 복사","문장 독립 검토","답변 읽어주기"].map(name =>
      turn.getByRole("button", {name,exact:true}).evaluate(el => {
        const {height,top} = el.getBoundingClientRect();
        return {height,top,font:getComputedStyle(el).fontSize};
      })));
    assert.deepEqual(row[0], row[1]);
    assert.deepEqual(row[1], row[2]);
    const sentence = "11월 9일 · 인쇄본을 자료실로 이관했다.";
    const sent = [];
    page.on("request", r => {
      if (r.method() === "POST" && new URL(r.url()).pathname.endsWith("/review")) sent.push(r.postDataJSON());
    });
    await draft.fill("시작 끝");
    await draft.evaluate(el => el.setSelectionRange(3, 3));
    const reply = turn.locator(".reply");
    if (width === 390) {
      const buttonHeight = await trigger.evaluate(el => el.getBoundingClientRect().height);
      const font = await reply.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      assert.ok(buttonHeight >= 44 && font >= 18);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } else {
      await reply.evaluate((el, text) => {
        const node = el.firstChild;
        const start = node.textContent.indexOf(text);
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + text.length);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
      }, sentence);
    }
    await trigger.click();
    const review = page.getByRole("dialog", { name: "독립 검토", exact: true });
    const objective = review.getByLabel("검토 모델에 보낼 내용");
    if (width === 390) {
      assert.equal(await objective.inputValue(), "");
      const picker = review.getByRole("combobox", { name: /검토 초안에 추가할 문장/ });
      const option = picker.getByRole("option").filter({ hasText: sentence });
      await picker.selectOption(await option.getAttribute("value"));
    }
    assert.equal((await objective.inputValue()).trim(), sentence);
    const openSource = review.getByRole("button", { name: "notes/register.md · 5줄 원문 열기" });
    if (width === 390) {
      assert.ok(await openSource.evaluate(el => el.getBoundingClientRect().height >= 44));
      assert.ok(await review.locator(".review-editor").evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    await openSource.click();
    const source = page.getByRole("dialog", { name: "근거 원문" });
    await source.getByText(sentence, { exact: true }).waitFor();
    if (width === 390) assert.ok(await source.locator("pre").evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 16));
    const resizedWidth = width === 390 ? 1280 : 390;
    await page.setViewportSize({ width: resizedWidth, height: 800 });
    await source.getByRole("button", { name: "앞뒤 문맥 펼치기" }).click();
    await source.getByRole("heading", { name: "앞 문맥 · 2–4줄" }).waitFor();
    assert.equal(await source.locator(".reader-evidence pre").innerText(), sentence);
    assert.equal(await source.getByRole("heading", { name: /뒤 문맥/ }).count(), 0);
    assert.equal(sent.length, 0);
    if (resizedWidth < 1000) await page.keyboard.press("Escape");
    else await source.getByRole("button", { name: "근거 원문 닫기" }).click();
    await review.and(page.locator(resizedWidth < 1000 ? ":modal" : ":not(:modal)")).waitFor();
    await openSource.and(page.locator(":focus")).waitFor();
    if (width === 390) {
      await review.getByRole("button", { name: panelCloseName }).click();
      await trigger.and(page.locator(":focus")).waitFor();
      await trigger.press("Enter");
    }
    await review.getByRole("button", {name:panelCloseName}).click();
    await openSectionTask(page, "독립 검토");
    assert.equal(await objective.inputValue(), sentence);
    await review.getByRole("button", {name:"프로젝트 파일", exact:true}).click();
    const reviewTab = project.getByRole("button", {name:"독립 검토", exact:true});
    assert.equal(await reviewTab.innerText(), "독립 검토");
    await reviewTab.click();
    assert.equal(await review.getByRole("button", {name:"독립 검토", exact:true}).getAttribute("aria-current"), "page");
    assert.equal(await objective.inputValue(), sentence);
    assert.equal(await review.getByRole("combobox", { name: /검토 모델/ }).inputValue(), JSON.stringify(["mock", ""]));
    assert.equal(sent.length, 0);
    await review.getByRole("button", { name: "승인하고 검토 요청" }).click();
    const result = review.getByLabel("반영할 검토 내용");
    await result.waitFor();
    assert.ok((await result.inputValue()).includes(sentence));
    assert.deepEqual(sent.map(r => [r.message, r.referenceIds, r.approved]), [[sentence, [], true]]);
    await result.fill("확인함");
    await review.getByRole("button", { name: "입력창에 추가" }).click();
    await draft.and(page.locator(":focus")).waitFor();
    await page.keyboard.type("!");
    assert.equal(await draft.inputValue(), "시작 확인함!끝");
    assert.deepEqual(pageErrors, []);
  });
}

test("검토 패널에서 작업실 권한을 켠 뒤 별도로 승인한 요청만 보낸다", { timeout: 60_000 }, async t => {
  const { page, base, token, pageErrors } = await openBrowserWorkspace(t);
  const headers = { Authorization: `Bearer ${token}` };
  const permission = "/api/settings/collaboration";
  const stored = async () => (await (await page.request.get(base + permission, { headers })).json()).enabled;
  let writes = 0, sends = 0;
  page.on("request", request => {
    if (request.method() === "PUT" && request.url().endsWith(permission)) writes++;
    if (request.method() === "POST" && request.url().endsWith("/review")) sends++;
  });
  await page.getByRole("button", { name: "첫 대화 시작" }).click();
  const draft = page.getByRole("textbox", { name: "메시지", exact: true });
  await draft.fill("원래 대화의 초안");
  await openConversationTask(page, "독립 검토");
  const panel = page.getByRole("dialog", { name: "독립 검토", exact: true });
  const enable = panel.getByRole("button", { name: "독립 검토 요청 허용", exact: true });
  const message = panel.getByLabel("검토 모델에 보낼 내용");
  async function confirmEnable(accept) {
    const opened = page.waitForEvent("dialog");
    const click = enable.click();
    const dialog = await opened;
    const prompt = dialog.message();
    if (accept) await dialog.accept(); else await dialog.dismiss();
    await click;
    assert.match(prompt, /모든 대화/);
  }
  await confirmEnable(false);
  assert.equal(writes, 0);
  assert.equal(await stored(), false);
  assert.ok(await message.isDisabled());

  await page.route("**" + permission, route => route.request().method() === "PUT"
    ? route.fulfill({ status: 503, json: {} }) : route.continue());
  await confirmEnable(true);
  await panel.getByRole("alert").waitFor();
  assert.ok(await message.isDisabled());
  await page.unroute("**" + permission);
  await confirmEnable(true);
  await panel.getByRole("combobox", { name: /검토 모델/ }).and(page.locator(":focus")).waitFor();
  await message.fill("이 문장만 검토");
  assert.equal(await stored(), true);
  assert.equal(sends, 0);
  const response = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/review"));
  await panel.getByRole("button", { name: "승인하고 검토 요청" }).click();
  assert.ok((await response).ok());
  assert.equal(sends, 1);
  await panel.getByRole("button", { name: panelCloseName }).click();
  assert.equal(await draft.inputValue(), "원래 대화의 초안");
  assert.deepEqual(pageErrors, []);
});

test("대화 옆에서 파일 줄을 첨부하고 독립 검토 결과를 승인해 저장한다", async t => {
  const { page, base, token, pageErrors } = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(), "ags-panel-review-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const source = "공유하지 않을 메모\n개막 안내는 금요일까지 확정한다.";
  await writeFile(join(folder, "일정.md"), source);
  const headers = { authorization: `Bearer ${token}` };
  assert.ok((await page.request.put(base + "/api/settings/collaboration", { headers, data: { enabled: true } })).ok());
  await page.setViewportSize({ width: 1440, height: 900 });
  const panel = page.locator(".workspace-panel[open]");
  const button = name => panel.getByRole("button", { name, exact: true });
  const launch = page.getByRole("button", { name: /^작업 패널 / });
  await launch.click();
  await panel.getByLabel("프로젝트 이름").fill("개막 검토");
  await button("프로젝트 만들기").click();
  await panel.getByLabel("작업 폴더 절대 경로").fill(folder);
  await panel.getByLabel("승인형 저장 허용").check();
  await button("승인형 저장으로 연결").click();
  await button("일정.md").waitFor();
  await startSectionChat(page);

  const draft = page.getByRole("textbox", { name: "메시지", exact: true });
  await draft.fill("검토를 마친 뒤 이어 쓸 초안");
  async function checkDock(title) {
    await panel.and(page.getByRole("dialog", { name: title, exact: true })).waitFor();
    assert.equal(await panel.count(), 1);
    assert.equal(await page.locator("dialog:modal").count(), 0);
    const chat = await draft.boundingBox();
    const dock = await panel.boundingBox();
    assert.ok(chat && dock && chat.x + chat.width <= dock.x + 1);
  }
  await checkDock("프로젝트 · 파일");
  const materials = count => panel.getByRole("button", {name:"첨부 자료", exact:true})
    .and(panel.locator(`[aria-description="첨부 자료 ${count}개"]`));
  await materials(0).click();
  await button("파일에서 줄 고르기").click();
  await checkDock("프로젝트 · 파일");
  await button("일정.md").click();
  await button("2줄 선택").click();
  await button("현재 대화에 첨부").click();
  await panel.getByText("2–2줄을 첨부했습니다.", { exact: true }).waitFor();
  await materials(1).click();
  await checkDock("첨부 자료");
  assert.equal((await materials(1).textContent()).trim(), "자료1");
  await panel.locator("pre").filter({ hasText: /^개막 안내는 금요일까지 확정한다\.$/ }).waitFor();
  await button("독립 검토").click();
  await checkDock("독립 검토");
  await materials(1).waitFor();
  await panel.getByLabel("검토 모델에 보낼 내용").fill("안내 확정 시점을 확인해 주세요.");
  await panel.getByRole("checkbox", { name: /일정\.md · 2–2줄/ }).check();
  await button("승인하고 검토 요청").click();
  const reply = await panel.getByLabel("반영할 검토 내용").inputValue();
  const owner = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const route = `/api/sessions/${owner}/review`;
  const first = await (await page.request.get(base+route,{headers})).json();
  const second = await page.request.post(base+route,{headers,data:{id:crypto.randomUUID(), approved:true,
    target:{provider:"mock",model:""},message:"두 번째 요청을 따로 확인해 주세요."}});
  assert.ok(second.ok());
  await button(panelCloseName).click();
  await page.getByRole("button",{name:"＋ 새 대화",exact:true}).click();
  await page.waitForFunction(id => sessionStorage.getItem("ags-session") !== id, owner);
  const other = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  await draft.fill("다른 대화에 남겨 둔 초안");
  assert.equal((await page.request.put(`${base}/api/sessions/${other}/review/${first.id}/acknowledge`,{headers})).status(),404);
  const newCalls = [];
  page.on("request",req => {
    if (req.method() === "POST" && /\/(review|chat)$/.test(new URL(req.url()).pathname)) newCalls.push(req.url());
  });
  const tasks = page.getByRole("button",{name:"작업 목록",exact:true});
  await tasks.getByText("2",{exact:true}).waitFor();
  const list = page.getByRole("list",{name:"도착한 독립 검토"});
  await tasks.click();
  await list.waitFor();
  assert.equal(await list.getByRole("button").count(), 2);
  assert.doesNotMatch(await list.innerText(), /일정\.md|개막 안내는 금요일/);
  const exactResult = base+route+"/"+first.id;
  await page.route(exactResult, request => request.fulfill({status:503,json:{error:"fixture"}}), {times:1});
  await list.getByRole("button",{name:/안내 확정 시점/}).click();
  await panel.getByRole("heading",{name:/도착한 검토 결과/}).and(page.locator(":focus")).waitFor();
  await panel.getByText("검토 결과를 읽지 못했습니다.").waitFor();
  assert.equal(await panel.getByLabel("반영할 검토 내용").count(),0);
  await button("다시 읽기").click();
  assert.equal(await draft.inputValue(), "검토를 마친 뒤 이어 쓸 초안");
  assert.equal(await panel.getByLabel("반영할 검토 내용").inputValue(),reply);
  assert.equal(await button("승인하고 검토 요청").count(),0);
  await button("검토 결과 파일로 저장").click();
  await panel.getByLabel("새 파일 이름").fill("검토.md");
  const content = await panel.getByLabel("수정안", { exact: true }).inputValue();
  assert.ok(reply.length > 0 && content.includes(reply));
  assert.match(content, /개막 안내는 금요일까지 확정한다/);
  assert.doesNotMatch(content, /공유하지 않을 메모/);
  await button("변경 비교").click();
  await button("승인하고 저장").waitFor();
  await assert.rejects(readFile(join(folder, "검토.md")), { code: "ENOENT" });
  await button("승인하고 저장").click();
  await panel.getByText("작업 폴더에 저장했습니다 · 검토.md", { exact: true }).waitFor();
  assert.equal(await readFile(join(folder, "검토.md"), "utf8"), content);
  await button("확인 완료").click();
  await panel.getByText("확인 완료",{exact:true}).and(page.locator("small")).waitFor();
  assert.ok((await page.request.put(base+route+"/"+first.id+"/acknowledge",{headers})).ok());
  assert.equal(await readFile(join(folder, "일정.md"), "utf8"), source);
  await checkDock("독립 검토");
  assert.equal(await draft.inputValue(), "검토를 마친 뒤 이어 쓸 초안");
  await page.reload();
  await page.setViewportSize({width:390,height:844});
  await openSidebar(page);
  await tasks.click();
  await list.getByRole("button",{name:/두 번째 요청/}).waitFor();
  assert.equal(await list.getByRole("button").count(),1);
  await list.getByRole("button",{name:/두 번째 요청/}).click();
  await panel.getByRole("heading",{name:/도착한 검토 결과/}).and(page.locator(":focus")).waitFor();
  await panel.getByLabel("반영할 검토 내용").fill("선택한 문구");
  await button("입력창에 추가").click();
  assert.equal(await draft.inputValue(),"검토를 마친 뒤 이어 쓸 초안\n\n선택한 문구");
  await openSidebar(page);
  await page.locator(".session-row").filter({has:page.locator(`#manage-session-${other}`)}).locator(".session-link").click();
  await page.waitForFunction(id => sessionStorage.getItem("ags-session") === id, other);
  assert.equal(await draft.inputValue(),"다른 대화에 남겨 둔 초안");
  assert.deepEqual(newCalls,[]);
  assert.deepEqual(pageErrors, []);
});

test("프로젝트 파일과 지식 문서를 다시 열면 검증된 버전의 페이지와 스크롤을 복원한다", {timeout:60_000}, async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(),"ags-document-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const name = "reading-fixture.md";
  const lines = Array.from({length:180},(_,i)=>`원본 ${i+1}줄`);
  await writeFile(join(folder,name),lines.join("\n"));
  await writeFile(join(folder,"copy.md"),lines.join("\n"));
  const links = Array.from({length:40}, (_, i) => `[항목 ${i + 2}](${name}#L${i + 2})`);
  await writeFile(join(folder,"INDEX.md"), [`[문서](${name})`, `[첫 줄](${name}#L1)`, `[발췌](${name}#L42-L43)`, ...links].join("\n"));
  const api = async (method,path,data) => {
    const r = await page.request.fetch(base+path,{method,headers:{authorization:`Bearer ${token}`},data});
    assert.ok(r.ok(),path+" "+r.status());
    return r;
  };
  await api("PUT","/api/settings/knowledge",{enabled:true});
  const project = await (await api("POST","/api/projects",{name:"독서"})).json();
  await api("PUT",`/api/projects/${project.id}/root`,{previous:null,path:folder});
  const sessions = [];
  for (const message of ["첫 독서","둘째 독서"]) {
    const {id} = await (await api("POST","/api/sessions")).json();
    sessions.push(id);
    await api("POST",`/api/sessions/${id}/chat`,{message});
  }
  await page.reload();
  const choose = title => page.getByRole("navigation",{name:"대화 목록"}).getByRole("button",{name:title,exact:true}).click();
  const launch = () => page.getByRole("button",{name:/^작업 패널 /}).click();
  const panel = page.locator("#project-workspace[open]");
  const click = name => panel.getByRole("button",{name,exact:true}).click();
  const body = panel.locator(".file-browser:visible pre").first();
  async function at(start,top) {
    await body.filter({hasText:new RegExp(`^원본 ${start}줄(?:\\n|$)`)}).waitFor();
    await page.waitForFunction(top => [...document.querySelectorAll(".file-browser pre")]
      .some(el => el.clientHeight > 0 && Math.abs(el.scrollTop-top)<2),top);
  }
  async function scroll(top) {
    await body.evaluate((el,value)=>new Promise(resolve=>{
      el.addEventListener("scroll",()=>resolve(),{once:true});
      el.scrollTop = value;
    }),top);
  }
  await choose("첫 독서");
  await launch();
  await click(name);
  await click("다음 줄");
  await at(81,0);
  await scroll(300);
  const viewport = page.viewportSize();
  await page.setViewportSize({width:390, height:420});
  await click("지식 안내도");
  const line = panel.getByRole("button", {name:"2줄 선택", exact:true});
  await line.waitFor();
  // Leave only the first few lines in view, with the rest of the document below the panel edge.
  await line.evaluate(el => {
    const scroller = el.closest(".project-body");
    scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().bottom + 90;
  });
  const attach = panel.getByRole("button", {name:"지식 발췌 추가", exact:true});
  const hitAtCenter = el => {
    const {left, top, width, height} = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  };
  assert.ok(await line.evaluate(hitAtCenter));
  assert.ok(await attach.evaluate(hitAtCenter));
  assert.ok(await body.evaluate(el => el.getBoundingClientRect().bottom > el.closest(".project-body").getBoundingClientRect().bottom));
  await line.click();
  await panel.getByText("2줄 · 범위 직접 입력", {exact:true}).waitFor();
  await attach.click();
  await panel.getByText("2–2줄을 첨부했습니다.", {exact:true}).waitFor();
  const lastLink = panel.getByRole("button", {name:"항목 41 · "+name+" · 41줄", exact:true});
  await lastLink.scrollIntoViewIfNeeded();
  assert.ok(await lastLink.evaluate(hitAtCenter));
  await page.setViewportSize(viewport);
  await click("문서 · "+name);
  await at(1,0);
  await scroll(190);
  await page.reload();
  await launch();
  await click("문서 · "+name);
  await at(1,190);
  await click("프로젝트 파일");
  await click("copy.md");
  await at(1,0);
  await click("상위 폴더");
  await click(name);
  await at(81,300);
  await click("다음 줄");
  await at(161,0);
  await panel.and(page.locator(":not(:modal)")).waitFor();
  await choose("둘째 독서");
  await at(1,0);
  await click(panelCloseName);
  await choose("첫 독서");
  await launch();
  await click(name);
  await at(161,0);
  await click("지식 안내도");
  await click("첫 줄 · "+name);
  await at(1,0);
  await click("이전 문서");
  await click("발췌 · "+name+" · 42–43줄");
  await at(42,0);
  await panel.getByText("42–43줄 · 범위 직접 입력", {exact:true}).waitFor();
  await click(panelCloseName);
  await writeFile(join(folder,name),"개정한 짧은 문서");
  await launch();
  await click("문서 · "+name);
  await body.filter({hasText:"개정한 짧은 문서"}).waitFor();
  assert.equal(await panel.getByLabel("시작 줄",{exact:true}).inputValue(),"1");
  const records = await page.evaluate(id=>Object.entries(sessionStorage).filter(([k])=>k.startsWith(`ags-document:${id}:`)),sessions[0]);
  assert.equal(records.length,2);
  for (const [,value] of records) {
    const record = JSON.parse(value);
    assert.deepEqual(Object.keys(record).sort(),["document","left","start","top","version"]);
    assert.match(record.document,/^[a-f0-9]{64}$/);
  }
  assert.deepEqual(pageErrors,[]);
});

test("첨부와 노트는 읽던 항목을 복원하고 삭제되거나 개정된 위치는 비운다", {timeout:60_000}, async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(),"ags-reading-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const api = async (method,path,data) => {
    const response = await page.request.fetch(base+path,{method,headers:{authorization:"Bearer "+token},data});
    assert.ok(response.ok(),path+" "+response.status());
    return response;
  };
  const project = await (await api("POST","/api/projects",{name:"전시 자료"})).json();
  const route = "/api/projects/"+project.id;
  const {root} = await (await api("PUT",route+"/root",{previous:null,path:folder})).json();
  const other = await (await api("POST","/api/sessions")).json();
  const otherPath = "/api/sessions/"+other.id;
  await api("POST",otherPath+"/chat",{message:"별도 전시 자료"});
  const {id} = await (await api("POST","/api/sessions")).json();
  const session = "/api/sessions/"+id;
  await api("POST",session+"/chat",{message:"합성 전시 자료 확인"});
  const {turns} = await (await api("GET",session)).json();
  const file = "전시.md";
  const lines = Array.from({length:60},(_,i)=>`${i+1}번째 기록. ${"전시 문서에서 확인한 근거입니다. ".repeat(5)}`);
  await writeFile(join(folder,file),lines.join("\n"));
  const {version} = await (await api("POST",route+"/file",{path:file,root})).json();
  for (let start=1;start<=60;start+=10) {
    await api("POST",route+"/attach",{path:file,root,session:id,version,start,end:start+9});
  }
  const refs = await (await api("GET",session+"/references")).json();
  const catalog = await (await api("GET","/api/settings/extensions")).json();
  await api("PUT","/api/settings/extensions/handoff",{enabled:true,approved:true,digest:catalog.find(x=>x.id==="handoff").digest});
  const notePath = session+"/handoff";
  const items = refs.map((r,i)=>({id:r.id,kind:"근거",text:lines.slice(i*10,(i+1)*10).join("\n"),source:{type:"reply",id:turns[0].id}}));
  const note = await (await api("PUT",notePath,{revision:0,items})).json();
  const otherTurn = (await (await api("GET",otherPath)).json()).turns[0];
  await api("PUT",otherPath+"/handoff",{revision:0,items:items.map(item=>({...item,source:{type:"reply",id:otherTurn.id}}))});
  await page.reload();
  const openTab = name => page.locator(".workspace-panel[open]").getByRole("button",{name,exact:true}).click();
  const attached = ".attached-references", notes = ".handoff-overview";
  async function scrollToItem(selector, id) {
    const list = page.locator(selector);
    await list.locator(`[data-reading-item="${id}"]`).waitFor();
    await list.evaluate((el,id) => new Promise(resolve => {
      const row = el.querySelector(`[data-reading-item="${id}"]`).getBoundingClientRect();
      el.addEventListener("scroll",()=>resolve(),{once:true});
      el.scrollTop += row.top - el.getBoundingClientRect().top + row.height * .4;
    }),id);
    await atItem(selector,id);
  }
  async function atItem(selector,id) {
    await page.waitForFunction(({selector,id}) => {
      const list = document.querySelector(selector);
      const row = list?.querySelector(`[data-reading-item="${id}"]`)?.getBoundingClientRect();
      return row && Math.abs((list.getBoundingClientRect().top-row.top)/row.height-.4)<.015;
    },{selector,id});
  }
  async function atStart(selector) {
    const list = page.locator(selector);
    await list.locator("[data-reading-item]").first().waitFor();
    const top = await list.evaluate(async el => {
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return el.scrollTop;
    });
    assert.equal(top,0);
  }
  const launch = name => page.getByRole("button",{name:"작업 패널 "+name,exact:true}).click();
  await page.getByRole("button",{name:"첨부 자료 6개"}).click();
  await scrollToItem(attached,refs[2].id);
  await openTab("인수인계 노트");
  await scrollToItem(notes,items[3].id);
  const nav = page.getByRole("navigation",{name:"대화 목록"});
  await nav.getByRole("button",{name:"별도 전시 자료",exact:true}).click();
  await launch("프로젝트 파일");
  await openTab("인수인계 노트");
  await atStart(notes);
  await page.getByRole("button",{name:panelCloseName}).click();
  await nav.getByRole("button",{name:"합성 전시 자료 확인",exact:true}).click();
  await launch("인수인계 노트");
  await atItem(notes,items[3].id);
  await openTab("첨부 자료");
  await atItem(attached,refs[2].id);
  await api("DELETE",session+"/references/"+refs[0].id);
  // Reload after deleting an earlier row, then resume at a different reading width.
  await page.setViewportSize({width:390,height:820});
  await page.reload();
  await launch("첨부 자료");
  await atItem(attached,refs[2].id);
  await openTab("인수인계 노트");
  await atItem(notes,items[3].id);
  await page.setViewportSize({width:1440,height:900});
  await atItem(notes,items[3].id);
  await openTab("독립 검토");
  await api("DELETE",session+"/references/"+refs[2].id);
  await api("PUT",notePath,{revision:note.revision,items:[...items].reverse()});
  await page.reload();
  await launch("독립 검토");
  await openTab("첨부 자료");
  await atStart(attached);
  await openTab("인수인계 노트");
  await atStart(notes);
  assert.deepEqual(pageErrors,[]);
});

test("대화 목록에서 첫 프로젝트와 다음 프로젝트를 만들고 초안을 이어 쓴다", async t => {
  const { page, base, token, pageErrors } = await openBrowserWorkspace(t);
  await page.getByRole("button", { name:"첫 대화 시작" }).click();
  const draft = page.getByRole("textbox", { name:"메시지", exact:true });
  await draft.fill("프로젝트를 만든 뒤 이어 쓸 초안");
  const launch = page.getByRole("button", { name:"＋ 새 프로젝트", exact:true });
  const panel = page.getByRole("dialog", { name:"프로젝트 · 파일", exact:true });
  const name = panel.getByLabel("프로젝트 이름");
  const headers = { authorization:`Bearer ${token}` };
  const session = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  for (const [width, title] of [[390, "첫 조사"], [1440, "후속 조사"]]) {
    await page.setViewportSize({ width, height:850 });
    if (width === 390) await openSidebar(page);
    await launch.press("Enter");
    await panel.and(page.locator(width === 390 ? ":modal" : ":not(:modal)")).waitFor();
    await name.and(page.locator(":focus")).waitFor();
    if (width === 390) {
      await panel.getByRole("button", { name:"예제 프로젝트로 둘러보기" }).waitFor();
      await page.keyboard.press("Escape");
      await launch.and(page.locator(":focus")).waitFor();
      assert.equal((await (await page.request.get(base + "/api/projects", { headers })).json()).projects.length, 0);
      await launch.press("Enter");
      await name.and(page.locator(":focus")).waitFor();
    }
    await name.fill(title);
    await panel.getByRole("button", { name:"프로젝트 만들기", exact:true }).click();
    await panel.locator(".project-breadcrumb").getByText(title, {exact:true}).waitFor();
    await panel.getByRole("button", { name:panelCloseName }).click();
    await launch.and(page.locator(":focus")).waitFor();
    await page.getByRole("button", { name:title + " / 일반 대화 만들기", exact:true }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), session);
    if (width === 390) await closeSidebar(page);
    assert.equal(await draft.inputValue(), "프로젝트를 만든 뒤 이어 쓸 초안");
  }
  assert.deepEqual(pageErrors, []);
});

test("사이드바에서 고른 프로젝트의 폴더·섹션·프리셋을 관리하고 이전 대화로 돌아간다", {timeout:60_000}, async t => {
  const { page, base, token, pageErrors } = await openBrowserWorkspace(t);
  const headers = { authorization: `Bearer ${token}` };
  const post = async (path, data) => {
    const response = await page.request.post(base + path, { headers, data });
    assert.ok(response.ok());
    return response.json();
  };
  const get = async path => (await page.request.get(base + path, { headers })).json();
  const home = await post("/api/projects", { name: "대화 프로젝트" });
  const target = await post("/api/projects", { name: "다른 / 프로젝트" });
  const catalog = await get("/api/projects");
  const section = catalog.sections.find(item => item.projectId === home.id);
  const chat = await post("/api/sessions", { sectionId: section.id });
  const folder = await mkdtemp(join(tmpdir(), "ags-menu-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await page.reload();
  const draft = page.getByRole("textbox", { name: "메시지", exact: true });
  await draft.fill("작성 중인 초안");
  const name = "다른 / 프로젝트 프로젝트 관리";
  const trigger = page.getByRole("button", { name, exact: true });
  const menu = page.getByRole("dialog", { name, exact: true });
  const panel = page.getByRole("dialog", { name: "프로젝트 · 파일", exact: true });
  async function manage(action) {
    await trigger.click();
    await menu.getByRole("button", { name: action, exact: true }).click();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await openSidebar(page);
  await trigger.focus();
  await trigger.press("Enter");
  await menu.getByRole("button", { name: "폴더 연결" }).and(page.locator(":focus")).waitFor();
  const bounds = await menu.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 391);
  await page.keyboard.press("Escape");
  await trigger.and(page.locator(":focus")).waitFor();
  assert.equal(await panel.count(), 0);
  await manage("폴더 연결");
  const path = panel.getByLabel("작업 폴더 절대 경로");
  await path.and(page.locator(":focus")).waitFor();
  await panel.and(page.locator(":modal")).waitFor();
  assert.equal(await panel.locator(".project-breadcrumb").getAttribute("data-project"), target.id);
  await path.fill(folder);
  const linked = page.waitForResponse(r => r.url() === `${base}/api/projects/${target.id}/root` && r.request().method() === "PUT");
  await panel.getByRole("button", { name: "읽기 전용 연결" }).click();
  assert.ok((await linked).ok());
  await panel.getByText("연결 폴더 변경", { exact: true }).waitFor({state:"attached"});
  await page.keyboard.press("Escape");
  await trigger.and(page.locator(":focus")).waitFor();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "대화 프로젝트 / 일반 파일 열기" }).click();
  await panel.and(page.locator(":not(:modal)")).waitFor();
  await panel.getByRole("button", { name: panelCloseName }).click();
  await manage("섹션 추가");
  const sectionName = panel.getByLabel("섹션 이름");
  await sectionName.and(page.locator(":focus")).waitFor();
  assert.equal(await panel.evaluate(el => el.matches(":modal")), false);
  await sectionName.fill("검토");
  await panel.getByRole("button", { name: "섹션 만들기" }).click();
  await page.getByRole("button", { name: "다른 / 프로젝트 / 검토 대화 만들기", exact: true }).waitFor();
  await manage("작업 템플릿");
  await panel.locator("summary:focus").filter({ hasText: "작업 템플릿" }).waitFor();
  await panel.getByLabel("작업 템플릿 이름").fill("자료 검토");
  await panel.getByRole("button", { name: "현재 모델·분야 저장" }).click();
  await panel.getByRole("button", { name: "자료 검토 템플릿 삭제" }).waitFor();
  await manage("폴더 연결");
  await path.and(page.locator(":focus")).waitFor();
  assert.equal(await path.inputValue(), await realpath(folder));
  await panel.getByRole("button", { name: panelCloseName }).click();
  await trigger.and(page.locator(":focus")).waitFor();
  const updated = await get("/api/projects");
  assert.equal(updated.projects.find(p => p.id === home.id).root, null);
  assert.equal(updated.sections.find(s => s.name === "검토").projectId, target.id);
  assert.deepEqual(await get(`/api/projects/${home.id}/chat-presets`), []);
  assert.equal((await get(`/api/projects/${target.id}/chat-presets`))[0].name, "자료 검토");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), chat.id);
  assert.equal(await draft.inputValue(), "작성 중인 초안");
  // The sidebar may predate a catalog refresh. Never open another project's form for a missing target.
  await page.route("**/api/projects", route => route.fulfill({ json: {
    ...updated, projects: updated.projects.filter(p => p.id !== target.id),
    sections: updated.sections.filter(s => s.projectId !== target.id),
  } }));
  await manage("섹션 추가");
  await panel.getByRole("alert").filter({ hasText: "선택한 프로젝트를 찾을 수 없습니다" }).waitFor();
  assert.equal(await panel.getByLabel("섹션 이름").count(), 0);
  await panel.getByRole("button", { name: panelCloseName }).click();
  await page.getByRole("button", { name: /^작업 패널 / }).and(page.locator(":focus")).waitFor();
  assert.deepEqual(pageErrors, []);
});

test("대화 헤더에서 소속 섹션의 파일을 열고 초안으로 돌아온다", {timeout:60_000}, async t => {
  const { page, base, token, pageErrors } = await openBrowserWorkspace(t);
  const headers = { authorization: `Bearer ${token}` };
  const post = async (path, data) => {
    const response = await page.request.post(base + path, { headers, data });
    assert.ok(response.ok());
    return response.json();
  };
  const other = await post("/api/projects", { name: "도록" });
  const owner = await post("/api/projects", { name: "전시 / 기획" });
  const section = await post(`/api/projects/${owner.id}/sections`, { name: "자료" });
  const otherSection = await post(`/api/projects/${other.id}/sections`, { name: "자료" });
  const folder = await mkdtemp(join(tmpdir(), "ags-section-files-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, "전시.md"), "소속 프로젝트의 원문");
  assert.ok((await page.request.put(`${base}/api/projects/${owner.id}/root`, { headers, data: { previous: null, path: folder } })).ok());
  const session = await post("/api/sessions", { sectionId: section.id });
  const earlier = await post("/api/sessions", { sectionId: section.id });
  assert.ok((await page.request.put(`${base}/api/sessions/${earlier.id}/title`, { headers, data: { previous: earlier.title, title: "이전 기록" } })).ok());
  const archived = await post("/api/sessions", { sectionId: section.id });
  assert.ok((await page.request.put(`${base}/api/sessions/${archived.id}/archive`, { headers, data: { archived: true } })).ok());
  await page.evaluate(id => {
    sessionStorage.setItem("ags-session", id);
    sessionStorage.setItem(`ags-panel:${id}`, "review");
  }, session.id);
  await page.reload();
  const draft = page.getByRole("textbox", { name: "메시지", exact: true });
  await draft.fill("파일 확인 후 이어 쓸 질문");
  const shortcut = page.getByRole("button", { name: "전시 / 기획 / 자료 파일 열기", exact: true });
  const panel = page.getByRole("dialog", { name: "프로젝트 · 파일", exact: true });
  const fileTab = panel.getByRole("button", { name: "프로젝트 파일", exact: true });
  const crumb = panel.locator(".project-breadcrumb");
  const list = page.getByRole("button", {name:"전시 / 기획 / 자료 섹션 관리", exact:true});
  const choices = page.getByRole("dialog", {name:"전시 / 기획 / 자료 섹션 대화", exact:true});
  async function openOther() {
    const name = "도록 / 자료";
    await page.getByRole("button", {name:name + " 섹션 관리", exact:true}).click();
    await page.getByRole("dialog", {name:name + " 섹션 대화", exact:true}).getByRole("button", {name:"섹션 파일 열기"}).click();
    await crumb.getByText("도록", {exact:true}).waitFor();
    assert.equal(await crumb.getAttribute("data-section"), otherSection.id);
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 850 });
    await shortcut.focus();
    await shortcut.press("Enter");
    await panel.and(page.locator(width === 1440 ? ":not(:modal)" : ":modal")).waitFor();
    await fileTab.and(page.locator(":focus")).waitFor();
    await panel.getByRole("button", { name: "전시.md", exact: true }).click();
    await panel.getByText("소속 프로젝트의 원문", { exact: true }).first().waitFor();
    assert.equal(await crumb.getAttribute("data-project"), owner.id);
    assert.equal(await crumb.getAttribute("data-section"), section.id);
    if (width === 1440) {
      await openOther();
      const records = page.getByRole("dialog", {name:"기록", exact:true});
      const opener = panel.getByRole("button", {name:"프로젝트 활동 보기"});
      const logRequests = [];
      const trackLogs = req => { if (new URL(req.url()).pathname.startsWith("/api/call-logs")) logRequests.push(req.url()); };
      page.on("request", trackLogs);
      await opener.click();
      assert.equal(await records.getByLabel("프로젝트 선택").inputValue(), other.id);
      await page.setViewportSize({width:390, height:850});
      await records.getByRole("button", {name:"파일로 돌아가기"}).click();
      await panel.and(page.locator(":modal")).waitFor();
      await opener.and(page.locator(":focus")).waitFor();
      assert.equal(await crumb.getAttribute("data-project"), other.id);
      assert.deepEqual(logRequests, []);
      page.off("request", trackLogs);
      await page.setViewportSize({width, height:850});
      await panel.and(page.locator(":not(:modal)")).waitFor();
      await shortcut.click();
      await fileTab.and(page.locator(":focus")).waitFor();
      assert.equal(await panel.evaluate(el => el.matches(":modal")), false);
      assert.equal(await crumb.getAttribute("data-project"), owner.id);
      assert.equal(await crumb.getAttribute("data-section"), section.id);
      await panel.getByRole("button", { name: "전시.md", exact: true }).waitFor();
    }
    await page.keyboard.press("Escape");
    await shortcut.and(page.locator(":focus")).waitFor();
    await reachSidebar(page);
    await list.press("Enter");
    await choices.getByRole("button", {name:"이전 기록"}).waitFor();
    assert.equal(await choices.getByRole("listitem").count(), 2);
    const bounds = await choices.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
    await page.keyboard.press("Escape");
    await list.and(page.locator(":focus")).waitFor();
    if (width === 390) await closeSidebar(page);
    assert.equal(await draft.inputValue(), "파일 확인 후 이어 쓸 질문");
    await page.getByRole("button", { name: "작업 패널 프로젝트 파일", exact: true }).waitFor();
  }
  await page.setViewportSize({ width: 1440, height: 850 });
  await shortcut.click();
  await openOther();
  const nav = page.getByRole("navigation", { name: "대화 목록" });
  await nav.getByRole("button", { name: "이전 기록", exact: true }).click();
  await page.waitForFunction(id => sessionStorage.getItem("ags-session") === id, earlier.id);
  await panel.getByRole("button", { name: "전시.md", exact: true }).waitFor();
  assert.equal(await crumb.getAttribute("data-project"), owner.id);
  assert.equal(await crumb.getAttribute("data-section"), section.id);
  await nav.getByRole("button", { name: session.title, exact: true }).click();
  assert.equal(await draft.inputValue(), "파일 확인 후 이어 쓸 질문");
  await panel.getByRole("button", { name: panelCloseName }).click();

  await page.setViewportSize({ width: 390, height: 850 });
  await openSidebar(page);
  await list.click();
  await choices.getByRole("button", {name:"이전 기록"}).click();
  await panel.waitFor({ state: "hidden" });
  await page.waitForFunction(id => sessionStorage.getItem("ags-session") === id, earlier.id);
  await openSidebar(page);
  await page.getByRole("button", { name: "＋ 새 대화" }).click();
  await openSidebar(page);
  await page.getByRole("navigation", { name: "대화 목록" }).locator('[aria-current="page"]').waitFor();
  await shortcut.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".conversation:visible header .section-shortcut").count(), 0);
  assert.deepEqual(pageErrors, []);
});

test("작업 패널은 대화마다 마지막 탭을 기억하고 다시 열 때만 복원한다", async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:`Bearer ${token}`};
  const create = async message => {
    const response = await page.request.post(base+"/api/sessions",{headers});
    assert.ok(response.ok());
    const {id} = await response.json();
    assert.ok((await page.request.post(base+`/api/sessions/${id}/chat`,{headers,data:{message}})).ok());
    return id;
  };
  const emptyToggle = page.locator(".empty header").getByRole("button",{name:"작업 패널 프로젝트 파일"});
  await emptyToggle.click();
  await page.getByRole("dialog",{name:"프로젝트 · 파일"}).waitFor();
  await page.keyboard.press("F8");
  await emptyToggle.and(page.locator(":focus")).waitFor();
  const first = await create("첫 자료 검토");
  await create("둘째 지식 탐색");
  await page.reload();
  const nav = page.getByRole("navigation",{name:"대화 목록"});
  const choose = name => nav.getByRole("button",{name,exact:true}).click();
  const launcher = label => page.getByRole("button",{name:"작업 패널 "+label,exact:true});
  const panel = name => page.getByRole("dialog",{name,exact:true});
  await choose("첫 자료 검토");
  const tasks = page.getByRole("button",{name:"섹션 설정",exact:true});
  const choices = panel("섹션 설정");
  const messages = page.locator(".conversation:visible .messages");
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("검토 후 이어 쓸 초안");
  const submissions = [];
  page.on("request", request => {
    if (request.method() === "POST" && /\/(chat|review|checkpoint)$/.test(request.url())) submissions.push(request.url());
  });
  for (const width of [375,1440]) {
    await page.setViewportSize({width,height:850});
    const headerToggle = page.locator(".conversation:visible > header").getByRole("button",{name:"작업 패널 프로젝트 파일"});
    const boundsToggle = await headerToggle.boundingBox();
    assert.ok(boundsToggle && boundsToggle.width >= 44 && boundsToggle.height >= 44 && boundsToggle.x + boundsToggle.width <= width);
    assert.match(await headerToggle.getAttribute("title"),/F8/);
    assert.equal(await page.locator("aside [aria-keyshortcuts='F8']").count(),0);
    await draft.focus();
    await draft.evaluate(el => el.setSelectionRange(3, 3));
    await page.keyboard.press("F8");
    await panel("프로젝트 · 파일").and(page.locator(width === 375 ? ":modal" : ":not(:modal)")).waitFor();
    await page.keyboard.press("F8");
    await draft.and(page.locator(":focus")).waitFor();
    assert.equal(await draft.evaluate(el => el.selectionStart), 3);
    const before = await messages.boundingBox();
    await tasks.focus();
    await tasks.press("Enter");
    await choices.getByRole("button",{name:"독립 검토",exact:true}).waitFor();
    await page.keyboard.press("F8");
    assert.ok(await choices.isVisible());
    assert.equal(await launcher("프로젝트 파일").getAttribute("aria-expanded"), "false");
    assert.equal(await choices.getByRole("button",{name:"구간 요약"}).count(),0);
    const bounds = await choices.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    assert.equal((await messages.boundingBox()).height,before.height);
    await page.keyboard.press("Escape");
    await tasks.and(page.locator(":focus")).waitFor();
    await choices.waitFor({state:"hidden"});
  }
  // Move to the next control as soon as the wide panel closes, before the next paint.
  await draft.focus();
  await page.keyboard.press("F8");
  const widePanel = panel("프로젝트 · 파일");
  await widePanel.waitFor();
  const panelElement = await widePanel.elementHandle();
  await tasks.evaluate((button, dialog) => {
    const observer = new MutationObserver(() => {
      if (dialog.open) return;
      observer.disconnect();
      button.focus();
    });
    observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
  }, panelElement);
  await page.keyboard.press("F8");
  await widePanel.waitFor({state:"hidden"});
  assert.ok(await tasks.evaluate(async button => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return document.activeElement === button;
  }), "패널이 닫힌 직후 이동한 대화 작업 버튼에 포커스 유지");
  await page.keyboard.press("Enter");
  await choices.waitFor();
  await page.keyboard.press("Escape");
  await openConversationTask(page,"독립 검토");
  await panel("독립 검토").getByRole("button",{name:"프로젝트 파일"}).click();
  await panel("프로젝트 · 파일").getByRole("button",{name:panelCloseName}).click();
  await tasks.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"검토 후 이어 쓸 초안");
  assert.deepEqual(submissions,[]);
  await openConversationTask(page,"독립 검토");
  await choose("둘째 지식 탐색");
  assert.equal(await page.getByRole("dialog").count(),0);
  await launcher("프로젝트 파일").click();
  await panel("프로젝트 · 파일").getByRole("button",{name:"지식 안내도"}).click();
  await panel("지식 안내도").getByRole("button",{name:panelCloseName}).click();
  await choose("첫 자료 검토");
  await draft.press("F8");
  await panel("독립 검토").waitFor();
  await launcher("독립 검토").click();
  assert.equal(await launcher("독립 검토").getAttribute("aria-expanded"),"false");
  await choose("둘째 지식 탐색");
  await page.setViewportSize({width:390,height:820});
  await page.reload();
  await launcher("지식 안내도").waitFor();
  assert.equal(await page.getByRole("dialog").count(),0);
  await launcher("지식 안내도").click();
  await panel("지식 안내도").and(page.locator(":modal")).waitFor();
  await page.keyboard.press("Escape");
  await launcher("지식 안내도").and(page.locator(":focus")).waitFor();
  await openSidebar(page);
  await page.getByRole("button", {name:"설정", exact:true}).click();
  await page.keyboard.press("F8");
  await page.getByRole("button", {name:"설정 닫기"}).click();
  await closeSidebar(page);
  assert.equal(await launcher("지식 안내도").getAttribute("aria-expanded"), "false");
  // A previously available optional page cannot be reopened after its prerequisite disappears.
  for (const saved of ["checkpoint","handoff","unknown"]) {
    await page.evaluate(({id,saved}) => sessionStorage.setItem("ags-panel:"+id,saved),{id:first,saved});
    await openSidebar(page);
    await choose("첫 자료 검토");
    await launcher("프로젝트 파일").click();
    await panel("프로젝트 · 파일").waitFor();
    await page.keyboard.press("Escape");
    await openSidebar(page);
    await choose("둘째 지식 탐색");
  }
  assert.deepEqual(pageErrors,[]);
});

test("인수인계 노트의 답변·구간 요약 원문을 확인하고 선택 항목만 새 대화와 독립 검토에 보낸다", {timeout:60_000}, async t => {
  const {page,base,token,pageErrors,stop,start} = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(),"ags-handoff-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const headers = {authorization:`Bearer ${token}`};
  const request = (method,path,data) => page.request.fetch(base+path,{method,headers,data});
  async function api(method,path,data) {
    const response = await request(method,path,data);
    assert.ok(response.ok(),path+" "+response.status());
    return response.json();
  }
  const project = await api("POST","/api/projects",{name:"인수인계"});
  const section = (await api("GET","/api/projects")).sections.find(s=>s.projectId===project.id);
  await api("PUT",`/api/projects/${project.id}/root`,{previous:null,path:folder,writable:true});
  const session = await api("POST","/api/sessions",{sectionId:section.id});
  const path = "/api/sessions/"+session.id;
  const route = path+"/handoff";
  assert.equal((await request("GET",route)).status(),403);
  await (await request("POST",path+"/chat",{message:"합성 원문 기록"})).text();
  const checkpoint = await api("POST",path+"/checkpoint",{action:"draft",provider:"mock",model:""});
  await api("POST",path+"/checkpoint",{...checkpoint,action:"save",approved:true,summary:"요약 출처 내용"});
  await api("PUT","/api/settings/collaboration",{enabled:true});
  await page.reload();
  const btn = name => page.getByRole("button",{name,exact:true});
  const launcher = page.getByRole("button",{name:/^작업 패널 /});
  await launcher.click();
  assert.equal(await btn("인수인계 노트").count(),0);
  await page.keyboard.press("Escape");
  await btn("설정").click(); await btn("기능·확장").click();
  await btn("작업 인수인계 노트 권한 확인하고 켜기").click();
  await btn("작업 인수인계 노트 끄기").waitFor(); await btn("설정 닫기").click();
  await launcher.click();
  await btn("인수인계 노트").click();
  const panel = page.getByRole("dialog",{name:"작업 인수인계 노트",exact:true});
  assert.equal(await panel.evaluate(el => el.matches(":modal")),false);
  await panel.getByRole("button",{name:"노트 편집"}).click();
  const dialog = page.getByRole("dialog",{name:"인수인계 노트 편집",exact:true});
  const add = dialog.getByRole("button",{name:"노트에 항목 추가"});
  await add.click();
  await dialog.getByRole("textbox",{name:"내용",exact:true}).nth(0).fill("결정 A");
  await btn("답변 원문 열기").click();
  await page.getByRole("dialog",{name:"답변 원문",exact:true}).getByText(/합성 원문 기록/).waitFor();
  await btn("답변 원문 닫기").click();
  await dialog.getByLabel("자료 종류").selectOption("summary");
  await dialog.getByLabel("추가할 분류").selectOption("근거");
  await add.click();
  await dialog.getByRole("textbox",{name:"내용",exact:true}).nth(1).fill("근거 B");
  await btn("요약의 원본 대화 열기").click();
  await page.getByRole("dialog",{name:"요약의 원본 대화"}).getByText("합성 원문 기록",{exact:true}).waitFor();
  await btn("요약의 원본 대화 닫기").click();
  await dialog.getByLabel("추가할 분류").selectOption("남은 일");
  await add.click();
  await dialog.getByRole("textbox",{name:"내용",exact:true}).nth(2).fill("비공개 C\n".repeat(32).trim());
  await btn("노트 저장").click(); await dialog.getByText("노트를 저장했습니다.").waitFor();
  const note = await api("GET",route);
  assert.equal(note.items.length,3);
  assert.equal((await request("PUT",route,{...note,revision:0})).status(),409);
  await stop(); await start(new URL(base).port);
  await page.reload();
  await page.getByRole("button",{name:"작업 패널 인수인계 노트"}).click();
  await panel.getByLabel("전달할 항목 2").check();
  async function checkNoteScroll() {
    const tabs = panel.getByRole("group",{name:"작업 패널 전환"});
    const before = await tabs.boundingBox();
    const transfer = panel.getByRole("button",{name:"새 대화 초안으로"});
    await transfer.scrollIntoViewIfNeeded();
    const after = await tabs.boundingBox();
    assert.ok(before && after && before.y === after.y && after.y >= 0);
    assert.ok(await panel.getByRole("region",{name:"인수인계 항목"}).evaluate(el => el.scrollTop > 0));
    assert.equal(await panel.evaluate(el => el.scrollTop),0);
    const button = await transfer.boundingBox();
    assert.ok(button && button.y + button.height <= page.viewportSize().height + 1);
  }
  await checkNoteScroll();
  await btn("넓게 보기").click();
  await panel.and(page.locator(":modal")).waitFor();
  await panel.getByRole("button",{name:"프로젝트 파일"}).click();
  const widePanel = name => page.getByRole("dialog",{name,exact:true}).and(page.locator(":modal"));
  await widePanel("프로젝트 · 파일").getByRole("button",{name:"첨부 자료",exact:true}).click();
  await widePanel("첨부 자료").getByRole("button",{name:"구간 요약",exact:true}).click();
  await widePanel("구간 요약").getByRole("button",{name:"인수인계 노트",exact:true}).click();
  await btn("대화와 나란히 보기").click();
  await panel.and(page.locator(":not(:modal)")).waitFor();
  assert.ok(await panel.getByLabel("전달할 항목 2").isChecked());
  await panel.getByRole("button",{name:"답변 원문 열기"}).click();
  await page.setViewportSize({width:390,height:820});
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector("dialog[aria-label='작업 인수인계 노트']")?.matches(":modal"));
  assert.equal(await btn("넓게 보기").count(),0);
  await checkNoteScroll();
  await page.setViewportSize({width:1280,height:800});
  await page.waitForFunction(() => document.querySelector("dialog[aria-label='작업 인수인계 노트']")?.matches("[open]:not(:modal)"));
  assert.ok(await panel.getByLabel("전달할 항목 2").isChecked());
  await panel.getByRole("button",{name:"노트 편집"}).click();
  await dialog.getByRole("textbox",{name:"내용",exact:true}).first().fill("저장하지 않은 수정");
  page.once("dialog", prompt => prompt.dismiss());
  await btn("인수인계 노트 편집 닫기").click();
  assert.equal(await dialog.getByRole("textbox",{name:"내용",exact:true}).first().inputValue(),"저장하지 않은 수정");
  page.once("dialog", prompt => prompt.accept());
  await btn("인수인계 노트 편집 닫기").click();
  await panel.getByText("결정 A",{exact:true}).waitFor();
  await btn("독립 검토 초안으로").click();
  const review = page.getByRole("dialog",{name:"독립 검토",exact:true});
  assert.equal(await review.getByLabel("검토 모델에 보낼 내용").inputValue(),"근거\n- 근거 B");
  assert.equal((await api("GET",path+"/review/history")).length,0);
  await review.getByRole("button",{name:"승인하고 검토 요청"}).click();
  await review.getByLabel("반영할 검토 내용").waitFor();
  assert.equal((await api("GET",path+"/review")).message,"근거\n- 근거 B");
  await btn(panelCloseName).click();
  await launcher.click();
  await review.getByRole("button",{name:"인수인계 노트",exact:true}).click();
  await page.setViewportSize({width:390,height:820});
  await page.waitForFunction(() => document.querySelector("dialog[aria-label='작업 인수인계 노트']")?.matches(":modal"));
  assert.equal(await panel.getByLabel("전달할 항목 2").isChecked(),false);
  await panel.getByLabel("전달할 항목 1").check();
  await btn("새 대화 초안으로").click();
  await panel.waitFor({state:"hidden"});
  const input = page.getByRole("textbox",{name:"메시지",exact:true});
  assert.equal(await input.inputValue(),"결정\n- 결정 A");
  const next = await page.evaluate(()=>sessionStorage.getItem("ags-session"));
  assert.notEqual(next,session.id);
  assert.equal((await api("GET","/api/sessions/"+next)).turns.length,0);
  await btn("전송 ↑").click();
  await page.locator("article .reply").filter({hasText:"결정 A"}).waitFor();
  assert.equal((await api("GET","/api/sessions/"+next)).turns[0].message,"결정\n- 결정 A");
  await writeFile(join(folder,checkpoint.path),"교체한 파일");
  assert.equal((await request("POST",route+"/transfer",{revision:note.revision,ids:[note.items[1].id]})).status(),409);
  assert.deepEqual(await api("POST",route+"/transfer",{revision:note.revision,ids:[note.items[0].id]}),{text:"결정\n- 결정 A"});
  assert.equal((await request("POST",route+"/transfer",{revision:note.revision,ids:[]})).status(),400);
  const edited = await api("PUT",route,{...note,items:note.items.map((item,i)=>i ? item : {...item,text:"수정한 결정"})});
  assert.equal(edited.revision,note.revision+1);
  await api("PUT","/api/settings/extensions/handoff",{enabled:false});
  assert.equal((await request("POST",route+"/transfer",{revision:edited.revision,ids:[edited.items[0].id]})).status(),403);
  await page.reload();
  await openSidebar(page);
  await page.getByRole("navigation",{name:"대화 목록"}).getByRole("button",{name:"합성 원문 기록",exact:true}).click();
  await page.getByRole("button",{name:"작업 패널 프로젝트 파일",exact:true}).click();
  assert.equal(await btn("인수인계 노트").count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("순차 처리 파일을 열면 실행 순서와 비용 범위를 확인하고 등록 없이 닫을 수 있다", async t => {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  const button = name => page.getByRole("button", {name, exact:true});
  await button("첫 대화 시작").click();
  await button("설정").click();
  await button("기능·확장").click();
  const file = resolve("examples/extensions/review-workflow.ags.json");
  await page.getByLabel(/^플러그인 파일/).setInputFiles(file);
  await page.getByText("실행 계획 · 2단계 · 최대 60초").waitFor();
  const preview = page.getByRole("group", {name:"등록 전 권한 미리보기"});
  assert.deepEqual(await preview.getByRole("listitem").allTextContents(), [
    "앞뒤 공백 정리 · 입력은 직접 입력한 문구", "등록 모델 호출 · 입력은 이전 단계의 결과지시문 · 문구에서 확인할 점을 짚어 주세요.",
  ]);
  await preview.getByText(/외부 모델 최대 1회 호출/).waitFor();
  assert.equal(await button("확인하고 꺼진 상태로 등록").count(), 1);
  const headers = {authorization:"Bearer " + token};
  const source = await readFile(file, "utf8");
  const response = await page.request.post(base + "/api/settings/plugins/preview", {headers, data:{source}});
  assert.ok(response.ok());
  const {digest} = await response.json();
  const install = await page.request.post(base + "/api/settings/plugins", {headers, data:{source, digest, reviewed:false}});
  assert.equal(install.status(), 409);
  await button("등록 취소").click();
  assert.equal(await preview.count(), 0);
  const list = await page.request.get(base + "/api/settings/extensions", {headers});
  assert.equal((await list.json()).some(item => item.id === "user-review-workflow"), false);
  assert.deepEqual(pageErrors, []);
});

test("작업 목록에서 승인 대기 단계를 열고 다른 대화의 초안을 보존한다", {timeout:60_000}, async t => {
  const {page, token, base, pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization: `Bearer ${token}`};
  const api = (method, path, data) => page.request.fetch(base + path, {method, headers, data});
  const pkg = JSON.parse(await readFile(resolve("examples/extensions/review-workflow.ags.json"), "utf8"));
  pkg.workflow.steps.push({id:"final",kind:"model-call",input:"review",instruction:"최종 확인"});
  const source = JSON.stringify(pkg);
  const {digest} = await (await api("POST", "/api/settings/plugins/preview", {source})).json();
  assert.ok((await api("POST", "/api/settings/plugins", {source,digest,reviewed:true})).ok());
  const catalog = await (await api("PUT", "/api/settings/extensions/" + pkg.id, {enabled:true,approved:true,digest})).json();
  const path = catalog.find(item => item.id === pkg.id).workflowPath;
  const button = name => page.getByRole("button", {name, exact:true});
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await button("첫 대화 시작").click();
  await draft.fill("처음 대화의 초안");
  const first = await (await api("POST", path + "/start", {approved:true, input:"첫 단계 원문",target:{provider:"mock",model:""}})).json();
  await button("＋ 새 대화").click();
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some(el => el.getClientRects().length && el.value === ""));
  await draft.fill("다른 대화에서 쓰던 초안");
  await page.setViewportSize({width:390, height:844});
  const list = page.getByRole("dialog", {name:"작업 목록"});
  const row = step => list.getByRole("button", {name: new RegExp("문구 검토 순서.*" + step)});
  const sent = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/invoke")) sent.push(request.postDataJSON());
  });
  const items = async () => (await api("GET", "/api/tasks/approvals")).json();
  assert.deepEqual(await items(), [{title:pkg.name,workflowPath:path,runId:first.id,stepId:"review",index:1,stepCount:3}]);
  const badge = button("작업 목록").locator(".task-count");
  await openSidebar(page);
  await badge.filter({hasText:/^1$/}).waitFor();
  await button("작업 목록").click();
  await row("review").click();
  const actual = list.getByRole("region", {name:"실행 상태"});
  await actual.getByText(/전송 대상.*Mock/i).waitFor();
  assert.match(await actual.locator("pre").innerText(), /첫 단계 원문/);
  assert.deepEqual(sent, []);
  // Another tab approves this exact step while its original detail is still open.
  assert.ok((await api("POST", path + "/invoke", {approved:true,run:first.id,step:"review"})).ok());
  await list.getByText("이 단계는 더 이상 승인 대기 중이 아닙니다.").waitFor();
  assert.equal(await list.getByRole("button", {name:"이 문구로 한 번 호출"}).count(), 0);
  await button("작업 목록으로").click();
  await row("final").waitFor();
  await page.reload();
  await openSidebar(page);
  await button("작업 목록").click();
  await row("final").waitFor();
  assert.equal(await list.getByRole("listitem").count(), 1);
  assert.ok(await row("final").evaluate(el => el.getBoundingClientRect().height >= 44));
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  await row("final").click();
  await actual.getByText(/전송 승인 대기 · 3 \/ 3단계/).waitFor();
  assert.match(await actual.locator("pre").innerText(), /^최종 확인/);
  await actual.getByRole("button", {name:"이 문구로 한 번 호출"}).click();
  await list.getByText("승인 대기 중인 작업이 없습니다.").waitFor();
  assert.deepEqual(sent, [{approved:true,run:first.id,step:"final"}]);
  assert.deepEqual(await items(), []);
  await button("작업 목록 닫기").click();
  await button("작업 목록").and(page.locator(":focus")).waitFor();
  await badge.waitFor({state:"detached"});
  assert.ok(await button("작업 목록").isEnabled());
  await closeSidebar(page);
  assert.equal(await draft.inputValue(), "다른 대화에서 쓰던 초안");
  await page.reload();
  await openSidebar(page);
  await button("작업 목록").click();
  await list.getByText("승인 대기 중인 작업이 없습니다.").waitFor();
  await page.keyboard.press("Escape");
  await closeSidebar(page);
  assert.equal(await draft.inputValue(), "다른 대화에서 쓰던 초안");
  const chats = page.getByRole("navigation", {name:"대화 목록"});
  await openSidebar(page);
  await chats.locator(".session-link:not([aria-current])").first().click();
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some(el => el.getClientRects().length && el.value === "처음 대화의 초안"));
  assert.deepEqual(pageErrors, []);
});

test("순차 처리에서 실제 단계 입력을 승인하고 호출 중 중단하면 후속 전송과 초안 변경이 없다", {timeout:60_000}, async t => {
  const calls = [];
  let mode = "answer";
  const held = Promise.withResolvers();
  const fixture = createServer(async (req,res) => {
    if (req.method === "GET" && req.url === "/openai/v1/models") {
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:[{id:"fixture-a"}]}));
      return;
    }
    assert.equal(req.method,"POST");
    assert.equal(req.url,"/openai/v1/chat/completions");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls.push(JSON.parse(raw).messages.at(-1).content);
    if (mode === "hold") { res.writeHead(200, {"content-type":"text/event-stream"}); res.flushHeaders(); held.resolve(); return; }
    if (mode === "fail") { res.writeHead(503).end(); return; }
    const event = {choices:[{delta:{content:"검토 결과"},finish_reason:"stop"}]};
    res.writeHead(200, {"content-type":"text/event-stream"}).end("data: "+JSON.stringify(event)+"\n\ndata: [DONE]\n\n");
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(() => { fixture.closeAllConnections(); fixture.close(); });
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:"Bearer "+token};
  const api = (method,path,data) => page.request.fetch(base+path,{method,headers,data});
  assert.ok((await api("PUT","/api/settings/connections/openai",{revision:0,defaultModel:"fixture-a",key:"fixture-only",baseUrl:""})).ok());
  assert.ok((await api("PUT","/api/settings/call-logs",{enabled:true})).ok());
  const button = name => page.getByRole("button",{name,exact:true});
  await button("첫 대화 시작").click();
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("보존할 초안");
  await button("설정").click(); await button("기능·확장").click();
  const pkg = JSON.parse(await readFile(resolve("examples/extensions/review-workflow.ags.json"), "utf8"));
  pkg.workflow.steps.push({id:"final",kind:"model-call",input:"review",instruction:"다시 확인"});
  await page.getByLabel(/^플러그인 파일/).setInputFiles({name:"review.ags.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(pkg))});
  await button("확인하고 꺼진 상태로 등록").click();
  await button("문구 검토 순서 권한 확인하고 켜기").click();
  await button("사용자 · 문구 검토 순서").click();
  const path = (await (await api("GET","/api/settings/extensions")).json()).find(i => i.id === pkg.id).workflowPath;
  await page.getByLabel("실행 입력").fill("  내 문구  ");
  await page.getByLabel("실행 모델").selectOption({label:"OpenAI · fixture-a"});
  const start = button("계획 확인하고 시작"), invoke = button("이 문구로 한 번 호출");
  await start.click();
  const region = page.getByRole("region",{name:"실행 상태"});
  const expected = "문구에서 확인할 점을 짚어 주세요.\n\n내 문구";
  await region.getByText("이번에 보낼 문구").waitFor();
  assert.equal(await region.locator("pre").textContent(),expected);
  assert.deepEqual(calls,[]);
  const {run} = await (await api("GET",path)).json();
  const approval = {approved:true,run:run.id,step:"review"};
  assert.equal((await api("POST",path+"/invoke",{...approval,approved:false})).status(),400);
  await invoke.click();
  await region.getByText("다시 확인 검토 결과",{exact:true}).waitFor();
  assert.deepEqual(calls,[expected]);
  assert.equal((await api("POST",path+"/invoke",approval)).status(),409);
  await invoke.click();
  await region.getByText("처리 결과").waitFor();
  assert.deepEqual(calls,[expected,"다시 확인\n\n검토 결과"]);
  mode = "hold";
  await start.click(); await invoke.click();
  await region.getByText(/모델 응답 대기/).waitFor();
  await held.promise;
  await button("실행 중단").click();
  await region.getByText(/중단됨/).waitFor();
  const stopped = (await (await api("GET",path)).json()).run.id;
  assert.equal((await api("POST",path+"/invoke",{approved:true,run:stopped,step:"final"})).status(),409);
  mode = "answer";
  await start.click(); await invoke.click();
  await region.getByText("다시 확인 검토 결과",{exact:true}).waitFor();
  mode = "fail";
  await invoke.click();
  await region.getByRole("alert").waitFor();
  const failed = (await (await api("GET",path)).json()).run;
  const retry = {approved:true,run:failed.id,step:"final"};
  assert.equal((await api("POST",path+"/resume",{...retry,approved:false})).status(),400);
  assert.equal((await api("POST",path+"/resume",{...retry,step:"review"})).status(),409);
  await button("설정 닫기").click();
  assert.equal(await draft.inputValue(),"보존할 초안");
  await button("설정").click(); await button("사용자 · 문구 검토 순서").click();
  await region.getByText("다시 보낼 문구").waitFor();
  const finalText = "다시 확인\n\n검토 결과";
  assert.equal(await region.locator("pre").textContent(),finalText);
  assert.deepEqual(calls,[expected,finalText,expected,expected,finalText]);
  mode = "answer";
  await button("이 문구로 실패 단계 다시 호출").click();
  await region.getByText("처리 결과").waitFor();
  assert.equal((await api("POST",path+"/resume",retry)).status(),409);
  assert.deepEqual(calls,[expected,finalText,expected,expected,finalText,finalText]);
  const logs = await (await api("GET","/api/call-logs/export")).json();
  assert.deepEqual(logs.filter(log => log.kind === "workflow").map(log => log.status).sort(),["cancelled","completed","completed","completed","completed","failed"]);
  await page.getByLabel("실행 입력").fill("작업 목록에서 복구할 실행");
  await page.getByLabel("실행 모델").selectOption({label:"OpenAI · fixture-a"});
  await start.click(); await invoke.click();
  await region.getByText("다시 확인 검토 결과",{exact:true}).waitFor();
  mode = "fail";
  await invoke.click(); await region.getByRole("alert").waitFor();
  await button("설정 닫기").click();
  const beforeRecovery = [...calls];
  const recoveries = async () => (await (await api("GET","/api/tasks")).json()).recoveries;
  const [item] = await recoveries();
  assert.equal(item.status,"failed");
  assert.equal(item.stepId,"final");
  await page.setViewportSize({width:390,height:844});
  await openSidebar(page);
  await button("작업 목록").getByText("1",{exact:true}).waitFor();
  await button("작업 목록").click();
  const list = page.getByRole("dialog",{name:"작업 목록"});
  const openFailure = list.getByRole("button",{name:/문구 검토 순서.*실패.*3 \/ 3단계.*final/});
  await openFailure.click();
  const detail = list.getByRole("region",{name:"실행 상세"});
  assert.equal(await detail.locator("pre").textContent(),finalText);
  await detail.getByText(/전송 대상.*fixture-a/).waitFor();
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button("작업 목록으로").click(); await openFailure.click();
  await button("이 단계의 승인 화면 복원").click();
  await region.getByText("이번에 보낼 문구").waitFor();
  assert.equal(await region.locator("pre").textContent(),finalText);
  assert.deepEqual(await recoveries(),[]);
  assert.equal((await api("POST",path+"/restore",{approved:true,run:item.runId})).status(),409);
  assert.deepEqual(calls,beforeRecovery);
  mode = "answer";
  await invoke.click();
  await list.getByText("복구할 단계가 없습니다.").waitFor();
  await t.waitFor(async () => assert.equal((await (await api("GET",path)).json()).run?.status,"completed"));
  assert.deepEqual(calls,[...beforeRecovery,finalText]);
  await button("작업 목록 닫기").click();
  await closeSidebar(page);
  assert.equal(await draft.inputValue(),"보존할 초안");
  assert.deepEqual(pageErrors,[]);
});

test("서버 재시작 후 승인 대기·전송 중 실행을 구분하고 이력에서 다시 승인한다", {timeout:60_000}, async t => {
  const inputs = [];
  const held = Promise.withResolvers();
  const fixture = createServer(async (req,res) => {
    if (req.method === "GET") {
      res.writeHead(200,{"content-type":"application/json"}).end('{"data":[{"id":"fixture-a"}]}');
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    inputs.push(JSON.parse(raw).messages.at(-1).content);
    if (inputs.length === 2) {
      res.writeHead(200,{"content-type":"text/event-stream"}); res.flushHeaders(); held.resolve(); return;
    }
    const event = {choices:[{delta:{content:inputs.length === 1 ? "첫 결과" : "최종 결과"},finish_reason:"stop"}]};
    res.writeHead(200,{"content-type":"text/event-stream"}).end("data: "+JSON.stringify(event)+"\n\ndata: [DONE]\n\n");
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(() => { fixture.closeAllConnections(); fixture.close(); });
  const {page,base,token,start,stop,pageErrors} = await openBrowserWorkspace(t,fixture.address().port,"",true);
  const headers = {authorization:"Bearer "+token};
  const api = (method,path,data) => page.request.fetch(base+path,{method,headers,data});
  const button = name => page.getByRole("button",{name,exact:true});
  const pkg = JSON.parse(await readFile(resolve("examples/extensions/review-workflow.ags.json"),"utf8"));
  pkg.workflow.steps.push({id:"last",kind:"model-call",input:"review",instruction:"마무리"});
  const source = JSON.stringify(pkg);
  const {digest} = await (await api("POST","/api/settings/plugins/preview",{source})).json();
  assert.ok((await api("POST","/api/settings/plugins",{source,digest,reviewed:true})).ok());
  assert.ok((await api("PUT","/api/settings/extensions/"+pkg.id,{enabled:true,approved:true,digest})).ok());
  const getPath = async () => (await (await api("GET","/api/settings/extensions")).json()).find(row => row.id === pkg.id).workflowPath;
  let path = await getPath();
  const first = await (await api("POST",path+"/start",{approved:true,input:"본문",target:{provider:"openai",model:"fixture-a"}})).json();
  assert.ok((await api("POST",path+"/invoke",{approved:true,run:first.id,step:"review"})).ok());
  async function waitForSavedStep(id,status,index) {
    await t.waitFor(async () => {
      const {run} = await (await api("GET",path + "/history/" + id)).json();
      assert.deepEqual([run.status,run.index],[status,index]);
    });
  }
  await waitForSavedStep(first.id,"awaiting",2);
  await button("첫 대화 시작").click();
  async function reboot(signal) {
    await stop(signal); await start(Number(new URL(base).port)); await page.reload();
    assert.deepEqual(await (await api("GET","/api/tasks/approvals")).json(), []);
    assert.equal((await api("GET",path)).status(),403);
    path = await getPath();
    assert.equal((await (await api("GET",path)).json()).run,null);
  }
  async function openHistory() {
    await button("설정").click(); await button("사용자 · 문구 검토 순서").click(); await button("실행 이력 열기").click();
  }
  const history = page.getByRole("region",{name:"실행 상세"});
  const active = page.getByRole("region",{name:"실행 상태"});
  const restore = button("이 단계의 승인 화면 복원");
  const last = "마무리\n\n첫 결과";
  await reboot("SIGTERM");
  const recoveries = async () => (await (await api("GET","/api/tasks")).json()).recoveries;
  assert.deepEqual((await recoveries()).map(row => [row.runId,row.status]),[[first.id,"paused"]]);
  await openHistory();
  await page.getByLabel("저장된 실행").selectOption(first.id);
  await history.getByRole("heading",{name:/승인 전 서버 종료/}).waitFor();
  assert.equal(await history.locator("pre").textContent(),last);
  await restore.click(); await active.getByText("이번에 보낼 문구").waitFor();
  assert.equal(inputs.length,1);
  const second = (await (await api("GET",path)).json()).run;
  assert.notEqual(second.id,first.id);
  assert.equal((await api("POST",path+"/restore",{approved:true,run:first.id})).status(),409);
  await button("이 문구로 한 번 호출").click(); await held.promise;
  await reboot("SIGKILL");
  assert.deepEqual((await recoveries()).map(row => [row.runId,row.status]),[[second.id,"interrupted"]]);
  await button("작업 목록").click();
  await page.getByRole("button",{name:/문구 검토 순서.*전송 결과 미확인.*last/}).click();
  await history.getByText(/공급자에서 이전 요청을 처리했을 수 있습니다/).waitFor();
  await restore.click(); await active.getByText("이번에 보낼 문구").waitFor();
  assert.equal(await active.locator("pre").textContent(),last);
  assert.equal(inputs.length,2);
  const final = (await (await api("GET",path)).json()).run.id;
  await button("이 문구로 한 번 호출").click(); await waitForSavedStep(final,"completed",3);
  await reboot("SIGTERM");
  assert.deepEqual(await recoveries(),[]);
  await openHistory();
  await page.getByLabel("저장된 실행").selectOption(final);
  await history.getByText("저장된 결과").waitFor();
  assert.equal(await history.locator("pre").textContent(),"최종 결과");
  assert.equal(await restore.count(),0);
  const rows = await (await api("GET",path+"/history")).json();
  assert.deepEqual(rows.map(row => [row.status,row.parent]),[["completed",second.id],["interrupted",first.id],["paused",null]]);
  assert.deepEqual(inputs,["문구에서 확인할 점을 짚어 주세요.\n\n본문",last,last]);
  assert.deepEqual(pageErrors,[]);
});

test("배포본에서 모델 비교 패키지를 설치하고 양쪽 결과를 복원해 선택한 답변만 초안에 추가한다", {timeout:60_000}, async t => {
  const calls = [];
  let failSecond = false;
  const answers = {"fixture-a":"A의 근거", "fixture-b":"B의 제안"};
  const fixture = createServer(async (req,res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    calls.push(body);
    if (failSecond && body.model === "fixture-b") { res.writeHead(503).end("fixture offline"); return; }
    const event = {choices:[{delta:{content:answers[body.model]},finish_reason:"stop"}]};
    res.writeHead(200,{"content-type":"text/event-stream"}).end("data: "+JSON.stringify(event)+"\n\ndata: [DONE]\n\n");
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(() => fixture.close());
  const {page,base,token,pageErrors,stop,start} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:"Bearer "+token};
  const api = (method,path,data) => page.request.fetch(base+path,{method,headers,data});
  assert.ok((await api("PUT","/api/settings/connections/openai",{revision:0,defaultModel:"fixture-a",key:"fixture-only",baseUrl:""})).ok());
  assert.ok((await api("PUT","/api/settings/favorites",{provider:"openai",model:"fixture-b",pinned:true})).ok());
  const button = name => page.getByRole("button",{name,exact:true});
  const menu = button("모델 비교 작업실");
  assert.equal(await menu.count(),0);
  await button("첫 대화 시작").click();
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("기존 초안");
  await button("설정").click(); await button("기능·확장").click();
  await page.getByLabel(/^플러그인 파일/).setInputFiles(resolve("examples/extensions/model-comparison.ags.json"));
  await page.getByText(/모델 권한 ·.*각각 한 번/).waitFor();
  await button("확인하고 꺼진 상태로 등록").click(); await button("모델 비교 작업실 권한 확인하고 켜기").click();
  await button("설정 닫기").click(); await menu.click();
  const panel = page.getByRole("dialog",{name:"모델 비교 작업실"});
  const field = name => panel.getByLabel(name,{exact:true});
  const results = panel.getByRole("region",{name:"모델 호출 결과"});
  const card = id => results.getByRole("region",{name:"OpenAI · fixture-"+id});
  const invoke = button("확인하고 두 모델에 각각 한 번 호출");
  const question = " 두 줄의\n공통 질문 ";
  async function configure(title) {
    await field("비교 제목").fill(title); await field("공통 질문").fill(question);
    await field("모델 1").selectOption({label:"OpenAI · fixture-a"});
    assert.ok(await field("모델 2").getByRole("option",{name:"OpenAI · fixture-a"}).isDisabled());
    await field("모델 2").selectOption({label:"OpenAI · fixture-b"});
    await button("전송 내용 확인").click();
    const preview = panel.getByRole("region",{name:"모델 호출 확인"});
    assert.equal(await preview.locator("pre").textContent(),question);
    for (const id of ["a","b"]) await preview.getByText("OpenAI · fixture-"+id).waitFor();
  }
  await configure("양쪽 성공");
  await button("호출 취소").click(); assert.equal(calls.length,0);
  await button("전송 내용 확인").click(); await invoke.click();
  assert.equal(await card("a").locator(":scope > pre").textContent(),answers["fixture-a"]); assert.equal(await card("b").locator(":scope > pre").textContent(),answers["fixture-b"]);
  const left = await card("a").boundingBox(), right = await card("b").boundingBox();
  assert.ok(left.x < right.x && Math.abs(left.y-right.y) < 2);
  await card("b").getByRole("button",{name:"이 답변 채택"}).click();
  await field("선택 이유").fill("두 번째 답변이 구체적임");
  await button("기록 저장").click(); await panel.getByRole("region",{name:"기록 상세"}).waitFor();
  await button("새 기록").click(); failSecond = true;
  await configure("부분 실패"); assert.equal(calls.length,2); await invoke.click();
  await card("b").getByRole("alert").waitFor(); assert.equal(await card("a").locator(":scope > pre").textContent(),answers["fixture-a"]);
  assert.equal(await card("b").getByRole("button",{name:"이 답변 채택"}).count(),0);
  await card("a").getByRole("button",{name:"이 답변 채택"}).click();
  await button("기록 저장").click(); await panel.getByRole("region",{name:"기록 상세"}).waitFor();
  assert.deepEqual(calls.map(c=>c.model).sort(),["fixture-a","fixture-a","fixture-b","fixture-b"]);
  for (const call of calls) assert.deepEqual(call.messages,[{role:"user",content:question}]);
  await stop(); await start(Number(new URL(base).port)); await page.reload();
  await menu.click(); await button("부분 실패").click();
  await card("b").getByRole("alert").waitFor(); await card("a").getByText("채택한 답변").waitFor();
  await button("양쪽 성공").click();
  await panel.getByText("두 번째 답변이 구체적임").waitFor(); await card("b").getByText("채택한 답변").waitFor();
  await page.setViewportSize({width:390,height:844});
  assert.ok(await panel.evaluate(el=>el.scrollWidth <= el.clientWidth));
  await card("a").getByRole("button",{name:"초안에 사용할 답변 선택"}).click();
  await button("대화 초안에 추가…").click(); await button("확인하고 현재 초안에 추가").click();
  await panel.getByText(/대화 초안에 추가했습니다/).waitFor();
  await button("모델 비교 작업실 닫기").click();
  assert.equal(await draft.inputValue(),"기존 초안\n\n"+answers["fixture-a"]);
  assert.equal(calls.length,4); assert.deepEqual(pageErrors,[]);
});

test("작업실의 등록 모델은 사용자가 확인한 입력만 기존 연결로 한 번 보낸다", {timeout:60_000}, async t => {
  const calls = [];
  const fixture = createServer(async (req,res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls.push({url:req.url,authorization:req.headers.authorization,body:JSON.parse(raw)});
    if (calls.length === 2) { res.writeHead(503).end("fixture offline"); return; }
    res.writeHead(200,{"content-type":"text/event-stream"}).end('data: {"choices":[{"delta":{"content":"검토한 답변"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(() => fixture.close());
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:"Bearer "+token};
  const api = (method,path,data) => page.request.fetch(base+path,{method,headers,data});
  const settings = "/api/settings/connections/openai";
  const view = {revision:0,defaultModel:"model-fixture",key:"fixture-only",baseUrl:""};
  assert.ok((await api("PUT",settings,view)).ok());
  assert.ok((await api("PUT","/api/settings/call-logs",{enabled:true})).ok());
  const button = name => page.getByRole("button",{name,exact:true});
  await button("설정").click(); await button("기능·확장").click();
  await page.getByLabel(/^플러그인 파일/).setInputFiles(resolve("examples/extensions/question-check.ags.json"));
  await page.getByText(/^모델 권한 ·/).waitFor();
  await page.getByText(/^초안 권한 ·/).waitFor();
  await button("확인하고 꺼진 상태로 등록").click();
  await button("질문 검토 노트 권한 확인하고 켜기").click(); await button("설정 닫기").click();
  await button("질문 검토 노트").click();
  const panel = page.getByRole("dialog",{name:"질문 검토 노트"});
  const field = name => panel.getByLabel(name,{exact:true});
  await field("제목").fill("별도 보관");
  const input = "  첫 줄\n둘째 줄  ";
  await field("질문").fill(input); await field("채택한 답변").fill("기존 메모");
  await field("사용할 등록 모델").selectOption({label:"OpenAI · model-fixture"});
  const preview = () => button("전송 내용 확인").click();
  await preview();
  const confirmation = panel.getByRole("region",{name:"모델 호출 확인"});
  assert.equal(await confirmation.locator("pre").textContent(),input);
  await button("호출 취소").click();
  await preview();
  await field("질문").fill(input+"수정");
  assert.equal(await button("확인하고 한 번 호출").count(),0);
  await field("질문").fill(input+"다시 확인");
  await preview();
  const latest = await (await api("GET",settings)).json();
  assert.ok((await api("PUT",settings,{revision:latest.revision,defaultModel:view.defaultModel,baseUrl:"",key:"fixture-renewed"})).ok());
  await button("확인하고 한 번 호출").click();
  await panel.getByRole("alert").waitFor();
  assert.equal(calls.length,0);
  await field("질문").fill(input);
  await preview();
  const invoked = page.waitForResponse(r => r.url().endsWith("/invoke"));
  await button("확인하고 한 번 호출").click();
  const response = await invoked;
  const payload = response.request().postDataJSON();
  const first = await response.json();
  const apiPath = new URL(response.url()).pathname;
  assert.ok(first.ok);
  assert.equal((await api("POST",apiPath,payload)).status(),409);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,"/openai/v1/chat/completions");
  assert.equal(calls[0].authorization,"Bearer fixture-renewed");
  assert.equal(calls[0].body.model,"model-fixture");
  assert.deepEqual(calls[0].body.messages,[{role:"user",content:input}]);
  const result = panel.getByRole("region",{name:"모델 호출 결과"});
  await result.locator("summary").first().click();
  await result.getByText("완료 · HTTP 200").waitFor();
  assert.equal(await field("채택한 답변").inputValue(),"기존 메모");
  await button("채택한 답변에 결과 반영").click();
  assert.equal(await field("채택한 답변").inputValue(),"검토한 답변");
  await preview(); await button("확인하고 한 번 호출").click();
  await result.getByRole("alert").waitFor();
  await result.locator("summary").first().click();
  await result.getByText("실패 · HTTP 503").waitFor();
  assert.equal(calls.length,2);
  await button("기록 저장").click();
  await panel.getByRole("region",{name:"기록 상세"}).getByText("검토한 답변").waitFor();
  const propose = button("대화 초안에 추가…");
  const confirm = button("확인하고 현재 초안에 추가");
  assert.equal(await propose.count(),0);
  await button("질문 검토 노트 닫기").click();
  await button("첫 대화 시작").click();
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("작성 중인 초안");
  let sends = 0;
  page.on("request", req => { if (req.method() === "POST" && req.url().endsWith("/chat")) sends++; });
  await button("질문 검토 노트").click();
  await button("별도 보관").click();
  const action = panel.getByRole("region",{name:"채택 답변 전달"});
  await propose.click();
  assert.equal(await action.locator("pre").textContent(),"검토한 답변");
  await button("추가 취소").click();
  await button("질문 검토 노트 닫기").click();
  assert.equal(await draft.inputValue(),"작성 중인 초안");
  await button("질문 검토 노트").click();
  await button("별도 보관").click();
  await propose.click(); await confirm.click();
  await action.getByText(/대화 초안에 추가했습니다/).waitFor();
  assert.equal(await confirm.count(),0);
  await button("질문 검토 노트 닫기").click();
  await page.reload();
  const saved = "작성 중인 초안\n\n검토한 답변";
  assert.equal(await draft.inputValue(),saved);
  await button("질문 검토 노트").click();
  const edited = "  편집한 답변\n마지막 줄  ";
  await field("채택한 답변").fill("이전 문구"); await propose.click();
  await field("채택한 답변").fill(edited);
  assert.equal(await confirm.count(),0);
  await propose.click();
  assert.equal(await action.locator("pre").textContent(),edited);
  await confirm.click(); await action.getByText(/대화 초안에 추가했습니다/).waitFor();
  assert.equal(await field("채택한 답변").inputValue(),edited);
  await field("채택한 답변").fill("다른 창에서 권한 철회"); await propose.click();
  assert.ok((await api("PUT","/api/settings/extensions/user-question-check",{enabled:false})).ok());
  await confirm.click();
  await action.getByRole("alert").waitFor();
  await button("질문 검토 노트 닫기").click();
  assert.equal(await draft.inputValue(),saved+"\n\n"+edited);
  assert.equal(sends,0);
  assert.equal(calls.length,2);
  assert.equal((await api("GET",apiPath.replace(/\/invoke$/,""))).status(),403);
  assert.deepEqual(pageErrors,[]);
});

test("초안 권한이 없는 기존 작업실과 확인 중 닫은 작업실은 초안을 변경하지 않는다", {timeout:60_000}, async t => {
  const {page,token,base,pageErrors} = await openBrowserWorkspace(t);
  const pkg = JSON.parse(await readFile(resolve("examples/extensions/question-check.ags.json"),"utf8"));
  const headers = {authorization:"Bearer "+token};
  const catalogURL = base+"/api/settings/extensions";
  const install = async meta => {
    const source = JSON.stringify(meta);
    const plugins = base+"/api/settings/plugins";
    const preview = await page.request.post(plugins+"/preview",{headers,data:{source}});
    const {digest} = await preview.json();
    assert.ok((await page.request.post(plugins,{headers,data:{source,digest,reviewed:true}})).ok());
    assert.ok((await page.request.put(catalogURL+"/"+meta.id,{headers,data:{enabled:true,approved:true,digest}})).ok());
  };
  await install({...pkg,id:"user-previous-note",name:"이전 질문 노트",permissions:["plugin-storage:readwrite","models:invoke"]});
  await install(pkg);
  await page.reload();
  const button = name => page.getByRole("button",{name,exact:true});
  await button("첫 대화 시작").click();
  await button("이전 질문 노트").click();
  await page.getByLabel("채택한 답변",{exact:true}).fill("기존 작업실의 답변");
  assert.equal(await button("대화 초안에 추가…").count(),0);
  await button("이전 질문 노트 닫기").click();
  await button("질문 검토 노트").click();
  await page.getByLabel("채택한 답변",{exact:true}).fill("닫은 작업실의 답변");
  await button("대화 초안에 추가…").click();
  // Hold the server's approval check until the user has closed this workspace.
  const allowed = await (await page.request.get(catalogURL,{headers})).json();
  const intercepted = Promise.withResolvers();
  await page.route(catalogURL,route => intercepted.resolve(route),{times:1});
  await button("확인하고 현재 초안에 추가").click();
  const route = await intercepted.promise;
  const aborted = page.waitForEvent("requestfailed",{predicate:req => req === route.request()});
  await button("질문 검토 노트 닫기").click();
  await aborted;
  await route.fulfill({json:allowed});
  assert.equal(await page.getByRole("textbox",{name:"메시지",exact:true}).inputValue(),"");
  assert.deepEqual(pageErrors,[]);
});

test("외부 작업실 패키지를 설치해 기록을 저장하고 재시작 후 다시 연다", {timeout:60_000}, async t => {
  const {page,base,start,stop,pageErrors} = await openBrowserWorkspace(t);
  const button = name => page.getByRole("button",{name,exact:true});
  const manage = async () => { await button("설정").click(); await button("기능·확장").click(); };
  const source = JSON.parse(await readFile(resolve("examples/extensions/research-notes.ags.json"),"utf8"));
  source.id = "user-external-sample";
  source.name = "프로젝트 수첩";
  source.fields[1] = {key:"decision",label:"결정한 내용"};
  await manage();
  await page.getByLabel(/^플러그인 파일/).setInputFiles({name:"external.ags.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(source))});
  await page.getByText("기능 · 왼쪽 메뉴 작업실").waitFor();
  await button("확인하고 꺼진 상태로 등록").click();
  await button("프로젝트 수첩 권한 확인하고 켜기").click();
  await button("설정 닫기").click();
  await button("프로젝트 수첩").click();
  let panel = page.getByRole("dialog",{name:"프로젝트 수첩",exact:true});
  await panel.getByLabel("주제",{exact:true}).fill("검토 결과");
  await panel.getByLabel("결정한 내용").fill("재시작 후 확인할 메모");
  await button("기록 저장").click();
  await panel.getByRole("region",{name:"기록 상세"}).getByText("재시작 후 확인할 메모").waitFor();
  await stop(); await start(Number(new URL(base).port)); await page.reload();
  await button("프로젝트 수첩").click();
  panel = page.getByRole("dialog",{name:"프로젝트 수첩",exact:true});
  await panel.getByRole("button",{name:"검토 결과"}).click();
  await panel.getByText("재시작 후 확인할 메모").waitFor();
  await page.setViewportSize({width:390,height:844});
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button("기록 삭제").click(); await button("기록 삭제 확인").click();
  await panel.getByText("저장한 기록이 없습니다.").waitFor();
  await button("프로젝트 수첩 닫기").click();
  await openSidebar(page);
  await manage(); await button("프로젝트 수첩 끄기").click(); await button("설정 닫기").click();
  assert.equal(await button("프로젝트 수첩").count(),0);
  assert.deepEqual(pageErrors,[]);
});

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
  const settings = async () => { await button("설정").click(); await button("기능·확장").click(); };
  const upload = async data => page.getByLabel(/^플러그인 파일/).setInputFiles({
    name:"prefix.js",mimeType:"text/javascript",buffer:Buffer.from(data),
  });
  const find = async () => (await catalog()).find(row => row.id === "user-prefix");
  const preview = async () => (await page.request.post(plugins + "/preview",{headers,data:{source}})).json();
  await settings();
  await upload(source.replace("reply-display:read","selected-excerpts:read"));
  await page.getByText("플러그인 기능과 권한 조합을 확인하세요. 답변 표시는 표시문 읽기, 전용 도구 화면은 초안 추가를 사용합니다.").waitFor();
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

test("격리된 프롬프트 도구의 제안만 확인 후 초안에 추가한다", {timeout:60_000}, async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:`Bearer ${token}`};
  const button = name => page.getByRole("button",{name,exact:true});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await button("첫 대화 시작").click();
  await draft.fill("작성 중인 메모");
  await button("설정").click();
  await button("기능·확장").click();
  const example = await readFile(resolve("examples/extensions/user-prompt-helper.js"),"utf8");
  const source = example.replace("return input.trim()",`if (input === "오류") throw Error();
    if (input === "시간 초과") { while (true) {} }
    if ([typeof document, typeof sessionStorage, typeof fetch].some(value => value !== "undefined")) throw Error();
    return input.trim()`);
  await page.getByLabel(/^플러그인 파일/).setInputFiles({name:"helper.js",mimeType:"text/javascript",buffer:Buffer.from(source)});
  await page.getByText("기능 · 전용 도구 화면").waitFor();
  await button("확인하고 꺼진 상태로 등록").click();
  await button("프롬프트 도우미 권한 확인하고 켜기").click();
  await button("사용자 · 프롬프트 도우미").click();
  const frame = page.frameLocator('iframe[title="프롬프트 도우미 도구 입력"]');
  const input = frame.getByLabel("도구 입력");
  const propose = async value => { await input.fill(value); await frame.getByRole("button",{name:"초안 문구 제안"}).click(); };
  assert.equal(await input.evaluate(() => {
    try { return parent.document.title; } catch (error) { return error.name; }
  }),"SecurityError");
  assert.equal(await input.evaluate(() => {
    try { return sessionStorage.length; } catch (error) { return error.name; }
  }),"SecurityError");
  const result = page.getByRole("region",{name:"제안한 초안 문구"});
  for (const value of ["오류","시간 초과"]) {
    await propose(value);
    await page.getByRole("alert").filter({hasText:"유효한 문구"}).waitFor();
    await frame.locator("button:enabled").waitFor();
    assert.equal(await result.count(),0);
  }
  await propose("첫 문구");
  await button("제안 취소").click();
  await propose("설계 검토");
  await result.getByText(/설계 검토/).waitFor();
  await button("확인하고 현재 초안에 추가").click();
  await page.getByRole("dialog",{name:"설정",exact:true}).waitFor({state:"detached"});
  const saved = "작성 중인 메모\n\n설계 검토\n\n위 주제를 검토하고 근거와 남은 과제를 정리해 주세요.";
  assert.equal(await draft.inputValue(),saved);
  assert.equal(await page.locator("article .reply").count(),0);
  await button("설정").click();
  await button("사용자 · 프롬프트 도우미").click();
  await propose("승인 철회");
  await result.waitFor();
  const extensions = base + "/api/settings/extensions";
  const items = await (await page.request.get(extensions,{headers})).json();
  const item = items.find(entry => entry.id === "user-prompt-helper");
  const disabled = await page.request.put(extensions + "/" + item.id,{headers,data:{enabled:false,digest:item.digest}});
  assert.equal(disabled.status(),200);
  await button("확인하고 현재 초안에 추가").click();
  // Leaving the frame may also refresh the catalog and remove the revoked panel.
  await page.getByRole("alert").filter({hasText:"도구 권한"}).or(button("프롬프트 도우미 권한 확인하고 켜기")).first().waitFor();
  await button("설정 닫기").click();
  assert.equal(await draft.inputValue(),saved);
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
  const settings = async () => { await button("설정").click(); await button("기능·확장").click(); };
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
  await otherButton("기능·확장").click();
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
  await button("기능·확장").click();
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
  await button("기능·확장").click();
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
  await button("기능·확장").click();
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

  await page.reload();
  const settings = async () => {
    await page.getByRole("button",{name:"설정",exact:true}).click();
    await page.getByRole("button",{name:"기능·확장",exact:true}).click();
    const pages = page.getByRole("group",{name:"기능·확장 항목"});
    assert.equal(await pages.getByRole("button",{name:"확장 관리",exact:true}).getAttribute("aria-pressed"),"true");
    await pages.getByRole("button",{name:"개발자 API",exact:true}).click();
  };
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("공유 후 이어 쓸 초안");
  await page.getByRole("button", {name:"섹션 설정", exact:true}).click();
  const options = page.getByRole("dialog", {name:"섹션 설정", exact:true});
  const share = options.getByRole("button", {name:"외부 앱 공유", exact:true});
  await share.click();
  const add = options.getByRole("button",{name:"프로젝트 파일 발췌 첨부"});
  const picker = page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부"});
  async function attachFromPicker(line) {
    await add.click();
    await picker.getByRole("combobox",{name:"프로젝트 선택"}).selectOption({label:"발췌 공유"});
    await picker.getByRole("button",{name:file,exact:true}).click();
    await picker.getByRole("button", {name:`${line}줄 선택`, exact:true}).click();
    await picker.getByRole("button",{name:"현재 대화에 첨부"}).click();
    await picker.waitFor({state:"hidden"});
  }
  await attachFromPicker(1);
  const first = page.getByRole("checkbox",{name:/기록.md · 1–1줄/});
  await first.waitFor();
  assert.equal(await first.isChecked(),false);
  await page.getByLabel("외부 앱 이름").fill("검색 실험");
  await first.check();
  await options.getByRole("button", {name:"내보내기", exact:true}).click();
  await share.click();
  assert.ok(await first.isChecked());
  await add.click();
  await page.keyboard.press("Escape");
  await picker.waitFor({state:"hidden"});
  assert.equal(await add.evaluate(el => el === document.activeElement),true);
  await attach(3,"knowledge");
  await attachFromPicker(2);
  const second = page.getByRole("checkbox",{name:/기록.md · 2–2줄/});
  await second.waitFor();
  assert.equal(await second.isChecked(),false);
  assert.equal(await first.isChecked(),true);
  assert.equal(await page.getByLabel("외부 앱 이름").inputValue(),"검색 실험");
  assert.deepEqual(await api("GET","/api/settings/developer-keys"),[]);
  await page.getByRole("checkbox",{name:/기록.md · 3–3줄/}).check();
  assert.equal(await page.locator(".developer-api pre").first().textContent(),"승인한 줄");
  const release = Promise.withResolvers();
  await page.route("**/api/settings/developer-keys", async route => {
    await release.promise;
    await route.continue();
  }, {times:1});
  try {
    await Promise.all([
      page.waitForRequest(r => r.url().endsWith("/developer-keys") && r.method() === "POST"),
      options.getByRole("button",{name:"선택한 발췌 읽기 승인 및 키 발급"}).click(),
    ]);
    await page.keyboard.press("Escape");
    assert.ok(await options.isVisible());
    assert.ok(await options.getByRole("button",{name:"섹션 설정 닫기"}).isDisabled());
  } finally {
    release.resolve();
  }
  const secret = await page.getByLabel("새 개발자 키").inputValue();
  await options.getByRole("button", {name:"섹션 설정 닫기"}).click();
  assert.equal(await draft.inputValue(), "공유 후 이어 쓸 초안");
  await settings();
  assert.equal(await page.getByLabel("새 개발자 키").count(),0);
  assert.equal(await page.getByRole("button",{name:"프로젝트 파일 발췌 첨부"}).count(),0);
  await page.getByText("읽기 범위 · 발췌 2개",{exact:true}).click();
  await page.getByRole("listitem").filter({hasText:"기록.md · 3–3줄"}).waitFor();
  await page.getByRole("button",{name:"설정 닫기"}).click();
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
  await openConversationTask(page,"구간 요약");
  await page.getByRole("button",{name:"구간 요약 검색 비교"}).click();
  const dialog = page.getByRole("dialog",{name:"구간 요약 검색 비교"});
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
  const openProject = page.getByRole("button", { name: /^작업 패널 / });
  const panel = page.getByRole("dialog", { name: "프로젝트 · 파일" });
  const button = name => panel.getByRole("button", { name, exact: true });
  await openProject.click();
  const guidePanel = page.getByRole("dialog",{name:"지식 안내도",exact:true});
  await button("지식 안내도").click();
  await guidePanel.getByText("프로젝트 파일에서 프로젝트를 만들고 작업 폴더를 연결하세요.").waitFor();
  await guidePanel.getByRole("button",{name:"프로젝트 파일"}).click();
  await panel.getByLabel("프로젝트 이름").fill("게임 규칙 확인");
  await button("프로젝트 만들기").click();
  await panel.getByLabel("작업 폴더 절대 경로").waitFor();
  await button("지식 안내도").click();
  await guidePanel.getByText("프로젝트 파일에서 작업 폴더를 연결하면 안내도를 열 수 있습니다.").waitFor();
  await guidePanel.getByRole("button",{name:"프로젝트 파일"}).click();
  await panel.getByLabel("작업 폴더 절대 경로").fill(resolve("examples/P2-game-design"));
  await button("읽기 전용 연결").click();
  await button("02-출시-결정.md").waitFor();
  await startSectionChat(page);
  await panel.waitFor({ state: "hidden" });
  await openProject.click();
  await panel.getByText("파일 내용 검색", { exact: true }).click();
  await panel.getByLabel("검색 문구").fill("달빛 여관 귀환");
  await button("검색").click();
  await panel.getByRole("button", { name: /02-출시-결정.md · 79줄/ }).click();
  await panel.locator("pre").filter({ hasText: "튜토리얼 예외" }).waitFor();
  const range = panel.locator("summary").filter({hasText:/범위 직접 입력$/});
  await panel.getByText("79줄 · 범위 직접 입력", {exact:true}).waitFor();
  const end = panel.getByLabel("첨부 끝 줄");
  assert.equal(await end.isVisible(), false);
  await button("현재 대화에 첨부").click();
  await panel.getByText("79–79줄을 첨부했습니다.", { exact: true }).waitFor();
  const row = line => button(`${line}줄 선택`);
  await row(83).click();
  assert.equal(await range.textContent(), "83줄 · 범위 직접 입력");
  await row(80).click({modifiers:["Shift"]});
  assert.equal(await row(81).getAttribute("aria-pressed"), "true");
  assert.equal(await row(79).getAttribute("aria-pressed"), "false");
  await row(80).press("Shift+ArrowUp");
  assert.equal(await range.textContent(), "79–83줄 · 범위 직접 입력");
  await range.press("Enter");
  await end.fill("78");
  assert.ok(await button("현재 대화에 첨부").isDisabled());
  await range.press("Enter");
  assert.equal(await range.textContent(), "범위 확인 필요 · 범위 직접 입력");
  await range.press("Enter");
  await end.fill("83");
  await range.press("Enter");
  assert.equal(await end.isVisible(), false);
  assert.equal(await range.textContent(), "79–83줄 · 범위 직접 입력");
  await button("현재 대화에 첨부").click();
  await panel.getByText("79–83줄을 첨부했습니다.", { exact: true }).waitFor();
  await button(panelCloseName).click();
  await page.setViewportSize({width:1440, height:900});
  const messages = page.locator(".conversation:visible .messages");
  const message = page.getByRole("textbox", {name:"메시지",exact:true});
  await message.fill("원문을 확인하고 이어갈 초안");
  const before = await messages.boundingBox();
  const attachments = page.getByRole("dialog", {name:"첨부 자료",exact:true});
  const chip = page.getByRole("button", {name:"첨부 자료 2개"});
  await chip.click();
  const excerpts = attachments.locator("pre");
  await excerpts.filter({ hasText: /^## 달빛 여관 귀환$/ }).waitFor();
  await excerpts.filter({ hasText: "튜토리얼 예외" }).waitFor();
  const after = await messages.boundingBox();
  assert.equal(after.height, before.height);
  const attachmentBounds = await attachments.boundingBox();
  assert.ok(attachmentBounds.x >= after.x + after.width - 1);
  const directoryReads = [];
  const trackDirectory = request => {
    if (request.url().endsWith("/entries")) directoryReads.push(request.url());
  };
  page.on("request",trackDirectory);
  await attachments.getByRole("button",{name:"지식 안내도"}).click();
  await guidePanel.getByRole("region",{name:"지식 문서"}).getByText("INDEX.md",{exact:true}).waitFor();
  await guidePanel.getByRole("button",{name:/^이동과 복귀 ·/}).waitFor();
  assert.deepEqual(directoryReads,[]);
  page.off("request",trackDirectory);
  assert.equal(await guidePanel.getByLabel("프로젝트 선택").count(),0);
  assert.equal((await guidePanel.boundingBox()).x,attachmentBounds.x);
  await guidePanel.getByRole("button",{name:"첨부 자료",exact:true}).click();
  await attachments.getByRole("button", {name:"독립 검토",exact:true}).click();
  const review = page.getByRole("dialog", {name:"독립 검토",exact:true});
  await review.getByRole("button", {name:"첨부 자료",exact:true}).click();
  await excerpts.filter({hasText:"튜토리얼 예외"}).waitFor();
  await page.setViewportSize({width:390,height:844});
  await attachments.and(page.locator("dialog:modal")).waitFor();
  assert.ok(await attachments.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.keyboard.press("Escape");
  await attachments.waitFor({state:"hidden"});
  assert.equal(await message.inputValue(),"원문을 확인하고 이어갈 초안");
  await chip.and(page.locator(":focus")).waitFor();
  assert.deepEqual(pageErrors, []);
});

test("배포 예제의 전시 기록을 질문하고 대화·활동·호출 로그에서 근거를 확인한다", { timeout: 60_000 }, async t => {
  const { page, pageErrors, start, stop, base, token } = await openBrowserWorkspace(t);
  await page.setViewportSize({ width: 900, height: 800 });
  const headers = { authorization: `Bearer ${token}` };
  const openProject = page.getByRole("button", { name: /^작업 패널 / });
  const project = page.getByRole("dialog", { name: "프로젝트 · 파일" });
  const records = page.getByRole("dialog", { name: "기록", exact: true });
  const openRecords = page.getByRole("button", { name: "기록", exact: true });
  const activityPage = records.getByRole("button", { name: "프로젝트 활동", exact: true });
  const closeRecords = records.getByRole("button", { name: "기록 닫기" });
  await openRecords.click();
  await activityPage.click();
  await records.getByText("등록된 프로젝트가 없습니다.", { exact: true }).waitFor();
  await closeRecords.click();
  await openProject.click();
  const firstProject = project.getByRole("group", { name: "첫 프로젝트 시작" });
  await firstProject.getByRole("heading", { name: "내 폴더 연결" }).waitFor();
  await firstProject.getByRole("button", { name: "예제 프로젝트로 둘러보기" }).click();
  await project.getByRole("button", { name: "INDEX.md", exact: true }).waitFor();
  const catalog = await (await page.request.get(base + "/api/projects", { headers })).json();
  assert.equal(catalog.projects.length, 1);
  const [{ root: example, name, writable }] = catalog.projects;
  assert.equal(name, "전시 준비 예제");
  assert.equal(writable, false);
  assert.notEqual(await realpath(example), await realpath("examples/P2-workspace"));
  assert.equal((await page.request.post(base + "/api/projects/example", {headers, data:{}})).status(), 409);
  await startSectionChat(page);
  const grant = page.getByRole("checkbox", { name: "이번 요청에서 작업 폴더 읽기 허용" });
  await openFolderReadOptions(page);
  assert.equal(await grant.isChecked(), false);
  await grant.click();
  await page.getByText(/문구 검색은 “검색어”/).waitFor();
  const question = "“인쇄본”을 언제 어디로 옮겼는지 찾아줘";
  const input = page.getByRole("textbox", { name: "메시지", exact: true });
  await input.fill(question);
  await input.press("Enter");
  const turn = page.getByRole("article").filter({ has: page.getByText(question, { exact: true }) });
  await turn.getByText(/원문 · notes\/register\.md · 5줄\s+11월 9일 · 인쇄본을 자료실로 이관했다\./).waitFor();
  await checkFolderStatus(page, "폴더 읽기 · 끔");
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
  assert.match(await readFile("examples/P2-workspace/notes/register.md", "utf8"), /11월 9일/);
  await openSource.click();
  await source.getByText(/인용 후 원본이 변경됐습니다/).waitFor();
  assert.equal(await source.locator("pre").count(), 0);
  await closeSource.click();
  await openProject.click();
  await project.getByRole("button", { name: "프로젝트 활동 보기", exact: true }).click();
  const activity = records.getByRole("region", { name: "프로젝트 활동 기록" });
  for (const action of ["대화 도구 · 본문 검색", "대화 도구 · 파일 읽기"]) {
    const row = activity.getByRole("listitem").filter({ hasText: action });
    await row.getByText("notes/register.md · 5–5줄", { exact: true }).waitFor();
  }
  await records.getByRole("button", { name: "파일로 돌아가기" }).click();
  await project.getByRole("button", { name: panelCloseName }).click();
  const otherResponse = await page.request.post(base + "/api/projects", { headers, data: { name: "새 프로젝트" } });
  assert.ok(otherResponse.ok());
  const other = await otherResponse.json();
  await input.fill("기록을 확인하고 이어갈 초안");
  await openRecords.click();
  const providerFilter = records.getByRole("combobox", { name: "공급자", exact: true });
  await providerFilter.selectOption("mock");
  await checkReads(records.getByRole("region", { name: "호출 상세" }));
  await activityPage.click();
  const picker = records.getByRole("combobox", { name: "프로젝트 선택" });
  const recordRows = records.getByRole("region", { name: "프로젝트 활동 기록" });
  assert.equal(await picker.inputValue(), catalog.projects[0].id);
  const fileRead = recordRows.getByRole("listitem").filter({ hasText: "대화 도구 · 파일 읽기" });
  await fileRead.getByText("notes/register.md · 5–5줄", { exact: true }).waitFor();
  await picker.selectOption(other.id);
  await recordRows.getByText("아직 파일 활동이 없습니다.").waitFor();
  assert.equal(await fileRead.count(), 0);
  await picker.selectOption(catalog.projects[0].id);
  await fileRead.waitFor();
  await records.getByRole("button", { name: "호출 로그", exact: true }).click();
  assert.equal(await providerFilter.inputValue(), "mock");
  await records.getByText("파일 읽기 · notes/register.md · 5–5줄", { exact: true }).waitFor();
  await closeRecords.click();
  assert.equal(await input.inputValue(), "기록을 확인하고 이어갈 초안");
  await openFolderReadOptions(page);
  await grant.click();
  await page.getByText(/문구 검색은 “검색어”/).waitFor();
  await input.fill("“어느 문서에도 없는 표식”을 찾아줘");
  await input.press("Enter");
  const noHit = page.getByRole("article").filter({hasText:"어느 문서에도 없는 표식"});
  await noHit.getByText("검색한 범위에서 일치하는 근거를 찾지 못했습니다.", {exact:true}).waitFor();
  assert.equal(await noHit.getByRole("button", {name:/원문 열기/}).count(), 0);
  await openProject.click();
  await projectAction(page, "폴더 연결");
  await project.getByLabel("작업 폴더 절대 경로").fill(resolve("examples/P2-workspace"));
  const relink = page.waitForResponse(r => r.url().endsWith("/root") && r.request().method() === "PUT");
  await project.getByRole("button", {name:"읽기 전용 연결"}).click();
  assert.ok((await relink).ok());
  await project.getByRole("button", {name:panelCloseName}).click();
  await openSource.click();
  await source.getByRole("alert").filter({hasText:"연결 폴더가 바뀌었습니다"}).waitFor();
  assert.equal(await source.locator("pre").count(), 0);
  assert.deepEqual(pageErrors, []);
});

test("영상 작업실은 확인 후 한 번 생성하고 수신 중단·서버 재시작 후 MP4 재생을 지원한다", {timeout:60_000}, async t => {
  const mp4 = await readFile(new URL("./fixtures/indigo.mp4",import.meta.url));
  const requests = [], keys = [];
  const secondRequest = Promise.withResolvers();
  let polling = 0, downloads = 0;
  const fixture = createServer(async (req,res) => {
    if (req.url === "/fixture-media/clip.mp4") {
      assert.equal(req.headers["x-goog-api-key"],undefined);
      downloads++; res.writeHead(200,{"content-type":"video/mp4"}).end(mp4); return;
    }
    keys.push(req.headers["x-goog-api-key"]);
    if (req.url === "/gemini/v1beta/interactions") {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks)));
      const uri = requests.length === 3 ? "https://elsewhere.example/v1beta/files/test" : "files/test" + requests.length;
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({steps:[{type:"model_output",content:[{type:"video",uri}]}]}));
    } else if (req.url === "/gemini/v1beta/files/test1") {
      res.end(JSON.stringify({state: ++polling === 1 ? "PROCESSING" : "ACTIVE"}));
    } else if (req.url === "/gemini/v1beta/files/test1:download?alt=media") {
      res.writeHead(302,{location:"https://storage.googleapis.com/ags-fixture/clip.mp4"}).end();
    } else if (req.url === "/gemini/v1beta/files/test2") {
      secondRequest.resolve();
      res.end(JSON.stringify({state:"PROCESSING"}));
    } else res.writeHead(404).end();
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(() => fixture.close());
  const {page,base,token,dir,stop,start,pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:"Bearer "+token};
  const button = name => page.getByRole("button",{name,exact:true});
  await button("영상 작업실").waitFor();
  await button("영상 작업실").click();
  await button("Google Gemini 연결 설정 · 키 미등록").click();
  await page.getByLabel("API 키",{exact:true}).fill("synthetic-video");
  await button("연결 저장").click();
  await button("Google Gemini 연결 설정 · 키 등록됨").waitFor();
  await page.getByLabel("영상 프롬프트").fill("호숫가에서 흐르는 구름");
  await button("보낼 내용 확인").click();
  assert.equal(await page.locator(".image-preview pre").innerText(),"호숫가에서 흐르는 구름");
  assert.equal(requests.length,0);
  const posted = page.waitForRequest(r => r.url().endsWith("/api/videos") && r.method() === "POST");
  await button("확인하고 영상 생성").click();
  const body = (await posted).postDataJSON();
  assert.equal((await page.request.post(base+"/api/videos",{headers,data:body})).status(),202);
  await button("영상 작업실 닫기").click();
  await button("영상 작업실").click();
  await button("결과 열기").click();
  const player = page.locator("video");
  const loaded = async () => {
    await page.waitForFunction(() => document.querySelector("video")?.videoWidth === 32);
    assert.equal(await player.evaluate(el => el.controls),true);
  };
  await loaded();
  assert.deepEqual(requests,[{model:"gemini-omni-1.2-flash",input:"호숫가에서 흐르는 구름",
    response_format:{type:"video",delivery:"uri",duration:"4s",aspect_ratio:"16:9",resolution:"720p"}}]);
  assert.equal((await page.request.get(base+"/api/videos/"+body.id+"/result")).status(),401);
  assert.deepEqual(await readFile(join(dir,"videos",body.id+".mp4")),mp4);
  await page.getByLabel("영상 프롬프트").fill("중단할 영상");
  await button("보낼 내용 확인").click(); await button("확인하고 영상 생성").click();
  await secondRequest.promise;
  await button("수신 중단").click();
  await page.getByText(/gemini-omni-1.2-flash · 중단됨/).waitFor();
  await page.getByLabel("영상 프롬프트").fill("실패할 영상");
  await button("보낼 내용 확인").click(); await button("확인하고 영상 생성").click();
  await page.getByText(/gemini-omni-1.2-flash · 생성 실패/).waitFor();
  await stop(); await start(Number(new URL(base).port)); await page.reload();
  await button("영상 작업실").click(); await button("결과 열기").click(); await loaded();
  assert.equal(requests.length,3); assert.equal(downloads,1);
  assert.ok(keys.every(key => key === "synthetic-video"));
  assert.deepEqual(pageErrors,[]);
});

test("이미지 작업실은 확인한 발췌만 보내고 재시작 뒤에도 생성 결과를 연다", {timeout:60_000}, async t => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const calls = [];
  const arrived = Promise.withResolvers(), finish = Promise.withResolvers();
  const fixture = createServer(async (req,res) => {
    if (req.url !== "/openai/v1/images/generations") { res.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({body: JSON.parse(Buffer.concat(chunks)), auth: req.headers.authorization});
    if (calls.length === 1) {
      arrived.resolve();
      await finish.promise;
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:[{b64_json:png}]}));
    } else res.writeHead(429).end("private upstream detail");
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(() => { finish.resolve(); fixture.close(); });
  const {page,base,token,stop,start,pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:"Bearer "+token};
  const send = (method,path,data) => page.request.fetch(base + path,{method,data,headers});
  async function json(method,path,data) {
    const res = await send(method,path,data); assert.ok(res.ok(),path+" "+res.status()); return res.json();
  }
  const folder = await mkdtemp(join(tmpdir(),"ags-image-refs-"));
  t.after(() => rm(folder,{recursive:true,force:true}));
  const file = "비공개파일명.md";
  await writeFile(join(folder,file),"보낼 색상은 파랑\n보내지 않을 문장");
  const project = await json("POST","/api/projects",{name:"그림"});
  const path = `/api/projects/${project.id}`;
  const {root} = await json("PUT",path+"/root",{previous:null,path:folder});
  const session = await json("POST","/api/sessions");
  await send("POST",`/api/sessions/${session.id}/chat`,{message:"이미지 테스트 대화"});
  const {version} = await json("POST",path+"/file",{path:file,root});
  for (const line of [1,2]) await json("POST",path+"/attach",{path:file,root,session:session.id,version,start:line,end:line});
  const button = name => page.getByRole("button",{name,exact:true});
  await page.reload();
  await button("이미지 테스트 대화").click();
  await button("이미지 작업실").click();
  await button("OpenAI 연결 설정 · 키 미등록").click();
  await page.getByLabel("API 키",{exact:true}).fill("image-fixture");
  await button("연결 저장").click();
  await button("OpenAI 연결 설정 · 키 등록됨").waitFor();
  await page.getByLabel("이미지 모델",{exact:true}).selectOption("gpt-image-2");
  await page.getByLabel("이미지 프롬프트").fill("잔잔한 호수");
  await page.getByRole("checkbox",{name:/1–1줄/}).check();
  await button("보낼 내용 확인").click();
  const preview = "잔잔한 호수\n\n보낼 색상은 파랑";
  assert.equal(await page.locator(".image-preview pre").innerText(),preview);
  assert.equal(calls.length,0);
  const posted = page.waitForRequest(req => req.url().endsWith("/api/images") && req.method() === "POST");
  await button("확인하고 이미지 생성").click();
  const request = (await posted).postDataJSON();
  await arrived.promise;
  await page.getByText(/작업실을 닫아도 계속/).waitFor();
  assert.equal((await send("POST","/api/images",request)).status(),202);
  assert.equal((await send("POST","/api/images",{...request,id:crypto.randomUUID()})).status(),409);
  await button("이미지 작업실 닫기").click();
  await button("이미지 작업실").click();
  await page.getByText(/작업실을 닫아도 계속/).waitFor();
  finish.resolve();
  await button("결과 열기").click();
  const image = page.getByRole("img",{name:"잔잔한 호수"});
  await image.evaluate(el => el.decode());
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0],{auth:"Bearer image-fixture",body:{model:"gpt-image-2",prompt:preview,size:"1024x1024",n:1,output_format:"png"}});
  assert.equal((await send("POST","/api/images",{...request,id:crypto.randomUUID(),preview:"다른 내용"})).status(),409);
  assert.equal((await send("POST","/api/images",{...request,id:crypto.randomUUID(),revision:-1})).status(),409);
  await page.getByLabel("이미지 프롬프트").fill("실패 예제");
  await button("보낼 내용 확인").click();
  await button("확인하고 이미지 생성").click();
  await page.getByText("이미지를 받지 못했습니다.", {exact:false}).waitFor();
  assert.equal(calls.length,2);
  const jobs = await json("GET","/api/images");
  assert.deepEqual(jobs.map(j => j.status),["failed","completed"]);
  assert.doesNotMatch(JSON.stringify(jobs),/private upstream detail|image-fixture|보낼 색상|비공개파일명/);
  assert.equal((await page.request.get(base+`/api/images/${request.id}/result`)).status(),401);
  await stop(); await start(Number(new URL(base).port)); await page.reload();
  await button("이미지 작업실").click(); await button("결과 열기").click();
  await image.evaluate(el => el.decode());
  assert.equal(calls.length,2);
  assert.deepEqual(pageErrors,[]);
});

test("선택한 답변만 OpenAI 음성으로 요청하고 정지·재생에는 다시 호출하지 않는다", { timeout: 60_000 }, async t => {
  const fixture = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(fixture, "listening");
  t.after(() => fixture.close());
  const calls = [];
  const pending = Promise.withResolvers();
  const disconnected = Promise.withResolvers();
  fixture.on("connection", (socket, req) => {
    socket.on("message", data => {
      calls.push({ request: JSON.parse(data.toString()), auth: req.headers.authorization, path: req.url });
      if (calls.length === 1) {
        socket.send(JSON.stringify({type:"error",error:{message:"private upstream detail"}}));
      } else if (calls.length === 3) {
        socket.once("close", () => disconnected.resolve());
        pending.resolve();
      } else {
        socket.send(JSON.stringify({type:"response.output_audio.delta",delta:Buffer.alloc(192_000).toString("base64")}));
        socket.send(JSON.stringify({type:"response.done",response:{status:"completed"}}));
      }
    });
  });
  const { page, base, token, pageErrors } = await openBrowserWorkspace(t, fixture.address().port);
  const button = name => page.getByRole("button", {name, exact:true});
  await button("첫 대화 시작").click();
  await page.getByLabel("메시지", {exact:true}).fill("보낼 구절 · 비공개 뒷부분");
  await button("전송 ↑").click();
  await button("답변 읽어주기").click();
  await page.getByText(/OpenAI 키를 등록하세요/).waitFor();
  assert.ok(await button("선택한 원문 보내고 재생").isDisabled());
  await button("답변 읽어주기 닫기").click();
  await button("설정").click();
  await button("음성 모델").click();
  await page.getByLabel("API 키", {exact:true}).fill("speech-fixture");
  await button("연결 저장").click();
  await page.getByText(/연결 설정 · 키 등록됨/).waitFor();
  await page.getByLabel("목소리", {exact:true}).selectOption("cedar");
  await button("음성 설정 저장").click();
  await page.getByText("음성 설정을 저장했습니다.", {exact:true}).waitFor();
  await button("설정 닫기").click();
  await button("답변 읽어주기").click();
  await page.getByText(/OpenAI · gpt-realtime-2.1-mini · cedar/).waitFor();
  const source = page.getByLabel("답변 원문", {exact:true});
  const excerpt = "보낼 구절";
  await source.focus();
  await source.evaluate((el, phrase) => {
    const start = el.value.indexOf(phrase);
    if (start < 0) throw new Error("원문에 선택 구간이 없습니다.");
    el.setSelectionRange(start, start + phrase.length);
  }, excerpt);
  await page.locator("blockquote").filter({hasText:excerpt}).waitFor();
  assert.equal(calls.length, 0);
  const result = page.waitForResponse(r => r.url().endsWith("/speech") && r.request().method() === "POST");
  await button("선택한 원문 보내고 재생").click();
  const failed = await result;
  assert.equal(failed.status(), 502);
  assert.doesNotMatch(await failed.text(), /private upstream detail/);
  await page.getByRole("alert").filter({hasText:"음성 요청"}).waitFor();
  const settings = await (await page.request.get(base+"/api/settings/speech", {headers:{authorization:"Bearer "+token}})).json();
  const post = (url, data) => page.request.post(url, {headers:{authorization:"Bearer "+token}, data});
  const payload = {text:excerpt,revision:settings.revision};
  assert.equal((await post(failed.url(), {...payload,text:"대화에 없는 문장"})).status(),400);
  assert.equal((await post(failed.url(), {...payload,revision:-1})).status(),409);
  assert.equal(calls.length, 1);
  await button("선택한 원문 보내고 재생").click();
  await button("재생 정지").click();
  await button("다시 듣기").click();
  await button("재생 정지").waitFor();
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.path,"/v1/realtime?model=gpt-realtime-2.1-mini");
    assert.equal(call.auth,"Bearer speech-fixture");
    assert.deepEqual(call.request.response.input,[{type:"message",role:"user",content:[{type:"input_text",text:excerpt}]}]);
    assert.equal(call.request.response.audio.output.voice,"cedar");
    assert.doesNotMatch(JSON.stringify(call.request),/비공개 뒷부분|speech-fixture/);
  }
  await button("다른 구간 선택").click();
  await button("선택한 원문 보내고 재생").click();
  await pending.promise;
  assert.equal((await post(failed.url(), payload)).status(), 409);
  await button("답변 읽어주기 닫기").click();
  await disconnected.promise;
  assert.equal(calls.length, 3);
  assert.deepEqual(pageErrors, []);
});

test("역할별 AI 설정에서 한 키로 대화·임베딩 모델을 따로 선택하고 기존 대화로 돌아온다", {timeout:60_000}, async t => {
  const auth = [];
  const fixture = createServer((req,res) => {
    auth.push(req.headers.authorization);
    assert.equal(req.url,"/openai/v1/models");
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:[
      {id:"chat-registered"},{id:"text-embedding-registered"},{id:"gpt-realtime-2.1-mini"}
    ]}));
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(() => fixture.close());
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const button = name => page.getByRole("button",{name,exact:true});
  const read = async path => (await page.request.get(base+path,{headers:{authorization:"Bearer "+token}})).json();
  await button("첫 대화 시작").click();
  await page.getByLabel("메시지",{exact:true}).fill("기존 초안");
  await button("설정").click(); await button("OpenAI").click();
  await page.getByLabel("API 키",{exact:true}).fill("fixture-shared");
  await page.getByLabel("기본 모델 ID",{exact:true}).fill("chat-registered");
  await button("연결 저장").click();
  const chatList = page.getByRole("list",{name:"모델 목록"});
  await chatList.getByRole("button",{name:"chat-registered",exact:true}).waitFor();
  assert.equal(await chatList.getByText("text-embedding-registered").count(),0);
  assert.equal(await chatList.getByText("gpt-realtime-2.1-mini").count(),0);
  await button("임베딩 모델").click();
  await page.getByText(/공급자 키 · 등록됨.*모델 선택 필요/).waitFor();
  const selector = page.getByLabel("임베딩 공급자");
  assert.equal(await selector.inputValue(),"openai");
  assert.deepEqual((await selector.locator("option").evaluateAll(options => options.map(o => o.value))).sort(),
    ["custom","gemini","openai","openrouter","voyage"]);
  await selector.selectOption("custom");
  await button("사용자 지정 API 연결 설정").click();
  const localEditor = page.getByRole("dialog",{name:"사용자 지정 API 연결 설정",exact:true});
  await localEditor.getByLabel("API 기본 주소").fill(`http://127.0.0.1:${fixture.address().port}/v1/`);
  await localEditor.getByRole("button",{name:"연결 저장"}).click();
  await page.getByLabel("임베딩 모델 ID").and(page.locator(":focus")).waitFor();
  await page.getByText(/공급자 키 · 미등록.*모델 선택 필요/).waitFor();
  await page.getByLabel("임베딩 모델 ID").fill("local-vector");
  await button("임베딩 모델 저장").click();
  await page.getByText(/공급자 키 · 미등록.*사용 가능 · local-vector/).waitFor();
  await selector.selectOption("openai");
  await button("임베딩 모델 목록 불러오기").click();
  const candidates = page.getByLabel("계정에서 조회한 임베딩 모델");
  await candidates.selectOption("text-embedding-registered");
  assert.equal(await candidates.locator("option").count(),2);
  await button("임베딩 모델 저장").click();
  await page.getByText(/임베딩 모델 · 사용 가능 · text-embedding-registered/).waitFor();
  assert.equal((await read("/api/settings/connections/openai")).defaultModel,"chat-registered");
  assert.ok(auth.length >= 2 && auth.every(key => key === "Bearer fixture-shared"));
  await button("OpenAI 최근 호출 보기").click();
  await button("OpenAI 설정으로 돌아가기").click();
  assert.equal(await page.getByLabel("임베딩 모델 ID").inputValue(),"text-embedding-registered");
  await button("대화 모델").click();
  await button("설정 닫기").click();
  await button("등록 모델 선택").click();
  await page.locator('[data-provider="openai"][data-model="chat-registered"]').click();
  await page.getByRole("dialog", {name:"대화 모델 선택"}).waitFor({state:"hidden"});
  await page.reload();
  assert.match(await button("등록 모델 선택").textContent(),/chat-registered/);
  assert.equal(await page.getByLabel("메시지",{exact:true}).inputValue(),"기존 초안");
  const targets = await read("/api/settings/embeddings");
  assert.ok(targets.find(t => t.provider === "openai" && t.enabled && t.hasKey && t.model === "text-embedding-registered"));
  assert.deepEqual(pageErrors,[]);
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
    assert.ok((await page.request.put(url, { headers, data: { ...view, defaultModel: "chat-only" } })).ok());
  }
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("button", { name: "기억·지식 검색" }).click();
  const load = page.getByRole("button", { name: "임베딩 모델 목록 불러오기" });
  const candidates = page.getByLabel("계정에서 조회한 임베딩 모델");
  for (const [provider, id] of [["openai", "text-embedding-fixture"], ["gemini", "vector"]]) {
    await page.getByLabel("임베딩 공급자").selectOption(provider);
    const modelInput = page.getByLabel("임베딩 모델 ID");
    await modelInput.fill("draft-vector");
    assert.ok(await load.isDisabled());
    const name = (provider === "openai" ? "OpenAI" : "Google Gemini") + " 연결 설정";
    const connectionButton = page.getByRole("button", { name, exact:true });
    const editor = page.getByRole("dialog", { name, exact:true });
    await connectionButton.click();
    const apiKey = editor.getByLabel("API 키", { exact:true });
    if (provider === "gemini") {
      await apiKey.fill("discard-this-fixture");
      await page.keyboard.press("Escape");
      await connectionButton.and(page.locator(":focus")).waitFor();
      assert.equal(await modelInput.inputValue(), "draft-vector");
      assert.ok(await load.isDisabled());
      await connectionButton.click();
      await apiKey.waitFor();
      assert.equal(await apiKey.inputValue(), "");
      await apiKey.fill("invalid fixture");
      await editor.getByRole("button", { name:"연결 저장" }).click();
      await editor.getByText(/공백이나 허용되지 않는 문자/).waitFor();
    }
    await apiKey.fill(`fixture-${provider}`);
    if (provider === "openai") {
      await page.route("**/api/settings/embeddings", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
    }
    await editor.getByRole("button", { name:"연결 저장" }).click();
    await modelInput.and(page.locator(":focus")).waitFor();
    if (provider === "openai") {
      const retry = page.getByRole("button", { name:"임베딩 설정 다시 읽기" });
      await retry.waitFor();
      assert.ok(await load.isDisabled());
      assert.ok(await page.getByRole("button", { name:"임베딩 모델 저장" }).isDisabled());
      await retry.click();
    }
    assert.equal(await modelInput.inputValue(), "draft-vector");
    assert.equal(await page.getByLabel("임베딩 공급자").inputValue(), provider);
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
  assert.equal(await page.getByRole("button", {name:/Voyage AI/}).count(),0);
  await page.getByRole("button", {name:"임베딩 모델",exact:true}).click();
  await page.getByLabel("임베딩 공급자").selectOption("voyage");
  await page.getByRole("button", {name:"Voyage AI 연결 설정",exact:true}).click();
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

test("개념 안내도에서 달빛 여관 귀환의 승인 근거를 열고 변경·누락된 원본을 재확인한다", async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(),"ags-inn-guide-"));
  t.after(() => rm(folder,{recursive:true,force:true}));
  await cp(resolve("examples/P2-game-design"),folder,{recursive:true});
  const api = async (method,path,data) => {
    const response = await page.request.fetch(base+path,{method,data,headers:{authorization:`Bearer ${token}`}});
    assert.ok(response.ok(),path+" "+response.status());
    return response.json();
  };
  const project = await api("POST","/api/projects",{name:"게임 기획"});
  const section = (await api("GET","/api/projects")).sections.find(s => s.projectId === project.id);
  await api("PUT",`/api/projects/${project.id}/root`,{previous:null,path:folder});
  await api("POST","/api/sessions",{sectionId:section.id});
  const decision = "02-출시-결정.md";
  const {hits} = await api("POST",`/api/projects/${project.id}/search`,{path:"",query:"달빛 여관 귀환"});
  const approval = hits.find(hit => hit.path === decision && hit.line === 79);
  assert.equal(approval.following.line,80);
  const file = join(folder,decision), original = await readFile(file,"utf8");
  await page.reload();
  await page.getByRole("button",{name:/^작업 패널 /}).click();
  await page.getByRole("button",{name:"지식 안내도",exact:true}).click();
  const guide = page.getByRole("dialog",{name:"지식 안내도",exact:true});
  const click = name => guide.getByRole("button",{name}).click();
  await click(/^이동과 복귀 ·/);
  await click(/^달빛 여관 귀환 ·/);
  const approve = () => click(/^승인 결정 원문 ·/);
  const back = () => click("이전 문서");
  await approve();
  await guide.getByText("79–80줄 · 범위 직접 입력",{exact:true}).waitFor();
  await guide.getByText(new RegExp("기록한 버전 "+approval.version.slice(0,8))).waitFor();
  const chosen = guide.locator(".document-line[data-selected=true]");
  assert.deepEqual(await chosen.allTextContents(),["## 달빛 여관 귀환",approval.following.excerpt]);
  assert.match(approval.following.excerpt,/하루 한 번, 무료/);
  await back();
  await click(/^대체된 초안 원문 ·/);
  await guide.getByText("85–86줄 · 범위 직접 입력",{exact:true}).waitFor();
  assert.match((await chosen.allTextContents()).join("\n"),/하루 세 번.*은화 20닢/);
  await back();
  await writeFile(file,"추가된 머리말\n"+original);
  await approve();
  await guide.getByRole("alert").filter({hasText:"기록한 버전과 현재 원본이 다릅니다"}).waitFor();
  assert.equal(await guide.locator(".document-line").count(),0);
  await click("최신 파일 1줄부터 열기");
  await guide.getByRole("button",{name:"1줄 선택",exact:true}).waitFor();
  assert.match(await guide.locator("pre").first().innerText(),/^추가된 머리말/);
  await back();
  await rm(file);
  await approve();
  await guide.getByRole("alert").filter({hasText:"경로를 찾을 수 없습니다"}).waitFor();
  assert.equal(await guide.locator(".document-line").count(),0);
  await writeFile(file,original);
  await click("다시 읽기");
  await guide.getByText("79–80줄 · 범위 직접 입력",{exact:true}).waitFor();
  assert.match((await chosen.allTextContents()).join("\n"),/승인 결정:.*하루 한 번, 무료/);
  assert.deepEqual(pageErrors,[]);
});

test("달빛 여관 귀환의 초안과 승인 결정을 양쪽 검색 결과에서 대조하고 원문을 연다", {timeout:60_000}, async t => {
  const topic = "달빛 여관 귀환";
  const inputs = [];
  const fixture = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const {input} = JSON.parse(Buffer.concat(chunks));
    inputs.push(input);
    // The draft deliberately scores highest: similarity is not approval.
    const vectors = input.map((text,i) => i === 0 || text.includes("초안 제안:") ? [1,0] :
      text.includes("승인 결정:") ? [0.9,0.1] : [0,1]);
    res.writeHead(200, {"content-type":"application/json"}).end(JSON.stringify({
      data:vectors.map((embedding,index) => ({index,embedding})),
    }));
  });
  fixture.listen(0,"127.0.0.1");
  await once(fixture,"listening");
  t.after(() => new Promise(done => fixture.close(done)));
  const port = fixture.address().port;
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t,port);
  const api = async (method,path,data) => {
    const response = await page.request.fetch(base + path, {method, data, headers:{authorization:`Bearer ${token}`}});
    assert.ok(response.ok(), `${path} ${response.status()}`);
    return response.json();
  };
  const connection = await api("PUT","/api/settings/connections/custom",{revision:0,defaultModel:"",baseUrl:`http://127.0.0.1:${port}/v1/`});
  await api("PUT","/api/settings/embeddings",{provider:"custom",revision:connection.view.revision,model:"vector-test"});
  const project = await api("POST","/api/projects",{name:"게임 규칙 확인"});
  const projectPath = `/api/projects/${project.id}`;
  const {root} = await api("PUT",projectPath+"/root",{path:resolve("examples/P2-game-design"),previous:null});
  const section = (await api("GET","/api/projects")).sections.find(s => s.projectId === project.id);
  const session = await api("POST","/api/sessions",{sectionId:section.id});
  // Include two unrelated excerpts so the top three are a meaningful subset.
  for (const [path,start] of [["01-여행-초안.md",7],["02-출시-결정.md",25]]) {
    const {version} = await api("POST",projectPath+"/file",{root,path});
    await api("POST",projectPath+"/attach",{session:session.id,root,path,version,start,end:start+2});
  }
  await page.reload();
  await page.getByRole("button",{name:/파일 열기$/}).filter({hasText:"게임 규칙 확인"}).click();
  const panel = page.getByRole("dialog",{name:"프로젝트 · 파일"});
  for (const [range,statement] of [["85–86","초안 제안:"],["79–80","승인 결정:"]]) {
    await panel.getByText("파일 내용 검색",{exact:true}).click();
    await panel.getByLabel("검색 문구").fill(topic);
    await panel.getByRole("button",{name:"검색",exact:true}).click();
    const hit = panel.locator(".workspace-search li").filter({hasText:statement});
    await hit.getByRole("button",{name:range+"줄 함께 열기"}).click();
    await panel.getByRole("button",{name:"현재 대화에 첨부"}).click();
    await panel.getByText(range+"줄을 첨부했습니다.",{exact:true}).waitFor();
  }
  await panel.getByRole("button",{name:panelCloseName}).click();
  await page.getByRole("button",{name:"첨부 자료 4개"}).click();
  await page.getByRole("button",{name:"문구·의미 검색 비교"}).click();
  const comparison = page.getByRole("dialog",{name:"문구·의미 검색 비교"});
  for (const checkbox of await comparison.getByRole("checkbox").all()) await checkbox.check();
  const literal = comparison.locator(".comparison-results ul");
  const semantic = comparison.locator(".comparison-results ol");
  const source = page.getByRole("dialog",{name:"근거 원문",exact:true});
  for (const query of [topic, "달빛 여관 귀환 요금과 하루 이용 횟수는?"]) {
    await comparison.getByLabel("비교 질문").fill(query);
    await comparison.getByRole("button",{name:"승인하고 검색 비교"}).click();
    await semantic.locator("li").nth(3).waitFor();
    await comparison.getByRole("heading",{name:"문구 일치"}).and(page.locator(":focus")).waitFor();
    if (query === topic) {
      assert.equal(await literal.locator("li").count(),2);
      await literal.getByText(/하루 세 번까지.*은화 20닢/).waitFor();
    } else await comparison.getByText("질문과 일치하는 문구가 없습니다.").waitFor();
    const top = (await semantic.locator("li").allTextContents()).slice(0,3);
    assert.ok(top.some(row => row.includes("초안 제안:")));
    assert.ok(top.some(row => row.includes("승인 결정:")));
    for (const list of query === topic ? [literal,semantic] : [semantic]) {
      const approved = list.locator("li").filter({hasText:"승인 결정:"});
      await approved.getByRole("button",{name:/79–80줄 원문 열기/}).click();
      await source.getByRole("heading",{name:"기록한 근거 · 79–80줄"}).waitFor();
      assert.match(await source.locator("pre").innerText(), /승인 결정:.*하루 한 번, 무료/);
      await source.getByRole("button",{name:"근거 원문 닫기"}).click();
    }
  }
  assert.deepEqual(inputs.map(batch => batch.length),[5,5]);
  assert.deepEqual(pageErrors,[]);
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
