import { WebSocketServer } from "ws";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { EventEmitter, once } from "node:events";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { extensionStopReason } from "../dist/packages/contracts/src/extensions.js";
import { panelCloseName, projectAction, reachSidebar, startSectionChat, openBrowserWorkspace, prepareBrowserWorkspace, checkFirstReads, expectDraftRestoreWarning, openSidebar, closeSidebar, openPanelPage, openProjectMaterials, openComposerSource, checkFolderStatus, openFolderReadOptions, chooseReplyAction } from "./fixtures/browser-workspace.mjs";

async function reviewWorkspace(t) {
  const head="a".repeat(40),baseSha="b".repeat(40);
  const state={calls:0,hold:"",current:head,pause:false};
  const fixture=createServer((req,res)=>{
    state.calls++;
    assert.equal(req.headers.authorization,undefined);
    if(req.url==="/github/repos/team/demo/pulls/347") {
      if(state.pause) return;
      return res.end(JSON.stringify({base:{sha:baseSha},head:{sha:state.current}}));
    }
    if(req.url==="/github/repos/team/demo/compare/"+baseSha+"..."+head && req.headers.accept==="application/vnd.github.diff")
      return res.end("diff --git a/demo b/demo\n+approved change\n"+(state.hold?"+hold-open "+state.hold+"\n":""));
    res.writeHead(404).end();
  });
  fixture.listen(0,"127.0.0.1");await once(fixture,"listening");
  t.after(()=>{fixture.closeAllConnections();fixture.close();});
  const {page,base,token,pageErrors,start,stop}=await openBrowserWorkspace(t,fixture.address().port);
  const headers={authorization:"Bearer "+token};
  const post=(path,data)=>page.request.post(base+path,{headers,data});
  const get=async path=>(await page.request.get(base+path,{headers})).json();
  const project=await (await post("/api/projects",{name:"소스 검토"})).json();
  const section=await (await post("/api/projects/"+project.id+"/sections",{name:"출시"})).json();
  const session=await (await post("/api/sessions",{sectionId:section.id})).json();
  const path="/api/projects/"+project.id+"/sections/"+section.id+"/web-links";
  const link=await (await post(path,{name:"검토할 PR",url:"https://github.com/team/demo/pull/347"})).json();
  const endpoint=path+"/"+link.id+"/codex";
  const preview={preview:true,session:session.id,revision:link.revision,sectionRevision:session.sectionRevision??0};
  await page.reload();
  const button=name=>page.getByRole("button",{name,exact:true});
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  const dialog=page.getByRole("dialog",{name:"Codex PR 검토"});
  const again=async(mode,pause=false)=>{
    state.hold=mode;
    const plan=await (await post(endpoint,preview)).json();
    state.pause=pause;
    const response=await post(endpoint,{approved:true,ticket:plan.ticket});
    assert.equal(response.status(),202);
    return (await response.json()).id;
  };
  const until=async (status,timeout=10000)=>{
    const deadline=Date.now()+timeout;
    while(Date.now()<deadline){
      const row=(await get(endpoint))[0];
      if(row?.status===status) return row;
      await new Promise(resolve=>setTimeout(resolve,60));
    }
    assert.fail("Expected "+status+", got "+(await get(endpoint))[0]?.status);
  };
  return {page,base,pageErrors,start,stop,post,get,head,state,path,endpoint,preview,button,draft,dialog,again,until,section};
}

test("섹션의 공개 PR을 한 번 검토하고 작업 목록과 재시작 후에 같은 근거로 돌아온다",{timeout:55000},async t=>{
  const {page,base,pageErrors,start,stop,post,get,head,state,endpoint,preview,button,draft,dialog,again,until}=await reviewWorkspace(t);
  await draft.fill("미전송 초안");
  await button("프로젝트 자료 바로가기").click();
  await button("Codex 검토").click();
  await button("변경분 확인").waitFor();
  assert.equal(state.calls,0);
  const prepared=page.waitForResponse(r=>r.request().method()==="POST" && r.url()===base+endpoint);
  await button("변경분 확인").click();
  const {ticket}=await (await prepared).json();
  const diff=page.getByLabel("전송할 PR 변경분");
  await diff.waitFor();
  assert.match(await diff.inputValue(),/approved change/);
  assert.deepEqual(await get(endpoint),[]);
  const approval={approved:true,ticket};
  assert.equal((await post(endpoint,{...approval,diff:"other"})).status(),400);
  await page.setViewportSize({width:320,height:780});
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await button("한 번 검토 요청").click();
  await dialog.getByText("승인한 변경분 검토 완료",{exact:true}).waitFor();
  assert.equal((await post(endpoint,approval)).status(),409);
  await page.keyboard.press("Escape");
  await page.setViewportSize({width:1280,height:820});
  assert.equal(await draft.inputValue(),"미전송 초안");
  const rows=await get(endpoint);
  assert.equal(rows.length,1);
  assert.equal(rows[0].status,"completed");
  assert.equal(rows[0].head,head);
  const digest=rows[0].digest;
  const tasks=await get("/api/tasks?include=media");
  assert.ok(!JSON.stringify(tasks).includes("승인한 변경분 검토 완료"));
  assert.equal(tasks.prReviews[0].id,rows[0].id);
  assert.equal((await get("/api/tasks")).prReviews,undefined);
  const stale=await (await post(endpoint,preview)).json();
  state.current="c".repeat(40);
  await post(endpoint,{approved:true,ticket:stale.ticket});
  await until("changed");
  state.current=head;
  await again("wait");await until("writing");
  const before=state.calls;
  await stop();await start(Number(new URL(base).port));await page.reload();
  assert.deepEqual((await get(endpoint)).map(r=>r.status),["unknown","changed","completed"]);
  const [unknown,changed,done]=await get(endpoint);
  assert.equal(unknown.head,done.head);
  assert.notEqual(unknown.digest,done.digest);
  assert.deepEqual([unknown.taskId,changed.taskId,done.taskId],[unknown.id,done.id,done.id]);
  const lost=(await get(endpoint))[0];
  const restored=await (await post(endpoint,{refresh:true,run:lost.id})).json();
  assert.equal(restored[0].status,"unknown");
  assert.equal(restored[0].remote,undefined);
  await button("작업 목록").click();
  await page.getByRole("button",{name:/검토 완료 · team\/demo\/pull\/347/}).click();
  await dialog.getByText("승인한 변경분 검토 완료",{exact:true}).waitFor();
  await dialog.getByText(/검토 근거 ·/).click();
  await dialog.getByText(digest,{exact:true}).waitFor();
  const attempts=dialog.getByLabel("같은 변경분의 검토 시도");
  assert.equal(await attempts.inputValue(),done.id);
  assert.equal(await attempts.locator("option").count(),2);
  await attempts.selectOption(changed.id);
  await dialog.getByText(/검토 대상 또는 연결이 바뀌었습니다/).waitFor();
  assert.equal(await dialog.getByText("승인한 변경분 검토 완료",{exact:true}).count(),0);
  assert.equal(await dialog.getByText(digest,{exact:true}).isVisible(),false);
  await attempts.selectOption(done.id);
  await button("원래 대화로").click();
  await draft.waitFor();
  assert.equal(state.calls,before);
  assert.deepEqual(pageErrors,[]);
});

test("공개 PR 검토 시도를 바꾸면 해당 대화와 근거로 돌아가고 다시 전송하지 않는다",{timeout:55000},async t=>{
  const {page,pageErrors,post,get,state,endpoint,preview,button,draft,dialog,again,until,section}=await reviewWorkspace(t);
  const original=preview.session;
  const first=await again("");
  await until("completed");
  const chat=await (await post("/api/sessions",{sectionId:section.id})).json();
  preview.session=chat.id;
  const second=await again("");
  await until("completed");
  assert.deepEqual((await get(endpoint)).map(row=>[row.taskId,row.attemptNumber,row.session]),
    [[first,2,chat.id],[first,1,original]]);
  await page.evaluate(id=>sessionStorage.setItem("ags-session",id),original);
  await page.reload();
  await draft.fill("미전송 초안");
  assert.equal(await page.evaluate(()=>sessionStorage.getItem("ags-session")),original);
  await button("프로젝트 자료 바로가기").click();
  await button("Codex 검토").click();
  const attempts=dialog.getByLabel("같은 변경분의 검토 시도");
  await attempts.waitFor();
  assert.equal(await attempts.inputValue(),second);
  await button("변경분 확인").click();
  await dialog.getByText(/같은 변경분의 최근 요청은 2차/).waitFor();
  await dialog.getByRole("button",{name:"취소",exact:true}).click();
  const before=state.calls;
  await page.keyboard.press("Escape");
  await button("작업 목록").click();
  await page.getByRole("button",{name:/검토 완료 · team\/demo\/pull\/347.*1차/}).click();
  await attempts.waitFor();
  assert.equal(await attempts.inputValue(),first);
  await page.setViewportSize({width:320,height:780});
  await attempts.selectOption(second);
  await dialog.getByText(/검토 근거 ·/).click();
  await dialog.getByText(second,{exact:true}).waitFor();
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await button("원래 대화로").click();
  await page.waitForFunction(id=>sessionStorage.getItem("ags-session")===id,chat.id);
  assert.equal(state.calls,before);
  assert.equal((await get(endpoint)).length,2);
  assert.deepEqual(pageErrors,[]);
});

test("공개 PR 검토 재접속은 접수 응답이 누락돼도 전송하지 않고 원래 턴 종료를 기다린다",{timeout:45000},async t=>{
  const {page,base,pageErrors,get,post,path,endpoint,button,draft,dialog,state}=await reviewWorkspace(t);
  state.hold="reconnect";
  let offline=false,approved=0,run="";
  const checks=[];
  await page.route(base+endpoint,async route=>{
    const request=route.request();
    if(offline) return route.abort("connectionfailed");
    if(request.method()==="POST"){
      const body=request.postDataJSON();
      if(body.approved){
        approved++;
        const accepted=await route.fetch();
        assert.equal(accepted.status(),202);
        run=(await accepted.json()).id;
        return route.abort("connectionreset");
      }
      if(body.refresh) checks.push(body);
    }
    await route.continue();
  });
  await draft.fill("미전송 초안");
  await button("프로젝트 자료 바로가기").click();
  await button("Codex 검토").click();
  await button("변경분 확인").click();
  await button("한 번 검토 요청").click();
  await dialog.getByText(/Codex 상태를 확인하지 못했습니다/).waitFor();
  assert.equal(approved,1);
  const before=state.calls;
  const other=await (await post(path,{name:"다른 PR",url:"https://github.com/team/demo/pull/348"})).json();
  assert.equal((await post(path+"/"+other.id+"/codex",{refresh:true,run})).status(),409);
  assert.equal((await post(endpoint,{refresh:true,run,threadId:"other"})).status(),400);
  const rows=await get(endpoint);
  assert.equal(rows[0].remote,"unavailable");
  assert.doesNotMatch(JSON.stringify(rows),/private-|thread-123|turn-456/);
  offline=true;
  await dialog.getByText(/연결이 끊겼습니다/).waitFor();
  assert.ok(await button("검토 중단").isDisabled());
  offline=false;
  await dialog.getByText("Codex 검토 중",{exact:true}).waitFor();
  assert.equal(state.calls,before);
  assert.equal((await get(endpoint))[0].remote,"active");
  assert.equal((await get("/api/tasks")).prApprovalCount,undefined);
  await page.setViewportSize({width:320,height:780});
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await button("상태 다시 확인").click();
  await dialog.getByText(/Codex가 대기 중입니다/).waitFor();
  assert.equal((await get(endpoint))[0].result,undefined);
  await page.evaluate(()=>window.dispatchEvent(new Event("online")));
  await dialog.getByText("승인한 변경분 검토 완료",{exact:true}).waitFor();
  const done=await get(endpoint);
  assert.deepEqual(done.map(r=>[r.id,r.status,r.remote]),[[run,"completed",undefined]]);
  assert.doesNotMatch(JSON.stringify(done),/private-|thread-123|turn-456/);
  assert.deepEqual(checks,Array(4).fill({refresh:true,run}));
  assert.equal(approved,1);
  assert.equal(state.calls,before+1); // Only the final commit comparison.
  await page.keyboard.press("Escape");
  assert.equal(await draft.inputValue(),"미전송 초안");
  assert.deepEqual(pageErrors,[]);
});

test("공개 PR 검토의 연속 권한 요청을 한 건씩 거절하고 중단·재시작 시 옛 요청을 폐기한다",{timeout:55000},async t=>{
  const {page,base,pageErrors,start,stop,post,get,path,endpoint,button,draft,dialog,again,until}=await reviewWorkspace(t);
  const run=await again("ask-access");
  await draft.fill("미전송 초안");
  await button("작업 목록").locator(".task-count").filter({hasText:/^1$/}).waitFor();
  const first=(await get(endpoint))[0];
  assert.equal(first.requests.length,1);
  const decline=first.requests[0].id;
  assert.notEqual(decline,run);
  const compact=await get("/api/tasks"),expanded=await get("/api/tasks?include=media");
  assert.equal(compact.prApprovalCount,1);
  assert.equal(compact.prReviews,undefined);
  assert.equal(expanded.prReviews[0].requestCount,1);
  assert.ok(!JSON.stringify(expanded).includes(decline));
  assert.doesNotMatch(JSON.stringify([first,compact,expanded]),/private-|thread-123|turn-456/);
  const other=await (await post(path,{name:"다른 PR",url:"https://github.com/team/demo/pull/348"})).json();
  assert.equal((await post(path+"/"+other.id+"/codex",{run,decline})).status(),409);
  assert.equal((await post(endpoint,{run,decline,decision:"accept"})).status(),400);
  assert.equal((await post(endpoint,{run,decline:run})).status(),409);
  await button("작업 목록").click();
  await page.getByRole("button",{name:/Codex 권한 요청 1건 · team\/demo\/pull\/347/}).click();
  await page.setViewportSize({width:320,height:780});
  await dialog.getByText("요청 1 · 명령 실행").waitFor();
  await dialog.getByText("Codex 검토 중",{exact:true}).waitFor();
  assert.equal((await get(endpoint))[0].requests[0].id,decline);
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await button("요청 1 거절하고 계속").click();
  await dialog.getByText("요청 2 · 네트워크 접근 · 파일 읽기").waitFor();
  assert.doesNotMatch(await dialog.innerText(),/private-/);
  assert.equal((await post(endpoint,{run,decline})).status(),409);
  assert.equal((await get("/api/tasks")).prApprovalCount,1);
  await button("요청 2 거절하고 계속").click();
  await dialog.getByText("승인한 변경분 검토 완료",{exact:true}).waitFor();
  assert.equal((await get("/api/tasks")).prApprovalCount,undefined);
  assert.equal((await get(endpoint))[0].requests,undefined);
  await button("원래 대화로").click();
  assert.equal(await draft.inputValue(),"미전송 초안");
  await page.setViewportSize({width:1280,height:820});
  const interrupted=await again("ask-access");
  await button("프로젝트 자료 바로가기").click();
  await button("Codex 검토").first().click();
  await dialog.getByText("요청 1 · 명령 실행").waitFor();
  assert.equal(await dialog.getByLabel("같은 변경분의 검토 시도").count(),0);
  const old=(await get(endpoint))[0].requests[0].id;
  await button("검토 중단").click();
  await button("중단 요청").click();
  await until("interrupted");
  assert.equal((await post(endpoint,{run:interrupted,decline:old})).status(),409);
  assert.equal((await get("/api/tasks")).prApprovalCount,undefined);
  await page.keyboard.press("Escape");
  const lost=await again("ask-access");
  await until("reviewing");
  await button("프로젝트 자료 바로가기").click();
  await button("Codex 검토").first().click();
  await dialog.getByText("요청 1 · 명령 실행").waitFor();
  const stale=(await get(endpoint))[0].requests[0].id;
  await stop();await start(Number(new URL(base).port));
  assert.equal((await until("unknown")).requests,undefined);
  assert.equal((await post(endpoint,{run:lost,decline:stale})).status(),409);
  assert.equal((await get("/api/tasks")).prApprovalCount,undefined);
  assert.deepEqual(pageErrors,[]);
});

test("공개 PR 검토 중단은 선택한 실행에만 적용하고 종료 확인 전에는 판정을 추측하지 않는다",{timeout:55000},async t=>{
  const {page,pageErrors,start,stop,base,state,post,get,path,endpoint,preview,button,draft,dialog,again,until}=await reviewWorkspace(t);
  const interrupt=run=>post(endpoint,{interrupt:true,run});
  const pre=await again("wait",true);
  assert.equal((await interrupt(pre)).status(),202);
  await until("interrupted");
  state.pause=false;
  const id=await again("slow-start");
  await until("reviewing");
  assert.equal((await interrupt(id)).status(),202);
  assert.equal((await interrupt(id)).status(),409);
  assert.equal((await until("interrupted")).result,undefined);
  const run=await again("wait");
  await until("writing");
  const other=await (await post(path,{name:"별도 PR",url:"https://github.com/team/demo/pull/348"})).json();
  assert.equal((await post(path+"/"+other.id+"/codex",{interrupt:true,run})).status(),409);
  assert.equal((await post(endpoint,{interrupt:true,run,turnId:"other"})).status(),400);
  assert.equal((await interrupt(id)).status(),409);
  await draft.fill("미전송 초안");
  await button("프로젝트 자료 바로가기").click();
  await button("Codex 검토").first().click();
  await button("검토 중단").click();
  await button("검토 계속").click();
  assert.equal((await get(endpoint))[0].status,"writing");
  await page.keyboard.press("Escape");
  await button("작업 목록").click();
  await page.getByRole("button",{name:/검토 의견 작성 중 · team\/demo\/pull\/347/}).click();
  await page.setViewportSize({width:320,height:780});
  await button("검토 중단").click();
  await dialog.getByText(/aaaaaaaaaa.*중단할까요/).waitFor();
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await button("중단 요청").click();
  await dialog.getByText("검토가 중단되어 판정이 없습니다.").waitFor();
  assert.equal((await interrupt(run)).status(),409);
  await button("원래 대화로").click();
  assert.equal(await draft.inputValue(),"미전송 초안");
  await again("no-terminal");
  const silent=await until("writing");
  assert.equal((await interrupt(silent.id)).status(),202);
  await until("checking");
  const next=await (await post(endpoint,preview)).json();
  assert.equal((await post(endpoint,{approved:true,ticket:next.ticket})).status(),409);
  const beforeTimeout=state.calls;
  assert.equal((await until("unknown",16000)).result,undefined);
  assert.equal(state.calls,beforeTimeout);
  for(const mode of ["completed-late","completion-first","disconnect","no-terminal"]){
    const active=await again(mode);
    await until("writing");
    assert.equal((await interrupt(active)).status(),202);
    if(mode==="disconnect") assert.equal((await until("unknown")).result,undefined);
    else if(mode!=="no-terminal") assert.equal((await until("completed")).result.verdict,"no_findings");
    else {
      await until("checking");
      const before=state.calls;
      await stop();await start(Number(new URL(base).port));
      assert.equal((await until("unknown")).result,undefined);
      assert.equal((await interrupt(active)).status(),409);
      assert.equal(state.calls,before);
    }
  }
  assert.deepEqual(pageErrors,[]);
});

test("입력창 최근 자료는 현재 원문을 확인한 뒤에만 선택 범위를 첨부한다", async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer "+token};
  const post = async (path,data) => {
    const response = await page.request.post(base+"/api/"+path,{headers,data});
    assert.ok(response.ok(),path);
    return response.json();
  };
  const {id} = await post("projects",{name:"도서관"});
  const section = await post(`projects/${id}/sections`,{name:"개관"});
  const session = await post("sessions",{sectionId:section.id});
  const folder = await mkdtemp(join(tmpdir(),"ags-recent-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const path = "안내.md";
  await writeFile(join(folder,path),"공지\n구관\n열 시\n문의");
  const response = await page.request.put(`${base}/api/projects/${id}/root`,{headers,data:{previous:null,path:folder}});
  const {root} = await response.json();
  const {version} = await post(`projects/${id}/file`,{root,path,start:1});
  await post(`projects/${id}/attach`,{root,path,start:2,end:3,session:session.id,version});
  await writeFile(join(folder,path),"공지\n신관\n두 시\n문의");
  await page.reload();
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("확인할 시간");
  const calls = [];
  page.on("request",req=>{
    const action = new URL(req.url()).pathname.split("/").pop();
    if (["activity","entries","file","attach","chat","workspace-read"].includes(action)) calls.push(action);
  });
  const button = (name,scope=page)=>scope.getByRole("button",{name,exact:true});
  const menu = page.getByRole("dialog",{name:"자료 추가",exact:true});
  const add = button("자료 추가");
  await button("프로젝트 자료 바로가기").waitFor();
  await add.click();
  await button("파일 줄 첨부",menu).waitFor();
  assert.equal(await menu.getByRole("button").count(),2);
  assert.ok(await button("최근 자료 · 즐겨찾기",menu).isVisible());
  assert.deepEqual(calls,[]);
  await page.keyboard.press("Escape");
  await button("작업 바로가기 설정").click();
  await page.getByRole("checkbox",{name:"프로젝트 자료",exact:true}).uncheck();
  await button("설정 닫기").click();
  await openComposerSource(page,"프로젝트 자료");
  await page.getByRole("dialog",{name:"프로젝트 자료",exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await add.and(page.locator(":focus")).waitFor();
  await page.setViewportSize({width:320,height:670});
  await openComposerSource(page,"최근 자료 · 즐겨찾기");
  const recent = button("안내.md · 2–3줄",menu);
  await recent.waitFor();
  assert.deepEqual(calls,["activity"]);
  assert.ok(await menu.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await recent.click();
  const picker = page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부"});
  await picker.getByText("신관",{exact:true}).first().waitFor();
  await picker.getByText("2–3줄 · 범위 직접 입력",{exact:true}).waitFor();
  assert.deepEqual(calls,["activity","file"]);
  await button("현재 대화에 첨부",picker).click();
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"확인할 시간");
  assert.deepEqual(calls,["activity","file","attach"]);
  const refs = await (await page.request.get(`${base}/api/sessions/${session.id}/references`,{headers})).json();
  assert.deepEqual(refs.map(r=>[r.start,r.end,r.text]),[[2,3,"구관\n열 시"],[2,3,"신관\n두 시"]]);
  await openComposerSource(page,"최근 자료 · 즐겨찾기");
  await recent.waitFor();
  assert.equal(await recent.count(),1);
  const next = join(folder,"new");
  await mkdir(next);
  await writeFile(join(next,path),"다른 폴더\n다른 위치\n다른 시간");
  const changed = await page.request.put(`${base}/api/projects/${id}/root`,{headers,data:{previous:root,path:next}});
  assert.ok(changed.ok());
  await recent.click();
  await picker.getByRole("alert").filter({hasText:"연결 폴더가 바뀌었습니다"}).waitFor({timeout:3000});
  assert.deepEqual(calls,["activity","file","attach","activity"]);
  await page.keyboard.press("Escape");
  await add.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"확인할 시간");
  assert.deepEqual(pageErrors,[]);
});

for (const [tab,width] of [["파일",1280], ["검색",360]]) {
  test(`프로젝트 자료 다시 열기는 ${tab}의 폴더·페이지·파일 초점만 복원하고 원문은 읽지 않는다`, async t=>{
    const {page,base,token,pageErrors}=await openBrowserWorkspace(t);
    const folder=await mkdtemp(join(tmpdir(),"ags-material-return-"));
    t.after(()=>rm(folder,{recursive:true,force:true}));
    const nested=join(folder,"원고");
    await mkdir(nested);
    await Promise.all(Array.from({length:140},(_,i)=>writeFile(join(nested,`draft-${100+i}.md`),"수정 전")));
    const request=async(method,path,data)=>{
      const response=await page.request.fetch(`${base}/api/${path}`,{method,headers:{authorization:"Bearer "+token},data});
      assert.ok(response.ok(),path);
      return response.json();
    };
    const {id}=await request("POST","projects",{name:"자료 복귀"});
    const project=`projects/${id}`;
    const section=await request("POST",project+"/sections",{name:"교정"});
    const session=await request("POST","sessions",{sectionId:section.id});
    await request("PUT",project+"/root",{previous:null,path:folder});
    await page.setViewportSize({width,height:690});
    await page.reload();
    await page.waitForFunction(id=>sessionStorage.getItem("ags-session")===id,session.id);
    const dialog=page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
    const button=(name,scope=dialog)=>scope.getByRole("button",{name,exact:true});
    const list=dialog.getByRole("region",{name:tab==="검색"?"검색 결과 목록":"파일 목록",exact:true});
    const directory=tab==="검색"?list.getByRole("region",{name:"연결된 폴더"}):list;
    const close=async()=>{
      await page.keyboard.press("Escape");
      await dialog.waitFor({state:"hidden"});
    };
    const writes=[];
    page.on("request",r=>{
      if(r.method()!=="GET" && !/\/(context-preview|materials)$/.test(r.url())) writes.push(new URL(r.url()).pathname);
    });
    await openProjectMaterials(page);
    await button(tab).click();
    await button(tab==="검색"?"원고":"원고/",directory).click();
    await button("다음 목록",directory).click();
    const item=button("draft-235.md",directory);
    await item.focus();
    const scroll=await list.evaluate(el=>el.scrollTop);
    assert.ok(scroll>0);
    await item.press("Enter");
    await dialog.getByText("수정 전",{exact:true}).waitFor();
    await close();
    await writeFile(join(nested,"draft-235.md"),"수정 후");
    const activity=()=>request("GET",project+"/activity");
    const before=await activity();
    writes.length=0;
    await openProjectMaterials(page);
    await item.and(page.locator(":focus")).waitFor({timeout:3500});
    assert.equal(await item.getAttribute("aria-current"),"true");
    assert.equal(await list.evaluate(el=>el.scrollTop),scroll);
    assert.equal(await dialog.locator(".material-reader").count(),0);
    assert.deepEqual(writes,[]);
    assert.deepEqual(await activity(),before);
    await item.press("Enter");
    await dialog.getByText("수정 후",{exact:true}).waitFor();
    if (width<760) {
      await button("목록으로").click();
      await item.and(page.locator(":focus")).waitFor();
    }
    await close();
    await rm(join(nested,"draft-235.md"));
    writes.length=0;
    await openProjectMaterials(page);
    await button("draft-236.md",directory).waitFor();
    assert.equal(await directory.locator("[aria-current]").count(),0);
    assert.deepEqual(writes,[]);
    await button("draft-236.md",directory).click();
    await dialog.getByText("수정 전",{exact:true}).waitFor();
    await close();
    await rm(nested,{recursive:true});
    await writeFile(join(folder,"새 문서.md"),"새 문서");
    await openProjectMaterials(page);
    await button("새 문서.md",dialog.getByRole("region",{name:"연결된 폴더"})).waitFor();
    assert.equal(await dialog.getByRole("alert").count(),0);
    if (tab==="검색") {
      await writeFile(join(folder,"회의록.md"),"확인할 내용\n".repeat(60));
      const search=dialog.getByLabel("검색 문구");
      await search.fill("확인할 내용");
      await button("파일 검색").click();
      await list.getByRole("button",{name:/회의록.md/}).last().click();
      await dialog.locator(".material-reader:visible").waitFor();
      await close();
      await openProjectMaterials(page);
      await search.and(page.locator(":focus")).waitFor({timeout:3000});
      assert.equal(await search.inputValue(),"");
    }
    await close();
    assert.deepEqual(pageErrors,[]);
  });
}

test("자료 위치보다 직접 고른 탭이 우선하며 연결 변경·해제와 새로고침은 이전 경로를 버린다", async t=>{
  const {page,base,token,pageErrors}=await openBrowserWorkspace(t);
  const folder=await mkdtemp(join(tmpdir(),"ags-material-scope-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const other=join(folder,"다른 작업");
  await mkdir(other);
  for (const dir of [folder,other]) await writeFile(join(dir,"교정.md"),"원문");
  const headers={authorization:"Bearer "+token};
  const {id}=await (await page.request.post(base+"/api/projects",{headers,data:{name:"작업 위치"}})).json();
  const project=`${base}/api/projects/${id}`;
  const {sections}=await (await page.request.get(base+"/api/projects",{headers})).json();
  const sectionId=sections.find(s=>s.projectId===id).id;
  const link=async(previous,path)=>(await (await page.request.put(project+"/root",{headers,data:{previous,path}})).json()).root;
  const root=await link(null,folder);
  const {rootKey}=await (await page.request.get(project+"/materials",{headers})).json();
  const restore=data=>page.request.post(project+"/materials",{headers,data});
  assert.equal((await restore({path:"",offset:0})).status(),409);
  assert.equal((await restore({rootKey,path:"",offset:-1})).status(),400);
  assert.equal((await restore({rootKey,path:"..",offset:0})).status(),403);
  await page.request.post(base+"/api/sessions",{headers,data:{sectionId}});
  await page.reload();
  const dialog=page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  const tab=name=>dialog.getByRole("button",{name,exact:true});
  const file=tab("교정.md");
  const close=async()=>{
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
  };
  const choose=async()=>{
    await tab("파일").click();
    await file.click();
    await dialog.getByText("원문",{exact:true}).waitFor();
    await close();
  };
  await openProjectMaterials(page);
  await choose();
  const {promise,resolve:release}=Promise.withResolvers();
  await page.route(project+"/materials",async route=>{
    const response=await route.fetch();
    await promise;
    await route.fulfill({response});
  },{times:1});
  const pending=page.waitForRequest(r=>r.url()===project+"/materials" && r.method()==="POST");
  await openProjectMaterials(page);
  await pending;
  await tab("웹 링크").click();
  release();
  await dialog.getByRole("region",{name:"작업 폴더"}).getByText(root,{exact:true}).waitFor();
  assert.equal(await tab("웹 링크").getAttribute("aria-pressed"),"true");
  await choose();
  const restores=[];
  page.on("request",r=>{ if(r.url()===project+"/materials" && r.method()==="POST") restores.push(r.postData()); });
  const replacement=await link(root,other);
  assert.equal((await restore({rootKey,path:"",offset:0})).status(),409);
  await openProjectMaterials(page);
  await dialog.getByLabel("검색 문구").and(page.locator(":focus")).waitFor();
  assert.equal(await file.getAttribute("aria-current"),null);
  await choose();
  await page.reload();
  await openProjectMaterials(page);
  await dialog.getByLabel("검색 문구").and(page.locator(":focus")).waitFor();
  await choose();
  await link(replacement,null);
  await openProjectMaterials(page);
  await tab("작업 폴더 연결").waitFor();
  assert.equal(await tab("웹 링크").getAttribute("aria-pressed"),"true");
  assert.deepEqual(restores,[]);
  assert.deepEqual(pageErrors,[]);
});

test("프로젝트 자료에서 파일과 첨부를 읽고 웹 링크를 오가도 줄 선택과 쓰던 초안이 남는다", async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer "+token};
  const post = async (path,data) => (await page.request.post(`${base}${path}`,{headers,data})).json();
  const {id} = await post("/api/projects",{name:"전시 준비"});
  const section = await post(`/api/projects/${id}/sections`,{name:"교정"});
  const session = await post("/api/sessions",{sectionId:section.id});
  await post(`/api/projects/${id}/sections/${section.id}/web-links`,{name:"출판 지침",url:"https://example.org/guide"});
  const folder = await mkdtemp(join(tmpdir(),"ags-materials-"));
  t.after(() => rm(folder,{recursive:true,force:true}));
  await Promise.all(Array.from({length:32},(_,i)=>writeFile(join(folder,`표기-${i}.md`),"배포 전 확인\n오후 두 시 개막\n문의처")));
  const connected = await page.request.put(`${base}/api/projects/${id}/root`,{headers,data:{previous:null,path:folder,writable:false}});
  assert.ok(connected.ok());
  await page.reload();
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("출판할 문구를 다듬어 주세요.");
  const requests = [];
  page.on("request",req=>{
    if (!req.url().startsWith(`${base}/`) || (req.method()!=="GET" && !req.url().endsWith("/context-preview")))
      requests.push(new URL(req.url()).pathname.split("/").pop());
  });
  const button = (name,root=page)=>root.getByRole("button",{name,exact:true});
  const dialog = page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  const choose = name=>button(name,dialog).click();
  await button("프로젝트 자료 바로가기").click({timeout:3000});
  await dialog.getByLabel("검색 문구").and(page.locator(":focus")).waitFor({timeout:2500});
  assert.deepEqual(requests,[]);
  await choose("웹 링크");
  await dialog.getByRole("link",{name:/출판 지침/}).waitFor();
  assert.deepEqual(requests,[]);
  await choose("파일");
  const list = dialog.locator(".material-list:visible");
  const detail = dialog.locator(".material-detail:visible");
  const item = button("표기-9.md",list);
  await item.waitFor();
  await item.focus();
  const scroll = await list.evaluate(el=>el.scrollTop);
  assert.ok(scroll>0);
  await item.press("Enter");
  await button("2줄 선택",detail).click();
  const left = await list.boundingBox(),right = await detail.boundingBox();
  assert.ok(left.x+left.width<=right.x+1);
  await choose("웹 링크");
  await dialog.getByRole("link",{name:/출판 지침/}).waitFor();
  await choose("파일");
  await detail.getByText("2줄 · 범위 직접 입력",{exact:true}).waitFor();
  assert.equal(await list.evaluate(el=>el.scrollTop),scroll);
  assert.deepEqual(requests,["entries","file"]);
  await page.setViewportSize({width:360,height:740});
  assert.equal(await list.count(),0);
  await choose("목록으로");
  await item.and(page.locator(":focus")).waitFor();
  assert.ok(await list.evaluate(el=>el.scrollTop>0));
  await item.press("Enter");
  await detail.getByText("2줄 · 범위 직접 입력",{exact:true}).waitFor();
  await choose("현재 대화에 첨부");
  await dialog.getByText("2–2줄을 첨부했습니다.",{exact:true}).waitFor();
  await choose("첨부");
  await list.getByRole("button",{name:/표기-9.md/}).click();
  await detail.getByText("오후 두 시 개막",{exact:true}).waitFor();
  assert.equal(await detail.getByText(/문의처/).count(),0);
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.deepEqual(requests,["entries","file","attach"]);
  const refs=await (await page.request.get(`${base}/api/sessions/${session.id}/references`,{headers})).json();
  assert.deepEqual(refs.map(r=>[r.path,r.start,r.end]),[["표기-9.md",2,2]]);
  await writeFile(join(folder,"표기-9.md"),"배포 전 확인\n오후 네 시 개막\n문의처");
  await choose("원본 확인");
  await detail.getByText("원본 변경됨",{exact:true}).waitFor();
  assert.equal(await detail.locator("pre").innerText(),"오후 두 시 개막");
  assert.deepEqual(requests,["entries","file","attach","check"]);
  await choose("목록으로");
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  assert.equal(await draft.inputValue(),"출판할 문구를 다듬어 주세요.");
  await openProjectMaterials(page);
  await choose("첨부");
  await list.getByRole("button",{name:/표기-9.md/}).click();
  await choose("첨부 빼기");
  await button("파일에서 줄 고르기",dialog).click();
  await item.waitFor();
  await page.keyboard.press("Escape");
  await button("자료 추가").and(page.locator(":focus")).waitFor();
  await draft.press("Control+k");
  const search = page.getByRole("combobox",{name:"명령 검색"});
  await search.fill("자료 모음");
  await search.press("Enter");
  await dialog.waitFor({timeout:3000});
  await page.keyboard.press("Escape");
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"출판할 문구를 다듬어 주세요.");
  assert.deepEqual(pageErrors,[]);
});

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
  const dialog = page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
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
  const addMenu = page.getByRole("dialog",{name:"자료 추가",exact:true});
  await button("자료 추가").click();
  await button("작업 폴더 연결",addMenu).waitFor();
  assert.equal(await button("최근 자료 · 즐겨찾기",addMenu).count(),0);
  await page.keyboard.press("Escape");
  const rail = button("프로젝트 자료 바로가기");
  await rail.click({timeout:3000});
  await button("작업 폴더 연결",local).waitFor();
  await git.getByText("고정본 · aaaaaaaaaa",{exact:true}).waitFor();
  await git.getByText("인증 없이 대조",{exact:true}).waitFor();
  await git.getByRole("link",{name:/확정 안내/}).waitFor();
  await web.getByRole("link",{name:/작업 중인 안내/}).waitFor();
  await web.getByRole("link",{name:/전시 일정/}).waitFor();
  assert.equal(await button("최신본 대조",dialog).count(),1);
  assert.equal(await button("최신본 대조",web).count(),0);
  await button("검색",dialog).click();
  await dialog.getByText("작업 폴더를 연결하면 파일 내용을 검색할 수 있습니다.").waitFor();
  await button("개념 안내도",dialog).click();
  await dialog.getByText("작업 폴더의 INDEX.md에서 개념 안내도를 시작합니다.").waitFor();
  await button("작업 폴더 연결",local).waitFor();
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
  assert.equal(await button("연결 폴더 변경",addMenu).count(),0);
  await button("프로젝트 자료",addMenu).click();
  await local.getByText("승인 후 저장",{exact:true}).waitFor();
  await dialog.getByLabel("검색 문구").and(page.locator(":focus")).waitFor();
  await button("웹 링크",dialog).click();
  await git.getByRole("link").waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  const more = button("확정 안내 링크 옵션",git);
  await more.click({timeout:3000});
  await button("발췌 가져오기",git).waitFor();
  await page.keyboard.press("Escape");
  await more.and(page.locator(":focus")).waitFor();
  assert.equal(await dialog.isVisible(),true);
  assert.deepEqual(calls,[]);
  await button("파일",dialog).click();
  await button("교정.md",dialog).waitFor();
  await button("프로젝트 자료 닫기",dialog).click();
  const panel = page.getByRole("dialog",{name:"프로젝트 · 파일",exact:true});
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
  await openProjectMaterials(page);
  const button = name => page.getByRole("button",{name,exact:true});
  await button("최신본 대조").waitFor({timeout:5000});
  assert.deepEqual(calls,[]);
  await button("최신본 대조").click();
  const dialog = page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  await dialog.getByText("문서 변경됨",{exact:true}).waitFor();
  assert.equal(await dialog.locator(".removed").innerText(),"− 초안");
  assert.equal(await dialog.locator(".added").innerText(),"+ 확정");
  assert.equal(calls.length,3);
  await dialog.getByText("최신본 전체 보기").click();
  assert.equal(await dialog.locator("img").count(),0);
  assert.ok((await dialog.getByRole("link",{name:/최신본/}).getAttribute("href")).includes(head));
  await stop(); await start(Number(new URL(base).port)); await page.reload();
  await page.setViewportSize({width:375,height:812});
  await openProjectMaterials(page);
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
  await button("프로젝트 자료 닫기").click();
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
  const dialog=page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  const preview=page.getByRole("dialog",{name:"발췌 미리보기",exact:true});
  const button=name=>page.getByRole("button",{name,exact:true});
  const open=async()=>{
    await openProjectMaterials(page);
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
  // A matching revision alone cannot confirm the registered source or its connection.
  await page.route(base+path, route=>route.fulfill({json:[{...link,github:"disconnected"}]}), {times:1});
  await button("초안에 추가").click();
  await page.waitForFunction(()=>document.querySelector(".web-workspace:modal [role=alert]") || !document.querySelector(".web-workspace:modal"));
  assert.equal(await draft.inputValue(),"기존 초안","연결 상태가 바뀐 출처를 추가했습니다.");
  assert.match(await preview.getByRole("alert").innerText(),/출처 링크/);
  assert.equal(await preview.locator("pre").innerText(),value);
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
  const dialog=page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  await openProjectMaterials(page);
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
  await openProjectMaterials(page);
  await btn("최신본 대조").click();
  await dialog.getByText("고정본 전체 보기").click();
  await dialog.getByText("인증된 원문",{exact:true}).first().waitFor();
  await dialog.locator("details[open] pre").selectText();
  await btn("발췌 미리보기").click();
  const preview=page.getByRole("dialog",{name:"발췌 미리보기",exact:true});
  await preview.getByText(/인증된 원문/).waitFor();
  const [saved]=await (await page.request.get(base+path,{headers:{authorization:`Bearer ${token}`}})).json();
  await page.route(base+path,route=>route.fulfill({json:[{...saved,
    githubAccount:{...saved.githubAccount,id:saved.githubAccount.id+1},
  }]}),{times:1});
  await btn("초안에 추가").click();
  await preview.getByRole("alert").filter({hasText:/연결 상태/}).waitFor();
  await preview.getByText(/인증된 원문/).waitFor();
  assert.ok((await page.request.delete(`${base}${path}/${saved.id}/github`,{
    headers:{authorization:`Bearer ${token}`},data:{revision:saved.revision,approved:true},
  })).ok());
  await Promise.all([page.waitForResponse(base+path),btn("초안에 추가").click()]);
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
  await openProjectMaterials(page);
  const dialog = page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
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
  await openProjectMaterials(page);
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
  await button("프로젝트 자료 닫기").click();
  assert.equal(await draft.inputValue(),"비공개 대조 중인 초안");
  assert.deepEqual(calls,[]);
  assert.deepEqual(pageErrors,[]);
});

async function webExcerptWorkspace(t) {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer " + token};
  const post = async (url,data) => (await page.request.post(url,{headers,data})).json();
  const project = await post(base + "/api/projects",{name:"전시"});
  const sections = `${base}/api/projects/${project.id}/sections`;
  const section = await post(sections,{name:"교정"});
  const sessions = base + "/api/sessions";
  const session = await post(sessions,{sectionId:section.id});
  const links = sections + "/" + section.id + "/web-links";
  const link = await post(links,{name:"전시 안내",url:"https://example.org/guide"});
  await page.reload();
  await page.setViewportSize({width:320,height:568});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  const dialog = page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  const button = name => dialog.getByRole("button",{name,exact:true});
  const add = button("초안에 추가");
  const notice = dialog.getByRole("alert");
  const quote = "전시는 금요일에 시작합니다.\n".repeat(12).trim();
  const calls = {sessions:0, links:0, unexpected:0};
  // Draft changes also trigger a debounced local POST. Verify its destination
  // and text separately so its timing cannot turn it into an apparent write.
  let expectedDraft = "기존 교정 초안";
  const composition = sessions + "/" + session.id + "/context-preview";
  const isPreview = req => req.url() === composition && req.method() === "POST" &&
    req.postDataJSON()?.summaryOnly === true && req.postDataJSON().message === expectedDraft;
  const waitForPreview = () => page.waitForResponse(response => response.ok() && isPreview(response.request()));
  await Promise.all([waitForPreview(), draft.fill(expectedDraft)]);
  page.on("request",req=>{
    if (req.method()!=="GET") {
      if (!isPreview(req)) calls.unexpected++;
    } else if (req.url()===sessions) calls.sessions++;
    else if (req.url()===links) calls.links++;
    else if (!req.url().startsWith(base+"/")) calls.unexpected++;
  });
  async function preview() {
    await openProjectMaterials(page);
    await button("발췌 가져오기").click();
    await dialog.getByLabel("선택한 발췌").fill(quote);
    await button("미리보기").click();
    await add.waitFor();
    assert.deepEqual(calls,{sessions:0, links:1, unexpected:0});
  }
  async function retry() {
    expectedDraft = `기존 교정 초안\n\n${quote}\n출처 · 전시 안내\nhttps://example.org/guide`;
    await Promise.all([waitForPreview(), add.click()]);
    await dialog.waitFor({state:"hidden"});
    assert.equal(await draft.inputValue(),expectedDraft);
    assert.equal(calls.unexpected,0);
    assert.ok(await draft.evaluate(el=>el===document.activeElement));
    assert.deepEqual(pageErrors,[]);
  }
  return {page, sessions, session, links, link, draft, dialog, button, add, notice, calls, preview, retry, pageErrors};
}

test("웹 링크 목록이 중복되거나 읽히지 않으면 원문을 숨기고 같은 화면에서 다시 읽는다", async t=>{
  const {page, links, link, draft, dialog, button, notice, calls, pageErrors} = await webExcerptWorkspace(t);
  const retry = button("링크 다시 불러오기");
  const source = dialog.getByRole("link",{name:/전시 안내/});
  await page.route(links,r=>r.fulfill({json:[link,{...link,url:"https://example.org/PRIVATE_FIXTURE"}]}),{times:1});
  await openProjectMaterials(page);
  await notice.or(source).first().waitFor();
  assert.equal(await source.count(),0);
  for (const response of [{body:"PRIVATE_FIXTURE"}, {json:[{...link,revision:0}]},
    {json:[{...link,github:"cli",githubAccount:{login:"PRIVATE_FIXTURE"}}]}]) {
    await page.route(links,r=>r.fulfill(response),{times:1});
    await Promise.all([page.waitForResponse(links), retry.click()]);
    await notice.waitFor();
    assert.ok(!(await dialog.innerText()).includes("PRIVATE_FIXTURE"));
    assert.equal(await source.count(),0);
  }
  await retry.click();
  await source.waitFor();
  assert.equal(await notice.count(),0);
  assert.equal(await draft.inputValue(),"기존 교정 초안");
  assert.deepEqual(calls,{sessions:0, links:5, unexpected:0});
  assert.deepEqual(pageErrors,[]);
});

for (const target of ["대화","출처"]) {
  test(`웹 발췌 추가 전 ${target} 목록이 충돌하면 미리보기와 초안을 보존하고 한 번만 추가한다`,async t=>{
    const {page,sessions,session,links,link,draft,dialog,add,notice,calls,preview,retry} = await webExcerptWorkspace(t);
    await preview();
    const original = await dialog.locator("pre").innerText();
    const destination = target==="대화";
    const url = destination ? sessions : links;
    const row = destination ? session : link;
    const changed = destination ? {...session,projectId:crypto.randomUUID()} : {...link,url:"https://example.org/other"};
    for (const response of [{json:[row,changed]}, {body:"PRIVATE_FIXTURE"}, {json:[changed]}]) {
      await page.route(url,route=>route.fulfill(response),{times:1});
      await Promise.all([page.waitForResponse(url),add.click()]);
      await page.waitForFunction(()=>document.querySelector("dialog[open] [role=alert]") || !document.querySelector("dialog[open]"));
      assert.equal(await draft.inputValue(),"기존 교정 초안");
      assert.equal(await dialog.locator("pre").innerText(),original);
      assert.ok(!(await notice.innerText()).includes("PRIVATE_FIXTURE"));
      assert.ok(await add.isEnabled());
      for (const control of [notice,add]) assert.ok(await control.evaluate(el=>{
        const rect = el.getBoundingClientRect();
        return rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth &&
          el.contains(document.elementFromPoint(rect.left+2,rect.top+rect.height/2));
      }), "좁은 화면에서 안내와 다시 시도할 버튼이 함께 보여야 합니다.");
    }
    assert.match(await notice.innerText(),destination ? /대화 소속/ : /출처 링크/);
    await retry();
    assert.deepEqual(calls,{sessions:4, links:5, unexpected:0});
  });
}

test("웹 발췌 재확인이 지연되면 요청을 취소하고 같은 미리보기에서 다시 시도한다",async t=>{
  const {page,links,draft,add,notice,preview,retry} = await webExcerptWorkspace(t);
  await page.clock.install();
  await preview();
  const held = Promise.withResolvers();
  await page.route(links, r=>held.resolve(r), {times:1});
  await add.click();
  const route = await held.promise;
  assert.ok(await add.isDisabled());
  await Promise.all([
    page.waitForEvent("requestfailed",{predicate:req=>req===route.request(),timeout:5000}),
    notice.waitFor({timeout:5000}),
    page.clock.fastForward(10_000),
  ]);
  assert.ok(await add.isEnabled());
  assert.equal(await draft.inputValue(),"기존 교정 초안");
  await retry();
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
    await page.locator(".section-label").waitFor();
    return chat.id;
  };
  const dialog = page.getByRole("dialog", {name:"프로젝트 자료",exact:true});
  const click = name => dialog.getByRole("button", {name,exact:true}).click();
  const input = page.getByRole("textbox", {name:"메시지",exact:true});
  const source = "https://example.org/review?step=2#final";
  let calls = 0;
  page.on("request", request => { if (/\/(chat|cli-review)(\?|$)/.test(request.url())) calls++; });
  await enter(section.id);
  await openProjectMaterials(page);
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
  await openProjectMaterials(page);
  await dialog.getByText(/등록한 링크가 없습니다/).waitFor();
  assert.equal(await dialog.getByRole("link").count(),0);
  const id = await enter(section.id);
  await page.setViewportSize({width:375,height:812});
  await input.fill("기존 초안");
  await openProjectMaterials(page);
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
  await openProjectMaterials(page);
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

test("사이드바에서 명령 팔레트와 대화 필터를 구분하고 패널을 열어도 새 대화와 새 프로젝트가 한 줄에 남는다", async t => {
  const {page,pageErrors}=await openBrowserWorkspace(t);
  const button=name=>page.getByRole("button",{name,exact:true});
  const launch=button("명령 팔레트 열기");
  const palette=page.getByRole("combobox",{name:"명령 검색"});
  const filter=page.getByRole("searchbox",{name:"대화 목록 검색"});
  const focused=el=>el.and(page.locator(":focus")).waitFor({timeout:3000});
  await page.setViewportSize({width:1440,height:760});
  await button("첫 대화 시작").click();
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("사이드바 점검 초안");
  await draft.press("F8");
  const panel=page.locator(".workspace-panel[open]");
  await panel.waitFor();
  for (const width of [1440,1200,1000,375,320]) {
    await page.setViewportSize({width,height:640});
    if (width<=1000) await openSidebar(page);
    await launch.waitFor();
    const [chat,project]=await Promise.all(["＋ 새 대화","＋ 새 프로젝트"].map(name=>button(name).boundingBox()));
    assert.equal(chat.y,project.y,"생성 버튼을 한 줄에 배치");
    assert.ok(chat.x+chat.width<=project.x);
    assert.match(await launch.innerText(),/명령 팔레트/);
    assert.equal(await launch.locator("kbd").innerText(),"Ctrl+K");
    assert.equal(await launch.getAttribute("aria-keyshortcuts"),"Control+K Meta+K");
    assert.ok(await page.locator("aside, aside .list-heading button, aside .command-launch").evaluateAll(els=>
      els.every(el=>el.scrollWidth<=el.clientWidth+1)));
    if (width<=375) {
      const bar=await launch.boundingBox();
      assert.equal(bar.height,44,"서랍 상단 명령 팔레트가 한 줄이어야 함");
      assert.ok(Math.min(chat.height,project.height,(await filter.boundingBox()).height)>=44);
    }
    await launch.click();
    await focused(palette);
    await palette.press("Escape");
    await focused(launch);
    await filter.fill("제목 필터");
    await filter.evaluate(el=>el.setSelectionRange(1,3));
    await filter.press("Control+k");
    await focused(palette);
    assert.equal(await palette.inputValue(),"");
    await palette.press("Escape");
    await focused(filter);
    assert.deepEqual(await filter.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),["제목 필터",1,3]);
    await filter.fill("");
    if (width<=1000) await closeSidebar(page);
    if (width===1000) {
      await draft.press("F8");
      await panel.waitFor({state:"hidden"});
    }
  }
  assert.equal(await draft.inputValue(),"사이드바 점검 초안");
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
  const labels = ["작업 목록", "미디어 작업실", "기록", "설정"];
  for (const width of [1440,375,320]) {
    await page.setViewportSize({width, height:812});
    if (width < 840) await openSidebar(page);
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
      assert.equal(await button.locator('svg[aria-hidden=true]').count(),1);
      assert.ok(width<840 ? bounds.height>=44 : bounds.height<=36);
      previousBottom = bounds.y + bounds.height;
    }
    const row=nav.locator(".group-heading").filter({has:page.getByRole("button",{name:"인쇄 교정",exact:true})});
    const manage=row.getByRole("button",{name:/섹션 관리$/});
    const create=row.getByRole("button",{name:/대화 만들기$/});
    const visible=control=>control.evaluate(el=>Number(getComputedStyle(el).opacity)>0);
    await page.mouse.move(width-1,1);
    if (width>=840) {
      assert.ok(!await visible(manage));
      await row.hover();
      assert.ok(await visible(manage) && await visible(create));
      await page.mouse.move(width-1,1);
      await row.getByRole("button",{name:"인쇄 교정",exact:true}).press("Tab");
      await manage.and(page.locator(":focus")).waitFor({timeout:3000});
      assert.ok(await visible(manage) && await visible(create));
    } else {
      for (const control of [manage,create,nav.getByRole("button",{name:"대화 관리",exact:true})]) {
        const bounds=await control.boundingBox();
        assert.ok(await visible(control) && bounds.width>=44 && bounds.height>=44);
      }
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
    if (width < 840) await closeSidebar(page);
  }
  assert.equal(await page.locator(".composer .actions").getByRole("button", {name:/폴더 읽기|대화 작업/}).count(), 0);
  assert.deepEqual(pageErrors, []);
});

test("이 대화 설정의 턴 수와 모든 대화의 기본값은 각각 기존 범위에 저장된다", async t => {
  const {page,base,token,pageErrors}=await openBrowserWorkspace(t);
  const headers={authorization:"Bearer "+token};
  const read=async path=>(await page.request.get(base+"/api/"+path,{headers})).json();
  const create=async()=>(await page.request.post(base+"/api/sessions",{headers,data:{provider:"mock",model:""}})).json();
  const first=await create(), second=await create();
  const context=id=>"sessions/"+id+"/context";
  const prompt="settings/prompt";
  const defaults=await read(prompt);
  const untouched=await read(context(second.id));
  const button=name=>page.getByRole("button",{name,exact:true});
  async function openChat(id) {
    await page.evaluate(id=>sessionStorage.setItem("ags-session",id),id);
    await page.reload();
    await button("이 대화 설정").waitFor();
  }
  async function save(path) {
    const saved=page.waitForResponse(r=>r.url()===base+"/api/"+path && r.request().method()==="PUT");
    await button("저장").click();
    assert.ok((await saved).ok());
  }
  await openChat(first.id);
  await button("이 대화 설정").click();
  await page.getByRole("spinbutton",{name:"최근 완료 대화 (턴)"}).fill("5");
  await save(context(first.id));
  await button("이 대화 설정 닫기").click();
  assert.deepEqual(await read(prompt),defaults);
  await button("설정").click();
  await button("모든 대화의 기본값").click();
  const shared=page.getByLabel("모든 대화의 공용 지침");
  await shared.fill("결정과 근거를 나눠 작성");
  await save(prompt);
  await openChat(second.id);
  await button("설정").click();
  await button("모든 대화의 기본값").click();
  await shared.and(page.locator(":enabled")).waitFor();
  assert.equal(await shared.inputValue(),"결정과 근거를 나눠 작성");
  assert.equal((await read(context(first.id))).turns,5);
  assert.deepEqual(await read(context(second.id)),untouched);
  assert.deepEqual(pageErrors,[]);
});

test("섹션 이름 변경은 선택한 섹션의 표시만 바꾸고 충돌·취소·재접속에서 소속과 초안을 보존한다", async t => {
  const {page,base,token,pageErrors}=await openBrowserWorkspace(t);
  const headers={authorization:"Bearer "+token};
  const request=(method,path,data)=>page.request.fetch(base+"/api/"+path,{headers,method,data});
  async function post(path,data) {
    const response=await request("POST",path,data);
    assert.ok(response.ok());
    return response.json();
  }
  const project=await post("projects",{name:"기획 / 자료"});
  const other=await post("projects",{name:"다른 프로젝트"});
  const section=await post("projects/"+project.id+"/sections",{name:"초안 / 교정"});
  const chat=await post("sessions",{sectionId:section.id});
  await post("sessions",{sectionId:section.id});
  const path="projects/"+project.id+"/sections/"+section.id+"/name";
  const rename=(previous,name)=>request("PUT",path,{previous,name});
  const list=async()=>await (await request("GET","sessions")).json();
  const before=await list();
  assert.equal((await request("GET",path)).status(),405);
  assert.equal((await request("PUT",path.replace(project.id,other.id),{previous:"초안 / 교정",name:"바뀌면 안 됨"})).status(),404);
  for (const name of ["  ","가".repeat(101),42]) assert.equal((await rename("초안 / 교정",name)).status(),400);
  assert.equal((await rename(undefined,"교정")).status(),400);
  await page.evaluate(id=>sessionStorage.setItem("ags-session",id),chat.id);
  await page.reload();
  const button=name=>page.getByRole("button",{name,exact:true});
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("소속을 그대로 둔 채 이어 쓸 초안");
  const trigger=name=>button("기획 / 자료 / "+name+" 섹션 관리");
  const field=page.getByRole("textbox",{name:"섹션 이름",exact:true});
  const heading=page.locator(".conversation:visible .section-label");
  await trigger("초안 / 교정").click();
  await button("섹션 파일 열기").click();
  const crumb=page.locator(".workspace-panel[open] .project-breadcrumb");
  await crumb.getByText("초안 / 교정",{exact:true}).waitFor();
  await trigger("초안 / 교정").click();
  await button("섹션 이름 변경").click();
  assert.equal(await field.inputValue(),"초안 / 교정");
  await field.fill("  ");
  assert.ok(await button("저장").isDisabled());
  await field.fill("최종 검토");
  assert.ok((await rename("초안 / 교정","다른 창 수정")).ok());
  await field.press("Enter");
  await page.getByRole("alert").filter({hasText:"다른 창 수정"}).waitFor();
  await field.and(page.locator(":focus")).waitFor();
  assert.equal(await field.inputValue(),"최종 검토");
  assert.ok((await list()).every(s=>s.sectionName==="다른 창 수정"));
  await field.press("Enter");
  await trigger("최종 검토").and(page.locator(":focus")).waitFor();
  assert.equal(await heading.innerText(),"기획 / 자료 / 최종 검토");
  await crumb.getByText("최종 검토",{exact:true}).waitFor();
  assert.equal(await draft.inputValue(),"소속을 그대로 둔 채 이어 쓸 초안");
  await button("패널 닫기").click();
  await page.setViewportSize({width:320,height:600});
  await reachSidebar(page);
  await trigger("최종 검토").click();
  await button("섹션 이름 변경").click();
  await field.fill("취소할 이름");
  await field.press("Escape");
  await trigger("최종 검토").and(page.locator(":focus")).waitFor();
  await trigger("최종 검토").click();
  await button("섹션 이름 변경").click();
  assert.equal(await field.inputValue(),"최종 검토");
  await field.fill("  인쇄 확정  ");
  assert.notEqual(await button("저장").evaluate(el=>getComputedStyle(el).backgroundColor),"rgba(0, 0, 0, 0)");
  await button("저장").click();
  await trigger("인쇄 확정").and(page.locator(":focus")).waitFor();
  const search=page.getByRole("searchbox",{name:"대화 목록 검색"});
  await search.fill("인쇄 확정");
  assert.equal(await page.locator(".session-link").count(),2);
  await search.fill("");
  await page.locator(".session-row:has([aria-current]) .manage-session").click();
  await page.getByRole("menuitem",{name:"섹션으로 이동…"}).click();
  const move=page.getByRole("dialog",{name:"섹션으로 이동"});
  await move.getByText(/현재 소속 기획 \/ 자료 \/ 인쇄 확정/).waitFor();
  await page.keyboard.press("Escape");
  await closeSidebar(page);
  await page.reload();
  await heading.waitFor();
  assert.equal(await heading.innerText(),"기획 / 자료 / 인쇄 확정");
  assert.equal(await draft.inputValue(),"소속을 그대로 둔 채 이어 쓸 초안");
  assert.deepEqual(await list(),before.map(s=>({...s,sectionName:"인쇄 확정",sectionLabel:"기획 / 자료 / 인쇄 확정"})));
  assert.deepEqual(pageErrors,[]);
});

test("이 대화 설정과 섹션 관리는 대화 작업을 반복하지 않고 기존 초안을 보존한다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:1280, height:820});
  const button = (name, root = page) => root.getByRole("button", {name, exact:true});
  const panel = page.locator(".workspace-panel[open]");
  await button("프로젝트 파일 바로가기").click();
  await button("예제 프로젝트로 둘러보기", panel).click();
  await startSectionChat(page);
  if (await panel.isVisible()) await button("패널 닫기", panel).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("이어서 쓸 초안");
  const label = await page.locator(".conversation:visible .section-label").innerText();
  const settings = page.getByRole("dialog", {name:"이 대화 설정", exact:true});
  const menu = page.getByRole("dialog", {name:label + " 섹션 대화", exact:true});
  const repeated = /^(독립 검토|구간 요약|파일 줄 첨부|자료 모음|프로젝트 자료)$/;
  for (const width of [1280,375]) {
    await page.setViewportSize({width, height:820});
    await button("이 대화 설정").click();
    await button("컨텍스트 제어", settings).waitFor();
    assert.equal(await settings.getByRole("button", {name:repeated}).count(), 0);
    assert.equal(await button("폴더 읽기", settings).count(), 0);
    assert.deepEqual(await settings.getByRole("group", {name:"이 대화 설정 항목"}).getByRole("button").allTextContents(),
      ["컨텍스트 제어", "내보내기", "외부 앱 공유"]);
    await page.keyboard.press("Escape");
    await button("이 대화 설정").and(page.locator(":focus")).waitFor();
    await reachSidebar(page);
    await button(label + " 섹션 관리").click();
    await button("섹션 파일 열기", menu).waitFor();
    assert.equal(await menu.getByRole("button", {name:repeated}).count(), 0);
    assert.equal(await button("폴더 읽기", menu).count(),0);
    assert.ok(await button("현재 대화의 섹션 연결 해제", menu).isVisible());
    await page.keyboard.press("Escape");
    if (width === 375) await closeSidebar(page);
    assert.equal(await draft.inputValue(), "이어서 쓸 초안");
  }
  assert.deepEqual(pageErrors, []);
});

test("전송 전 빠진 구간과 대체한 폴더 답변을 원문으로 확인하고 초안으로 돌아온다", {timeout:50000}, async t=>{
  const {page,base,token,pageErrors}=await openBrowserWorkspace(t);
  const folder=await mkdtemp(join(tmpdir(),"ags-history-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  for (let i=1;i<=5;i++) await writeFile(join(folder,`인쇄 교정 확인표 ${i}.md`),"합성 자료");
  const headers={authorization:"Bearer "+token};
  async function json(method,path,data) {
    const response=await page.request.fetch(base+"/api/"+path,{method,headers,data});
    assert.ok(response.ok(),path+" "+response.status());
    return response.json();
  }
  const project=await json("POST","projects",{name:"전시"});
  await json("PUT","projects/"+project.id+"/root",{previous:null,path:folder});
  const sectionId=(await json("GET","projects")).sections.find(s=>s.projectId===project.id).id;
  const chat=await json("POST","sessions",{sectionId,provider:"mock",model:""});
  const path="sessions/"+chat.id;
  const {scope}=await json("GET",path+"/workspace-read");
  for (const message of ["첫 시안","인쇄소 전달","일정 확정","폴더 목록","최종 교정"]) {
    const sent=await page.request.post(base+"/api/"+path+"/chat",{headers,
      data:{message,...(message==="폴더 목록" && {workspaceScope:scope})}});
    assert.ok(sent.ok() && (await sent.text()).includes("event: done"));
  }
  const message="교정 내용을 정리해 주세요.";
  const preview=await json("POST",path+"/context-preview",{message,limits:{turns:2,inputBudget:null,outputBudget:null}});
  const limits={turns:3,inputBudget:preview.estimatedInput,outputBudget:null};
  await json("PUT",path+"/context",limits);
  await page.reload();
  await page.getByRole("button",{name:"첫 시안",exact:true}).click();
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill(message);
  const trigger=page.getByRole("button",{name:/^이번 전송 구성/});
  const dialog=page.getByRole("dialog",{name:"이번 전송 구성",exact:true});
  const source=page.getByRole("dialog",{name:"이전 대화 원문",exact:true});
  const mutations=[];
  page.on("request",r=>{
    if (r.method()!=="GET" && !r.url().endsWith("/context-preview")) mutations.push(new URL(r.url()).pathname);
  });
  await trigger.click();
  const info=dialog.locator(".history-plan");
  await info.locator("summary").click({timeout:4000});
  await info.getByText("턴 수 설정 · 1–2턴",{exact:true}).waitFor();
  await info.getByText("입력 예산 · 3턴",{exact:true}).waitFor();
  await info.getByText("전송에 포함 · 4–5턴",{exact:true}).waitFor();
  const kept=preview.blockUsage.find(row=>row.block==="history").estimatedTokens;
  const plan=preview.historyPlan;
  const replaced=plan.originalTokens-plan.outsideTokens-kept;
  assert.ok(replaced>0);
  await info.getByText(`폴더 조회 답변 1건을 안내문으로 대체 · 약 ${replaced}토큰 감소`,{exact:true}).waitFor();
  assert.match(await info.innerText(),/대체 전 원문 약/);
  assert.doesNotMatch(await dialog.textContent(),/인쇄소 전달|인쇄 교정 확인표/);
  const outside=info.getByRole("button",{name:"턴 수 설정 · 1–2턴 원문 열기"});
  await outside.click();
  await source.getByText("인쇄소 전달",{exact:true}).waitFor();
  await source.getByRole("button",{name:"이전 턴"}).click();
  await source.getByText("첫 시안",{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await outside.and(page.locator(":focus")).waitFor();
  await page.setViewportSize({width:360,height:740});
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await info.getByRole("button",{name:"입력 예산 · 3턴 원문 열기"}).click();
  await source.getByText("일정 확정",{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await info.getByRole("button",{name:"가장 큰 폴더 조회 답변 · 4턴 원문 열기"}).click();
  await source.getByText(/인쇄 교정 확인표 1.md/).waitFor();
  assert.ok(await source.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await trigger.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),message);
  await page.setViewportSize({width:1280,height:850});
  await page.getByRole("button",{name:"이 대화 설정",exact:true}).click();
  const options=page.getByRole("dialog",{name:"이 대화 설정",exact:true});
  await options.getByLabel("최근 완료 대화 (턴)").fill("0");
  await options.getByRole("button",{name:"전송 미리보기"}).click();
  const trial=options.locator(".history-plan");
  await trial.locator("summary").click();
  await trial.getByText("턴 수 설정 · 1–5턴",{exact:true}).waitFor();
  assert.doesNotMatch(await trial.innerText(),/안내문으로 대체|입력 예산 ·/);
  await trial.getByRole("button",{name:"턴 수 설정 · 1–5턴 원문 열기"}).click();
  await source.getByText("최종 교정",{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await options.waitFor({state:"hidden"});
  assert.equal(await draft.inputValue(),message);
  assert.deepEqual(mutations,[]);
  assert.deepEqual(await json("GET",path+"/context"),limits);
  assert.equal((await json("GET",path)).turns.length,5);
  assert.deepEqual(pageErrors,[]);
});

test("입력창에서 폴더 읽기 범위를 먼저 확인하고 다음 전송 한 번만 허용한다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const button = name => page.getByRole("button",{name,exact:true});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  const off = button("폴더 읽기 · 끔");
  const summary = page.getByRole("button",{name:/^이번 전송 구성/});
  const requests = [];
  page.on("request", r => {
    const path = new URL(r.url()).pathname;
    if (/\/(workspace-read|chat)$/.test(path)) requests.push(path.split("/").at(-1));
  });
  await page.setViewportSize({width:1440,height:800});
  await button("프로젝트 파일 바로가기").click();
  await button("예제 프로젝트로 둘러보기").click();
  await startSectionChat(page);
  await draft.fill("폴더 목록");
  await off.waitFor({timeout:3000});
  for (const width of [1440,1200,1000,375,320]) {
    if (width === 375) await button("패널 닫기").click();
    await page.setViewportSize({width,height:740});
    const left = await summary.boundingBox();
    const right = await off.boundingBox();
    assert.ok(left.y === right.y && left.x + left.width <= right.x && right.x + right.width <= width);
    for (const control of [summary,off]) {
      assert.ok(await control.evaluate(el=>el.scrollWidth<=el.clientWidth+1),width+"px에서 전송 상태 잘림");
      if (width<768) assert.ok((await control.boundingBox()).height>=44);
    }
    const add = await button("자료 추가").boundingBox();
    const send = await button("전송 ↑").boundingBox();
    assert.ok(Math.abs(add.y + add.height/2 - send.y - send.height/2) < 1,width+"px에서 전송 줄 정렬");
  }
  const permission = page.getByRole("region",{name:"이번 전송의 폴더 읽기"});
  await draft.focus();
  await draft.evaluate(input=>input.setSelectionRange(1,4,"backward"));
  await page.keyboard.press("Shift+Tab");
  await off.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Enter");
  await permission.and(page.locator(":focus")).waitFor({timeout:3000});
  await permission.getByText("로컬 조회 · 외부 전송 없음").waitFor();
  await page.keyboard.press("Escape");
  await off.and(page.locator(":focus")).waitFor();
  assert.deepEqual(requests,[]);
  await off.click();
  await button("이번 전송에 허용").click();
  await draft.and(page.locator(":focus")).waitFor();
  assert.deepEqual(await draft.evaluate(input=>[input.selectionStart,input.selectionEnd,input.selectionDirection]),
    [1,4,"backward"]);
  const active = button("폴더 읽기 · 1회 허용 · 로컬 폴더 조회");
  assert.match(await active.innerText(),/1회 허용/);
  assert.ok(await active.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.deepEqual(requests,["workspace-read"]);
  await active.click();
  await page.keyboard.press("Escape");
  await active.and(page.locator(":focus")).waitFor();
  await draft.press("Enter");
  await off.waitFor({timeout:5000});
  assert.deepEqual(requests,["workspace-read","chat"]);
  assert.equal(await button("이번 전송 허용 해제").count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("이번 전송 구성에서 폴더를 확인하고 허용·해제해도 초안과 저장한 첨부는 유지된다", async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const button = (name, root=page) => root.getByRole("button",{name,exact:true});
  const panel = page.locator(".workspace-panel[open]");
  const dialog = page.getByRole("dialog",{name:"이번 전송 구성",exact:true});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  const sends = [];
  page.on("request",r=>{ if (/\/(chat|workspace-read)$/.test(r.url())) sends.push(r.url()); });
  await button("첫 대화 시작").click();
  await button("폴더 읽기 · 연결 필요").click();
  await button("작업 폴더 연결",dialog).click();
  await page.getByRole("dialog",{name:"작업 폴더 연결",exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await button("프로젝트 파일 바로가기").click();
  await button("예제 프로젝트로 둘러보기",panel).click();
  await startSectionChat(page);
  await button("STATUS.md",panel).click();
  await button("3줄 선택",panel).click();
  await button("현재 대화에 첨부",panel).click();
  await button("첨부 자료 1개").waitFor();
  await button("패널 닫기",panel).click();
  const id = await page.evaluate(()=>sessionStorage.getItem("ags-session"));
  await draft.fill("이어서 검토할 초안");
  await page.setViewportSize({width:375,height:812});
  await openFolderReadOptions(page);
  await dialog.getByText(/저장한 첨부 1개 · 이번 입력 1개/).waitFor();
  assert.equal(await dialog.evaluate(el=>el.scrollWidth - el.clientWidth),0);
  await page.keyboard.press("Escape");
  assert.deepEqual(sends,[]);
  const headers = {authorization:`Bearer ${token}`};
  const route = `${base}/api/sessions/${id}`;
  const preview = await (await page.request.post(route+"/context-preview",{headers,data:{message:await draft.inputValue()}})).json();
  const budget = preview.estimatedInput - preview.blockUsage.find(row=>row.block==="retrieval").estimatedTokens;
  assert.ok((await page.request.put(route+"/context",{headers,data:{turns:12,inputBudget:budget,outputBudget:null}})).ok());
  await openFolderReadOptions(page);
  await dialog.getByText(/저장한 첨부 1개 · 이번 입력 0개/).waitFor();
  await dialog.getByText(/예산으로 제외 1개/).waitFor();
  const folder = await dialog.locator(".read-path").innerText();
  await button("이번 전송에 허용",dialog).click();
  const badge = button("폴더 읽기 · 1회 허용 · 로컬 폴더 조회");
  await badge.waitFor();
  assert.match(await badge.innerText(),/로컬 폴더 조회/);
  assert.ok((await badge.innerText()).includes(basename(folder)));
  assert.equal(await badge.evaluate(el=>el.scrollWidth - el.clientWidth),0);
  await button("이번 전송 허용 해제").click();
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await badge.count(),0);
  assert.equal(await draft.inputValue(),"이어서 검토할 초안");
  assert.ok(await button("첨부 자료 1개").isVisible());
  assert.deepEqual(sends,[route+"/workspace-read"]);
  assert.deepEqual(pageErrors,[]);
});

test("첨부 자료를 열고 줄을 추가하거나 빼도 ＋와 전송이 같은 줄에 남는다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  const resize = width => page.setViewportSize({width, height:860});
  await resize(1280);
  const button = (name, root = page) => root.getByRole("button", {name, exact:true});
  const panel = page.locator(".workspace-panel[open]");
  await button("프로젝트 파일 바로가기").click();
  await button("예제 프로젝트로 둘러보기", panel).click();
  await startSectionChat(page);
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("첨부한 줄에서 일정을 확인해 주세요.");
  const composer = page.locator(".conversation:visible .composer");
  const attachments = composer.getByRole("button", {name:/^첨부 자료/});
  async function checkRow(width) {
    await resize(width);
    const add = await button("자료 추가", composer).boundingBox();
    const send = await button("전송 ↑", composer).boundingBox();
    const area = await composer.boundingBox();
    assert.ok(add.x >= area.x && add.x + add.width < send.x && send.x + send.width <= area.x + area.width + 1);
    assert.ok(Math.abs(add.y + add.height / 2 - send.y - send.height / 2) <= 1, `${width}px에서 전송이 다른 줄로 밀림`);
  }
  await button("현재 대화 첨부 바로가기").click();
  await button("파일에서 줄 고르기", panel).waitFor();
  await checkRow(1280);
  assert.equal(await attachments.count(), 0);
  await button("파일에서 줄 고르기", panel).click();
  await button("STATUS.md", panel).click();
  await button("3줄 선택", panel).click();
  await button("현재 대화에 첨부", panel).click();
  await button("첨부 자료 1개", composer).waitFor();
  assert.match(await attachments.innerText(), /STATUS\.md/);
  assert.match(await attachments.innerText(), /3번째 줄/);
  const summary = await attachments.boundingBox();
  assert.ok(summary.y + summary.height <= (await draft.boundingBox()).y);
  await button("4줄 선택", panel).click({modifiers:["Shift"]});
  await button("현재 대화에 첨부", panel).click();
  await button("첨부 자료 2개", composer).waitFor();
  assert.match(await attachments.innerText(), /3–4줄/);
  assert.equal((await attachments.boundingBox()).height, summary.height);
  await button("패널 닫기", panel).click();
  for (const width of [320,375,768,900,1280]) {
    await checkRow(width);
    assert.ok(await attachments.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await attachments.click();
  await panel.locator("article").filter({hasText:"3–4줄"}).waitFor();
  for (const width of [1000,1100,1200,1280,1366,1440,1536,1920]) await checkRow(width);
  await button("첨부 빼기", panel).first().click();
  await button("첨부 자료 1개", composer).waitFor();
  await resize(1280);
  await button("첨부 빼기", panel).click();
  await attachments.waitFor({state:"hidden"});
  await button("파일에서 줄 고르기", panel).waitFor();
  await page.keyboard.press("Escape");
  await panel.waitFor({state:"hidden"});
  assert.equal(await draft.inputValue(), "첨부한 줄에서 일정을 확인해 주세요.");
  assert.deepEqual(pageErrors, []);
});

test("작업 전환은 나란히 볼 때 오른쪽에만, 전체 화면과 좁은 창에서는 패널 안에만 있다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  const resize = width => page.setViewportSize({width,height:812});
  await resize(1000);
  const button = (root, name) => root.getByRole("button",{name,exact:true});
  const panel = page.locator(".workspace-panel[open]");
  const rail = page.getByRole("group",{name:"작업 바로가기"});
  const tabs = panel.getByRole("group",{name:"작업 패널 전환"});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await button(page,"첫 대화 시작").click();
  await draft.fill("미소속 대화에서 쓰던 초안");
  await draft.evaluate(el => el.setSelectionRange(4,4));
  await draft.press("F8");
  await panel.and(page.locator(":not(:modal)")).waitFor();
  assert.ok(await rail.isVisible());
  assert.equal(await tabs.count(),0);
  assert.equal(await button(rail,"구간 요약 바로가기").count(),0);
  await button(rail,"독립 검토 바로가기").press("Enter");
  const review = panel.getByRole("heading",{name:"독립 검토",exact:true});
  await review.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Tab");
  assert.ok(await button(panel,"패널 확장").evaluate(async button => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return document.activeElement === button;
  }), "패널을 연 직후 Tab으로 이동한 포커스 유지");
  await page.keyboard.press("Enter");
  await panel.and(page.locator(":modal")).waitFor();
  assert.equal(await rail.isVisible(),false);
  assert.equal(await button(tabs,"구간 요약").count(),0);
  assert.equal(await button(tabs,"독립 검토").getAttribute("aria-current"),"page");
  await button(tabs,"첨부 자료").click();
  await button(panel,"대화와 나란히 보기").click();
  await panel.and(page.locator(":not(:modal)")).waitFor();
  assert.equal(await tabs.count(),0);
  assert.equal(await button(rail,"현재 대화 첨부 바로가기").getAttribute("aria-pressed"),"true");
  for (const width of [999,375]) {
    await resize(width);
    await panel.and(page.locator(":modal")).waitFor();
    assert.ok(!await rail.isVisible());
    await button(tabs,"프로젝트 파일").click();
    await button(tabs,"독립 검토").press("Enter");
    await review.waitFor();
    await button(tabs,"독립 검토").focus();
    await resize(1000);
    await panel.and(page.locator(":not(:modal)")).waitFor();
    await review.and(page.locator(":focus")).waitFor();
    assert.equal(await tabs.count(),0);
  }
  await page.keyboard.press("F8");
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"미소속 대화에서 쓰던 초안");
  assert.equal(await draft.evaluate(el => el.selectionStart),4);
  assert.deepEqual(pageErrors,[]);
});

test("문서형 작업 절차는 설치 후 켠 경우만 검색하고 선택한 단계만 읽으며 초안을 보존한다", {timeout:55_000}, async t=>{
  const {page,base,stop,start,pageErrors}=await openBrowserWorkspace(t);
  const button=name=>page.getByRole("button",{name,exact:true});
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  const search=page.getByRole("combobox",{name:"명령 검색"});
  const find=async()=>{
    const pending=page.waitForResponse(r=>r.url().includes("/skills?enabled=1"));
    await draft.press("Control+k");
    await search.fill("전시 홍보물");
    return (await pending).json();
  };
  await button("첫 대화 시작").click();
  await draft.fill("선택한 포스터를 확인할 초안");
  await button("설정").click();
  await button("기능·확장").click();
  await button("작업 절차").click({timeout:5000});
  const requests=[];
  page.on("request",request=>requests.push(new URL(request.url()).pathname));
  await button("전시 홍보물 제작 예제 보기").click();
  await page.getByText("동봉 예제 · SKILL.md",{exact:true}).waitFor();
  await button("설치 취소").click();
  await page.getByLabel("SKILL.md 파일 선택").setInputFiles(resolve("examples/skills/exhibition-promo/SKILL.md"));
  await page.getByText("내 PC · SKILL.md",{exact:true}).waitFor();
  await button("확인하고 꺼진 상태로 설치").click();
  const enable=button("전시 홍보물 제작 켜기");
  await enable.waitFor();
  await button("설정 닫기").click();
  assert.deepEqual(await find(),[]);
  await page.keyboard.press("Escape");
  await button("설정").click();
  await button("기능·확장").click();
  await button("작업 절차").click();
  await enable.click();
  await button("전시 홍보물 제작 끄기").waitFor();
  await button("설정 닫기").click();
  assert.equal(await draft.inputValue(),"선택한 포스터를 확인할 초안");
  await stop(); await start(Number(new URL(base).port));
  await page.reload();
  // The draft is visible while history loads, but a disabled textarea cannot open Ctrl+K as its focus origin.
  await draft.and(page.locator(":enabled")).waitFor();
  const beforeSearch=requests.length;
  assert.equal((await find()).length,1);
  const choice=page.getByRole("option",{name:/전시 홍보물 제작/});
  await choice.waitFor();
  assert.ok(!requests.slice(beforeSearch).some(path=>/\/skills\/[a-f0-9-]{36}$/.test(path)));
  await search.press("Enter");
  const dialog=page.getByRole("dialog",{name:"작업 절차"});
  await dialog.getByRole("heading",{name:"전시 홍보물 제작"}).waitFor();
  await page.setViewportSize({width:360,height:740});
  await dialog.getByRole("button",{name:/세로 영상 초안/}).click();
  await dialog.getByText(/9:16 영상 초안/).waitFor();
  await dialog.getByText(/영상 생성 비용 확인/).waitFor();
  assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
  const permission=await dialog.getByText(/영상 생성 비용 확인/).boundingBox();
  const bounds=await dialog.boundingBox();
  assert.ok(permission.y+permission.height<=bounds.y+bounds.height,"360px에서 비용과 전송 안내가 바로 보여야 합니다.");
  await page.keyboard.press("Escape");
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"선택한 포스터를 확인할 초안");
  await draft.press("Control+k");
  await search.fill("작업 절차");
  await page.getByRole("option",{name:/작업 절차.*설정/}).click();
  await button("전시 홍보물 제작 끄기").click();
  await enable.waitFor();
  await button("전시 홍보물 제작 삭제").click();
  await button("삭제 확인").click();
  await page.getByText("설치한 절차가 없습니다.").waitFor();
  await button("설정 닫기").click();
  assert.deepEqual(await find(),[]);
  assert.deepEqual(requests.filter(path=>/\/(chat|invoke|generate|propose|approve|tools|media)\b/.test(path)),[]);
  assert.deepEqual(pageErrors,[]);
});

test("절차 위치만 저장하고 재시작 후 같은 섹션의 새 대화에서 명시적으로 이어간다", {timeout:55_000}, async t=>{
  const {page,base,token,stop,start,pageErrors}=await openBrowserWorkspace(t);
  async function json(method,path,data) {
    const r=await page.request.fetch(base+"/api/"+path,{method,headers:{authorization:"Bearer "+token},data});
    assert.ok(r.ok(),path+" "+r.status());
    return r.json();
  }
  const project=await json("POST","projects",{name:"전시"});
  const sectionId=(await json("GET","projects")).sections.find(s=>s.projectId===project.id).id;
  async function chat(title) {
    const {id}=await json("POST","sessions",{provider:"mock",model:"",sectionId});
    const r=await page.request.post(base+"/api/sessions/"+id+"/chat",{
      headers:{authorization:"Bearer "+token},data:{message:title},
    });
    assert.ok(r.ok());
    return id;
  }
  const first=await chat("첫 시안");
  const path="settings/skills";
  const {digest}=await json("POST",path+"/preview",{example:true});
  const [item]=await json("POST",path,{example:true,reviewed:true,digest});
  const [active]=await json("PUT",path+"/"+item.id,{enabled:true});
  await page.reload();
  const button=name=>page.getByRole("button",{name,exact:true});
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  const reader=page.getByRole("dialog",{name:"작업 절차"});
  const find=async text=>{
    await draft.press("Control+k");
    await page.getByRole("combobox",{name:"명령 검색"}).fill(text);
    const result=page.getByRole("option",{name:/전시 홍보물 제작/});
    await result.waitFor({timeout:5000});
    return result;
  };
  await button("첫 시안").click();
  await draft.fill("초안은 전송하지 않습니다");
  await (await find("exhibition-promo")).click();
  const video=reader.getByRole("button",{name:/세로 영상 초안/});
  await video.click();
  const write=page.waitForRequest(r=>r.url().endsWith("/skills/"+active.id+"/position"));
  await button("이 단계 저장하고 닫기").click({timeout:4000});
  assert.deepEqual((await write).postDataJSON(),{session:first,sectionId,digest,step:1,previous:null});
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"초안은 전송하지 않습니다");
  await stop(); await start(Number(new URL(base).port));
  await chat("이어서 홍보");
  await page.reload();
  await button("이어서 홍보").click();
  await draft.fill("두 번째 초안");
  const writes=[];
  page.on("request",r=>{
    if (r.method()!=="GET" && !r.url().endsWith("/context-preview")) writes.push(new URL(r.url()).pathname);
  });
  const choice=await find("이어하기");
  assert.match(await choice.innerText(),/이어하기 · 2단계/);
  await page.setViewportSize({width:360,height:740});
  await choice.click();
  await video.and(page.locator(":focus")).waitFor();
  assert.equal(await video.getAttribute("aria-pressed"),"true");
  await reader.getByText(/영상 생성 비용 확인/).waitFor();
  assert.equal(await page.locator(".image-studio:modal").count(),0);
  assert.ok(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await reader.getByRole("button",{name:/독립 검토/}).click();
  await page.keyboard.press("Escape");
  await (await find("이어하기")).click();
  await video.and(page.locator(":focus")).waitFor();
  assert.deepEqual(writes,[]);
  await button("저장 위치 지우기").click();
  await button("이 단계 저장하고 닫기").waitFor();
  await page.keyboard.press("Escape");
  const reset=await find("exhibition-promo");
  assert.doesNotMatch(await reset.innerText(),/이어하기/);
  await reset.click();
  await reader.getByRole("button",{name:/포스터 선택/,pressed:true}).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await draft.inputValue(),"두 번째 초안");
  assert.deepEqual(writes,["/api/settings/skills/"+active.id+"/position"]);
  assert.deepEqual(pageErrors,[]);
});

test("절차에서 미디어 탭과 독립 검토를 열고 같은 단계로 돌아오며 기존 초안과 승인 상태를 유지한다", {timeout:65_000}, async t=>{
  const {page,base,token,pageErrors}=await openBrowserWorkspace(t);
  const headers={authorization:"Bearer "+token};
  const call=(method,path,data)=>page.request.fetch(base+"/api/settings/skills"+path,{method,headers,data});
  const {digest}=await (await call("POST","/preview",{example:true})).json();
  const [installed]=await (await call("POST","",{example:true,digest,reviewed:true})).json();
  const [active]=await (await call("PUT","/"+installed.id,{enabled:true})).json();
  const button=name=>page.getByRole("button",{name,exact:true});
  const skill=page.getByRole("dialog",{name:"작업 절차"});
  const studio=page.getByRole("dialog",{name:"미디어 작업실"});
  const review=page.getByRole("dialog",{name:"독립 검토"});
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  const enter=async()=>{
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox",{name:"명령 검색"}).fill("exhibition-promo");
    await page.getByRole("option",{name:/전시 홍보물 제작/}).click();
    await skill.getByRole("button",{name:/포스터 선택/}).waitFor();
  };
  const traffic=[];
  page.on("request",r=>{
    // The composer estimates the current draft locally on a debounce, even while another dialog is open.
    if (r.method()==="POST" && r.url().endsWith("/context-preview") && r.postDataJSON().message==="대화에 남겨 둔 문구") return;
    if (r.method()!=="GET") traffic.push([r.method(),new URL(r.url()).pathname]);
  });
  await enter();
  await skill.getByRole("button",{name:/독립 검토/}).click();
  await skill.getByText("대화를 먼저 열어 주세요.").waitFor({timeout:4000});
  assert.equal(await button("독립 검토 열기").isDisabled(),true);
  await page.keyboard.press("Escape");
  await button("첫 대화 시작").click();
  await draft.fill("대화에 남겨 둔 문구");
  await button("미디어 작업실").click();
  await studio.getByLabel("이미지 프롬프트").fill("포스터 제목");
  await studio.getByRole("tab",{name:"영상"}).click();
  await studio.getByLabel("영상 프롬프트").fill("이어 쓸 영상 초안");
  await button("미디어 작업실 닫기").click();
  await button("독립 검토 바로가기").click();
  await review.waitFor();
  await draft.focus();
  traffic.length=0;
  await enter();
  await button("미디어 작업실 · 이미지 열기").click();
  await studio.getByRole("tab",{name:"이미지",selected:true}).waitFor();
  assert.equal(await studio.getByLabel("이미지 프롬프트").inputValue(),"포스터 제목");
  assert.equal(await page.evaluate(()=>sessionStorage.getItem("ags-media-tab")),"video");
  await button("작업 절차로 돌아가기").click();
  await skill.getByRole("button",{name:/포스터 선택/,pressed:true}).waitFor();
  await skill.getByRole("button",{name:/세로 영상 초안/}).click();
  await page.setViewportSize({width:360,height:740});
  const videoLink=button("미디어 작업실 · 영상 열기");
  await videoLink.click({timeout:4000});
  assert.equal(await studio.getByLabel("영상 프롬프트").inputValue(),"이어 쓸 영상 초안");
  await page.keyboard.press("Escape");
  await skill.getByRole("button",{name:/세로 영상 초안/,pressed:true}).waitFor();
  await page.setViewportSize({width:1280,height:800});
  await videoLink.click({timeout:4000});
  await studio.getByLabel("영상 프롬프트").waitFor();
  await page.setViewportSize({width:360,height:740});
  await studio.getByRole("button",{name:"작업 절차로 돌아가기"}).click({timeout:4000});
  await skill.getByRole("button",{name:/독립 검토/}).click();
  await button("독립 검토 열기").click();
  await review.getByRole("button",{name:"독립 검토 요청 허용"}).waitFor();
  await review.getByRole("button",{name:"작업 절차로 돌아가기"}).click();
  await skill.getByRole("button",{name:/독립 검토/,pressed:true}).waitFor();
  assert.deepEqual(traffic,[]);
  assert.ok((await page.request.put(base+"/api/settings/collaboration",{headers,data:{enabled:true}})).ok());
  await page.setViewportSize({width:1280,height:800});
  await button("독립 검토 열기").click();
  const message=review.getByLabel("검토 모델에 보낼 내용");
  await message.fill("검토할 문구");
  await review.getByRole("button",{name:"작업 절차로 돌아가기"}).click();
  await button("독립 검토 열기").click();
  assert.equal(await message.inputValue(),"검토할 문구");
  await review.getByRole("button",{name:"작업 절차로 돌아가기"}).click();
  await skill.getByRole("button",{name:/채택 기록/}).click();
  assert.equal(await button("독립 검토 열기").count(),0);
  await skill.getByRole("button",{name:/포스터 선택/}).click();
  assert.ok((await call("PUT","/"+active.id,{enabled:false})).ok());
  await button("미디어 작업실 · 이미지 열기").click();
  await skill.getByRole("alert").waitFor();
  assert.equal(await studio.count(),0);
  await page.keyboard.press("Escape");
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"대화에 남겨 둔 문구");
  assert.deepEqual(traffic,[]);
  assert.deepEqual(pageErrors,[]);
});

test("작업 절차는 선택한 대화 발췌만 전달하고 거절·삭제·참조 중지 시 기존 선택과 초안을 지킨다", {timeout:60_000}, async t=>{
  const {page,base,token,pageErrors}=await openBrowserWorkspace(t);
  const folder=await mkdtemp(join(tmpdir(),"ags-step-refs-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  async function json(method,path,data) {
    const r=await page.request.fetch(base+path,{method,headers:{authorization:"Bearer "+token},data});
    assert.ok(r.ok(),path+" "+r.status());
    return r.json();
  }
  const file="전시.md";
  await writeFile(join(folder,file),"12월 14일 개막\n비공개 메모\n포스터는 세로");
  const project=await json("POST","/api/projects",{name:"홍보"});
  const path="/api/projects/"+project.id;
  const {root}=await json("PUT",path+"/root",{previous:null,path:folder});
  const session=await json("POST","/api/sessions",{provider:"mock",model:""});
  const chat="/api/sessions/"+session.id;
  await page.request.post(base+chat+"/chat",{headers:{authorization:"Bearer "+token},data:{message:"홍보 준비"}});
  await json("PUT","/api/settings/collaboration",{enabled:true});
  await json("PUT","/api/settings/knowledge",{enabled:true});
  const {version}=await json("POST",path+"/file",{root,path:file});
  for (const line of [1,2,3]) await json("POST",path+"/attach",
    {session:session.id,root,path:file,version,start:line,end:line,kind:line===3?"knowledge":"file"});
  const refs=await json("GET",chat+"/references");
  const skills="/api/settings/skills";
  const {digest}=await json("POST",skills+"/preview",{example:true});
  const [installed]=await json("POST",skills,{example:true,digest,reviewed:true});
  await json("PUT",skills+"/"+installed.id,{enabled:true});
  await page.reload();
  const button=name=>page.getByRole("button",{name,exact:true});
  const skill=page.getByRole("dialog",{name:"작업 절차"});
  const studio=page.getByRole("dialog",{name:"미디어 작업실"});
  const review=page.getByRole("dialog",{name:"독립 검토"});
  const step=name=>skill.getByRole("button",{name});
  const pick=n=>skill.getByRole("checkbox",{name:new RegExp("전시.md#L"+n)});
  const open=()=>button("발췌 1개로 열기").click({timeout:4000});
  await button("홍보 준비").click();
  await button("미디어 작업실").click();
  await studio.getByLabel("이미지 프롬프트").fill("제목은 위쪽에");
  await studio.getByRole("checkbox",{name:/2–2줄/}).check();
  await button("미디어 작업실 닫기").click();
  await button("독립 검토 바로가기").click();
  const message=review.getByLabel("검토 모델에 보낼 내용");
  await message.fill("일정을 확인해 줘");
  await review.getByRole("checkbox",{name:/2–2줄/}).check();
  await page.getByRole("textbox",{name:"메시지",exact:true}).focus();
  const requests=[];
  page.on("request",r=>{ if (r.method()!=="GET") requests.push(r); });
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox",{name:"명령 검색"}).fill("exhibition-promo");
  await page.getByRole("option",{name:/전시 홍보물 제작/}).click();
  await button("대화 발췌 선택").click({timeout:4000});
  await page.setViewportSize({width:360,height:740});
  await pick(1).check();
  assert.ok((await pick(1).boundingBox()).width<32);
  assert.ok(await skill.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await skill.getByText("12월 14일 개막",{exact:true}).waitFor();
  assert.doesNotMatch(await skill.innerText(),/비공개 메모|포스터는 세로/);
  await page.setViewportSize({width:1280,height:800});
  await step(/세로 영상 초안/).click();
  await button("대화 발췌 선택").click();
  assert.equal(await pick(1).isChecked(),false);
  await pick(3).check();
  await json("PUT","/api/settings/knowledge",{enabled:false});
  await open();
  await skill.getByRole("alert").waitFor({timeout:4000});
  assert.equal(await studio.count(),0);
  await step(/포스터 선택/).click();
  await button("대화 발췌 선택").click();
  assert.ok(await pick(3).isDisabled());
  await pick(1).check();
  page.once("dialog",d=>d.dismiss());
  await open();
  await button("선택 취소").click();
  await button("미디어 작업실 · 이미지 열기").click();
  assert.ok(await studio.getByRole("checkbox",{name:/2–2줄/}).isChecked());
  await button("작업 절차로 돌아가기").click();
  await button("대화 발췌 선택").click();
  await pick(1).check();
  page.once("dialog",d=>d.accept());
  await open();
  assert.equal(await studio.getByLabel("이미지 프롬프트").inputValue(),"제목은 위쪽에");
  assert.ok(await studio.getByRole("checkbox",{name:/1–1줄/}).isChecked());
  assert.equal(await studio.getByRole("checkbox",{name:/2–2줄/}).isChecked(),false);
  await button("작업 절차로 돌아가기").click();
  await step(/세로 영상 초안/).click();
  await button("대화 발췌 선택").click();
  await pick(1).check();
  await open();
  await studio.getByLabel("영상 프롬프트").waitFor();
  assert.ok(await studio.getByRole("checkbox",{name:/1–1줄/}).isChecked());
  await button("작업 절차로 돌아가기").click();
  await step(/독립 검토/).click();
  await button("대화 발췌 선택").click();
  await pick(1).check();
  page.once("dialog",d=>d.dismiss());
  await open();
  await button("선택 취소").click();
  await button("독립 검토 열기").click();
  assert.ok(await review.getByRole("checkbox",{name:/2–2줄/}).isChecked());
  await review.getByRole("button",{name:"작업 절차로 돌아가기"}).click();
  await button("대화 발췌 선택").click();
  await pick(1).check();
  page.once("dialog",d=>d.accept());
  await open();
  assert.equal(await message.inputValue(),"일정을 확인해 줘");
  await review.getByText(/보낼 내용 미리보기/).click();
  const preview=await review.locator(".review-preview").innerText();
  assert.match(preview,/12월 14일 개막/);
  assert.doesNotMatch(preview,/비공개 메모|포스터는 세로/);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(sessionStorage)),/12월 14일 개막|비공개 메모|전시.md/);
  // The composer can finish its debounced local estimate after the procedure opens.
  for (const r of requests) {
    assert.equal(r.method(),"POST");
    assert.equal(r.url(),base+chat+"/context-preview");
    assert.deepEqual(r.postDataJSON(),{message:"",summaryOnly:true});
  }
  const request=page.waitForRequest(r=>r.method()==="POST" && r.url()===base+chat+"/review");
  await button("승인하고 검토 요청").click();
  assert.deepEqual((await request).postDataJSON().referenceIds,[refs[0].id]);
  await review.getByRole("button",{name:"작업 절차로 돌아가기"}).click();
  await button("대화 발췌 선택").click();
  await pick(2).check();
  await json("DELETE",chat+"/references/"+refs[1].id);
  await open();
  await skill.getByRole("alert").waitFor({timeout:4000});
  assert.equal(await review.isVisible(),false);
  assert.deepEqual(pageErrors,[]);
});

test("명령 팔레트가 한글 조합과 초안 위치를 지키고 대화·설정·작업실을 바로 연다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const button = name => page.getByRole("button",{name,exact:true});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  const search = page.getByRole("combobox",{name:"명령 검색"});
  const focused = element => element.and(page.locator(":focus")).waitFor();
  await button("첫 대화 시작").click();
  await draft.fill("첫 대화에서 이어 쓸 초안");
  await button("미디어 작업실").click();
  await page.getByRole("tab",{name:"영상",exact:true}).click();
  await button("미디어 작업실 닫기").click();
  await draft.evaluate(el=>{el.focus(); el.setSelectionRange(2,5);});
  await page.keyboard.press("Control+k");
  await focused(search);
  await search.fill("작업실");
  assert.equal(await page.getByRole("option",{name:/다른 작업실 열기/}).count(),0);
  await search.press("ArrowDown");
  await page.getByRole("option",{name:/이미지/,selected:true}).waitFor();
  await search.dispatchEvent("compositionstart");
  await search.press("Enter");
  await focused(search);
  await search.dispatchEvent("compositionend");
  await search.press("Enter");
  await page.getByRole("tab",{name:"이미지",selected:true}).waitFor();
  await page.keyboard.press("Escape");
  await focused(draft);
  assert.deepEqual(await draft.evaluate(el=>[el.selectionStart,el.selectionEnd]),[2,5]);
  await button("미디어 작업실").click();
  await page.getByRole("tab",{name:"영상",selected:true}).waitFor();
  await button("미디어 작업실 닫기").click();
  await draft.press("Control+k");
  await search.fill("모든 대화의 기본값");
  await search.press("Enter");
  await page.getByRole("heading",{name:"모든 대화의 기본값",exact:true}).waitFor();
  await button("설정 닫기").click();
  await focused(draft);
  await draft.evaluate(el=>el.setSelectionRange(2,6,"backward"));
  await page.keyboard.press("Control+k");
  await search.press("Escape");
  await focused(draft);
  assert.deepEqual(await draft.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]),[2,6,"backward"]);
  assert.equal(await draft.inputValue(),"첫 대화에서 이어 쓸 초안");
  const original = await page.evaluate(()=>sessionStorage.getItem("ags-session"));
  await button("＋ 새 대화").click();
  await page.waitForFunction(id=>sessionStorage.getItem("ags-session")!==id,original);
  await draft.fill("두 번째 대화");
  await page.setViewportSize({width:375,height:812});
  await openSidebar(page);
  await button("명령 팔레트 열기").click();
  const palette = page.getByRole("dialog",{name:"명령 팔레트"});
  for (const width of [320,375]) {
    await page.setViewportSize({width,height:812});
    const rows = await palette.locator(".command-groups button").evaluateAll(items=>
      new Set(items.map(item=>item.getBoundingClientRect().top)).size);
    assert.equal(rows,2,`${width}px에서 명령 분류를 두 줄로 표시`);
    assert.ok(await palette.evaluate(el=>el.scrollWidth<=el.clientWidth));
  }
  await palette.getByRole("button",{name:"대화",exact:true}).click();
  await palette.getByRole("option").last().click();
  await page.waitForFunction(id=>sessionStorage.getItem("ags-session")===id,original);
  assert.equal(await draft.inputValue(),"첫 대화에서 이어 쓸 초안");
  assert.deepEqual(pageErrors,[]);
});

test("명령 팔레트 파일 검색은 이름만 조회하고 선택한 뒤에만 원문을 연다", async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:`Bearer ${token}`};
  const post = async (path,data) => (await page.request.post(base+path,{headers,data})).json();
  const project = await post("/api/projects",{name:"인쇄실"});
  const section = await post(`/api/projects/${project.id}/sections`,{name:"홍보"});
  const folder = await mkdtemp(join(tmpdir(),"ags-commands-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  await writeFile(join(folder,"전시 기획.md"),"선택한 뒤에 읽을 문장");
  const root = await page.request.put(`${base}/api/projects/${project.id}/root`,{headers,data:{previous:null,path:folder,writable:false}});
  assert.ok(root.ok());
  await post("/api/sessions",{sectionId:section.id});
  await page.reload();
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("그대로 둘 초안");
  const paths = [];
  page.on("request", r => {
    const name = new URL(r.url()).pathname.split("/").at(-1);
    if (["file-names","file","attach","workspace-read","chat","invoke","approve","entries"].includes(name)) paths.push(name);
  });
  await draft.press("Control+k");
  const search = page.getByRole("combobox",{name:"명령 검색"});
  await search.fill("전시 기획");
  const file = page.getByRole("option",{name:/전시 기획.md/});
  await file.waitFor();
  assert.deepEqual(paths,["file-names"]);
  await search.fill("결과가 없는 검색");
  assert.equal(await file.count(),0);
  await search.press("Enter");
  assert.ok(await search.isVisible());
  await search.fill("기획.md");
  await file.waitFor();
  assert.ok(paths.every(name => name === "file-names"));
  await file.click();
  const picker = page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부"});
  await picker.getByText("선택한 뒤에 읽을 문장",{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"그대로 둘 초안");
  assert.deepEqual(paths.filter(name=>name!=="file-names"),["file"]);
  assert.deepEqual(pageErrors,[]);
});

test("작업 바로가기 배치·숨김과 복원은 명령 팔레트 접근을 막지 않는다", async t=>{
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const button = name => page.getByRole("button",{name,exact:true});
  const rail = page.getByRole("group",{name:"작업 바로가기"});
  await button("첫 대화 시작").click();
  await button("작업 바로가기 설정").click();
  await page.getByRole("checkbox",{name:"독립 검토",exact:true}).uncheck();
  await button("현재 대화 첨부 위로").click();
  await button("설정 닫기").click();
  await page.reload();
  await button("현재 대화 첨부 바로가기").waitFor();
  assert.equal(await rail.getByRole("button").first().getAttribute("aria-label"),"현재 대화 첨부 바로가기");
  assert.equal(await button("독립 검토 바로가기").count(),0);
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.press("Control+k");
  const search = page.getByRole("combobox",{name:"명령 검색"});
  await search.fill("독립 검토");
  await search.press("Enter");
  await page.locator(".workspace-panel[open] h2").filter({hasText:"독립 검토"}).waitFor();
  await page.getByRole("button",{name:panelCloseName}).click();
  await draft.and(page.locator(":focus")).waitFor();
  await page.setViewportSize({width:320,height:710});
  await openSidebar(page);
  await button("명령 팔레트 열기").click();
  await search.fill("작업 바로가기");
  await search.press("Enter");
  const layout = page.locator(".rail-settings");
  await layout.waitFor();
  assert.ok(await layout.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await button("바로가기 기본값 복원").click();
  await button("설정 닫기").click();
  await page.setViewportSize({width:1280,height:810});
  await button("독립 검토 바로가기").waitFor();
  assert.equal(await rail.getByRole("button").first().getAttribute("aria-label"),"프로젝트 파일 바로가기");
  await page.evaluate(()=>localStorage.setItem("ags-rail",JSON.stringify({order:["bad"],hidden:["review"]})));
  await page.reload();
  await button("독립 검토 바로가기").waitFor();
  assert.equal(await rail.getByRole("button").first().getAttribute("aria-label"),"프로젝트 파일 바로가기");
  assert.deepEqual(pageErrors,[]);
});

test("프로젝트 자료를 먼저 보여 주고 작업 바로가기 설명이 패널 버튼을 가리지 않는다", async t=>{
  const {page,pageErrors}=await openBrowserWorkspace(t);
  const button=(name,root=page)=>root.getByRole("button",{name,exact:true});
  const rail=page.getByRole("group",{name:"작업 바로가기"});
  const panel=page.locator(".workspace-panel[open]");
  const size=width=>page.setViewportSize({width,height:830});
  await size(1440);
  const files=button("프로젝트 파일 바로가기");
  await files.click();
  const checkTip=async trigger=>{
    const tip=trigger.locator("span");
    await tip.waitFor({timeout:2000});
    const box=await tip.boundingBox();
    assert.ok(box.x>=0 && box.y>=0 && box.y+box.height<=830);
    for(const name of ["패널 확장","패널 닫기"]){
      const control=await button(name,panel).boundingBox();
      assert.ok(box.x+box.width<=control.x || box.x>=control.x+control.width ||
        box.y+box.height<=control.y || box.y>=control.y+control.height, name+" 가림");
    }
  };
  await files.hover();
  await checkTip(files);
  await button("예제 프로젝트로 둘러보기",panel).click();
  await startSectionChat(page);
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("계속할 초안");
  const materials=button("프로젝트 자료 바로가기");
  await materials.waitFor({timeout:2500});
  assert.equal(await rail.getByRole("button").first().getAttribute("aria-label"),"프로젝트 자료 바로가기");
  assert.equal(await files.count(),0);
  assert.equal(await button("지식 안내도 바로가기").count(),0);
  await button("현재 대화 첨부 바로가기").click();
  await panel.getByRole("heading",{name:"첨부 자료"}).waitFor();
  for (const width of [1000,1200,1440]){
    await size(width);
    await materials.hover();
    await checkTip(materials);
    await button("현재 대화 첨부 바로가기").hover();
    await checkTip(button("현재 대화 첨부 바로가기"));
  }
  await page.mouse.move(2,2);
  await button("현재 대화 첨부 바로가기").focus();
  await page.keyboard.press("Shift+Tab");
  await materials.and(page.locator(":focus-visible")).waitFor();
  await checkTip(materials);
  await page.keyboard.press("Enter");
  const dialog=page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  await dialog.getByLabel("검색 문구").and(page.locator(":focus")).waitFor({timeout:2500});
  await page.keyboard.press("Escape");
  await materials.and(page.locator(":focus")).waitFor();
  await button("패널 닫기",panel).click();
  // Closing the dialog must not reclaim focus from the next action a frame later.
  await materials.click();
  await dialog.getByLabel("검색 문구").and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Escape");
  await draft.focus();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
  assert.ok(await draft.evaluate(input=>input===document.activeElement));
  await draft.press("Control+k");
  const query=page.getByRole("combobox",{name:"명령 검색"});
  await query.fill("지식 안내도");
  await query.press("Enter");
  await panel.getByRole("heading",{name:"지식 안내도"}).waitFor({timeout:2500});
  await page.keyboard.press("F8");
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"계속할 초안");
  assert.deepEqual(pageErrors,[]);
});

test("오른쪽 작업 바로가기는 읽던 파일과 검토 초안을 보존하고 좁은 화면에서 자리를 비운다", {timeout:60_000}, async t => {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:1366,height:820});
  const headers = {authorization:`Bearer ${token}`};
  assert.ok((await page.request.put(`${base}/api/settings/collaboration`,{headers,data:{enabled:true}})).ok());
  const rail = page.getByRole("group",{name:"작업 바로가기"});
  const shortcut = name => rail.getByRole("button",{name:`${name==="첨부 자료" ? "현재 대화 첨부" : name} 바로가기`,exact:true});
  const files = shortcut("프로젝트 파일");
  const review = shortcut("독립 검토");
  const web = shortcut("프로젝트 자료");
  const panel = page.locator(".workspace-panel[open]");
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  // An existing layout with all tools pinned must keep the user's order and visibility.
  await page.evaluate(()=>localStorage.setItem("ags-rail",JSON.stringify({
    order:["files","references","web","knowledge","review","checkpoint","handoff","plugins"],hidden:[]
  })));
  await page.reload();
  await page.getByRole("button",{name:"첫 대화 시작"}).waitFor();
  await files.waitFor({timeout:3000});
  assert.equal(await files.count(),1);
  assert.equal(await review.count(),0);
  await files.hover();
  assert.equal(await files.getByText("프로젝트 파일",{exact:true}).isVisible(),true);
  await files.click();
  await panel.getByRole("button",{name:"예제 프로젝트로 둘러보기"}).click();
  await startSectionChat(page);
  await draft.fill("대화에 남긴 초안");
  assert.deepEqual(await rail.locator("[data-shortcut]").evaluateAll(buttons=>buttons.map(b=>b.dataset.shortcut)),
    ["files","references","web","knowledge","review","checkpoint"]);
  const label = await page.locator(".conversation:visible .section-label").innerText();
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
  const workspace = page.getByRole("dialog",{name:"프로젝트 자료"});
  await workspace.getByText(label,{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await web.and(page.locator(":focus")).waitFor();
  await web.press("Enter");
  await workspace.waitFor();
  await page.setViewportSize({width:375,height:812});
  await workspace.getByRole("button",{name:"웹 링크",exact:true}).click();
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
  await page.locator(".conversation:visible .section-label").waitFor({state:"hidden"});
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
  await panel.getByRole("button", {name:"패널 확장"}).click();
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

test("이 대화 설정을 보는 중 화면이 좁아져도 작업 패널은 설정을 닫을 때까지 기다린다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:1440, height:900});
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("설정 확인 후 이어 쓸 초안");
  await draft.press("F8");
  const panel = page.locator(".workspace-panel[open]");
  await openPanelPage(page, "지식 안내도");
  await page.getByRole("button", {name:"이 대화 설정", exact:true}).click();
  const settings = page.getByRole("dialog", {name:"이 대화 설정", exact:true});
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

function trackStartupReads(page, base) {
  const calls = {sessions:0, providers:0, documents:0, writes:0};
  page.on("request", request => {
    if (request.isNavigationRequest()) calls.documents++;
    // A debounced estimate from the old draft can arrive between restart and reload.
    if (request.method() === "POST" && /^\/api\/sessions\/[a-f0-9-]{36}\/context-preview$/.test(new URL(request.url()).pathname)) return;
    if (request.method() !== "GET") calls.writes++;
    if (request.url() === base + "/api/sessions") calls.sessions++;
    if (request.url() === base + "/api/providers") calls.providers++;
  });
  return calls;
}

for (const [list, label, width] of [["sessions", "대화 목록", 320], ["providers", "모델 목록", 1280]]) {
  test(`작업실 시작 중 ${label} 실패를 본문에서 복구하고 쓰던 초안을 연다 (${width}px)`, async t => {
    const {page, base, pageErrors} = await openBrowserWorkspace(t);
    await page.setViewportSize({width, height:640});
    await page.getByRole("button", {name:"첫 대화 시작"}).click();
    const draft = page.getByRole("textbox", {name:"메시지", exact:true});
    await draft.fill("미전송 초안");
    const calls = trackStartupReads(page, base);
    let attempts = 0;
    await page.route(base + "/api/" + list, route => {
      if (++attempts === 1) return route.fulfill({status:503, body:"Unavailable"});
      if (attempts === 2) return route.abort("failed");
      return route.continue();
    });
    await page.reload();
    const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
    const alert = page.getByRole("alert").filter({hasText:label});
    await alert.waitFor();
    await retry.and(page.locator(":focus")).waitFor();
    assert.equal(await page.getByRole("button", {name:"첫 대화 시작"}).count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await Promise.all([page.waitForEvent("requestfailed", r => r.url() === base + "/api/" + list), retry.press("Enter")]);
    await retry.and(page.locator(":focus")).waitFor();
    await retry.click();
    await retry.waitFor({state:"hidden"});
    await draft.waitFor();
    assert.equal(await draft.inputValue(), "미전송 초안");
    assert.equal(await alert.count(), 0);
    assert.deepEqual(calls, {sessions:1, providers:1, documents:1, writes:0, [list]:3});
    assert.deepEqual(pageErrors, []);
  });
}

test("좁은 대화에서 모델 목록의 연결 실패와 잘못된 응답을 구분하고 목록만 다시 읽는다", async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:320, height:568});
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("계속 작성할 초안");
  const calls = trackStartupReads(page, base);
  let attempts = 0;
  await page.route(base + "/api/providers", route => {
    if (++attempts === 1) return route.abort("connectionreset");
    if (attempts === 2) return route.fulfill({json:[{id:"mock", enabled:"PRIVATE_FIXTURE", defaultModel:""}]});
    if (attempts === 3) return route.fulfill({status:503, body:"PRIVATE_FIXTURE"});
    return route.continue();
  });
  await page.reload();
  const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
  const send = page.getByRole("button", {name:"전송 ↑", exact:true});
  const notice = page.getByRole("alert").filter({hasText:"모델 목록"});
  for (const expected of ["작업실 연결", "응답을 확인", "전송할 수 없습니다"]) {
    await notice.waitFor({timeout:5000});
    const text = await notice.innerText();
    assert.ok(text.includes(expected) && !text.includes("PRIVATE_FIXTURE") && !text.includes(base), "모델 목록 안내 확인");
    assert.ok(await send.isDisabled());
    assert.equal(await draft.inputValue(), "계속 작성할 초안");
    assert.ok(await retry.evaluate(button => {
      const rect = button.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
        document.documentElement.scrollWidth <= innerWidth;
    }));
    await Promise.all([page.waitForResponse(base + "/api/providers"), retry.press("Enter")]);
  }
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "계속 작성할 초안");
  assert.ok(await send.isEnabled());
  assert.equal(await notice.count(), 0);
  assert.deepEqual(calls, {sessions:1, providers:4, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("재시작 후 대화 ID가 누락된 목록은 채팅·이미지·영상 초안을 지우지 않고 다시 읽는다", {timeout:30_000}, async t => {
  const {page, base, token, stop, start, pageErrors} = await openBrowserWorkspace(t);
  const button = name => page.getByRole("button", {name, exact:true});
  const tab = name => page.getByRole("tab", {name, exact:true});
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  const image = page.getByLabel("이미지 프롬프트");
  const video = page.getByLabel("영상 프롬프트");
  await button("첫 대화 시작").click();
  await draft.fill("첫 대화의 메모");
  const first = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  await button("미디어 작업실").click();
  await image.fill("인쇄용 시안");
  await tab("영상").click();
  await video.fill("도입부 장면");
  await button("미디어 작업실 닫기").click();
  await button("＋ 새 대화").click();
  await page.locator(".session-row").nth(1).waitFor();
  await draft.fill("둘째 대화의 메모");
  await page.locator(".session-row:not(:has([aria-current])) .session-link").click();
  assert.equal(await draft.inputValue(), "첫 대화의 메모");
  const drafts = () => page.evaluate(() => Object.fromEntries(
    Object.entries(sessionStorage).filter(([key]) => key.startsWith("ags-draft:"))
  ));
  const saved = await drafts();
  assert.equal(Object.keys(saved).length, 4);
  await stop();
  await start(Number(new URL(base).port));
  const url = base + "/api/sessions";
  const rows = await (await page.request.get(url, {headers:{authorization:"Bearer " + token}})).json();
  const calls = trackStartupReads(page, base);
  await page.route(url, route => route.fulfill({
    json:rows.map(row => row.id === first ? {...row, id:undefined} : row)
  }), {times:1});
  await page.reload();
  await page.getByRole("alert").filter({hasText:"대화 목록"}).waitFor();
  assert.deepEqual(await drafts(), saved);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), first);
  assert.equal(await page.locator(".session-row").count(), 0);
  await button("다시 불러오기").press("Enter");
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "첫 대화의 메모");
  assert.deepEqual(calls, {sessions:2, providers:1, documents:1, writes:0});
  await button("미디어 작업실").click();
  assert.equal(await video.inputValue(), "도입부 장면");
  await tab("이미지").click();
  assert.equal(await image.inputValue(), "인쇄용 시안");
  await button("미디어 작업실 닫기").click();
  await page.locator(".session-row:not(:has([aria-current])) .session-link").click();
  assert.equal(await draft.inputValue(), "둘째 대화의 메모");
  assert.deepEqual(pageErrors, []);
});

async function chatAndMediaDraftWorkspace(t, firstDraft) {
  const workspace = await openBrowserWorkspace(t);
  const {page} = workspace;
  const button = name => page.getByRole("button", {name, exact:true});
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  const selected = () => page.evaluate(() => sessionStorage.getItem("ags-session"));
  const saved = () => page.evaluate(() => Object.fromEntries(
    Object.entries(sessionStorage).filter(([key]) => key.startsWith("ags-draft:"))
  ));
  await button("첫 대화 시작").click();
  await draft.fill(firstDraft);
  const first = await selected();
  await button("＋ 새 대화").click();
  await page.locator(".session-row").nth(1).waitFor();
  const second = await selected();
  await button("미디어 작업실").click();
  await page.getByLabel("이미지 프롬프트").fill("포스터 문구");
  await page.getByRole("tab", {name:"영상", exact:true}).click();
  await page.getByLabel("영상 프롬프트").fill("도입부");
  await button("미디어 작업실 닫기").click();
  return {...workspace, button, draft, selected, saved, first, second};
}

test("열린 대화를 API로 삭제한 경우에만 해당 대화의 채팅·미디어 초안을 정리한다", {timeout:30_000}, async t => {
  const {page, base, token, pageErrors, draft, selected, saved, first, second:id} =
    await chatAndMediaDraftWorkspace(t, "다른 대화의 메모");
  const path = base + "/api/sessions/" + id;
  const preview = path + "/context-preview";
  const presence = base + "/api/sessions/presence";
  await Promise.all([page.waitForResponse(preview), draft.fill("열린 대화의 메모")]);
  const before = await saved();
  assert.equal(Object.keys(before).length, 4);
  await page.route(preview, route => route.fulfill({status:404, json:{error:"unknown_session"}}), {times:1});
  await draft.fill("계속 작성한 메모");
  await page.getByRole("button", {name:/이번 전송 구성.*다시 확인/}).waitFor();
  assert.equal(await selected(), id);
  assert.deepEqual(await saved(), {...before, ["ags-draft:" + id]:"계속 작성한 메모"});

  const headers = {authorization:"Bearer " + token};
  const {confirmation} = await (await page.request.post(path + "/delete-preview", {headers})).json();
  assert.ok((await page.request.delete(path, {headers, data:{confirmation}})).ok());
  const [check] = await Promise.all([page.waitForResponse(presence), draft.fill("삭제 후 입력")]);
  assert.deepEqual(await check.json(), {sessions:[{id, exists:false}]});
  await page.waitForFunction(key => sessionStorage.getItem("ags-session") === key, first);
  assert.equal(await draft.inputValue(), "다른 대화의 메모");
  assert.deepEqual(await saved(), {["ags-draft:" + first]:"다른 대화의 메모"});
  assert.deepEqual(pageErrors, []);
});

test("목록에서 빠진 대화의 채팅·미디어 초안은 ID만 묶어 확인하고 복구한다", {timeout:30_000}, async t => {
  const {page, base, token, stop, start, pageErrors, button, draft, selected, saved, first, second} =
    await chatAndMediaDraftWorkspace(t, "보관한 대화의 메모");
  const headers = {authorization:"Bearer " + token};
  const url = base + "/api/sessions";
  assert.ok((await page.request.put(url + "/" + first + "/archive", {headers, data:{archived:true}})).ok());
  const before = await saved();
  assert.equal(Object.keys(before).length, 3);
  await stop();
  await start(Number(new URL(base).port));
  const extra = await (await page.request.post(url, {headers, data:{provider:"mock", model:""}})).json();
  let checks = 0;
  page.on("request", request => {
    if (request.url() === url + "/presence") checks++;
  });
  await page.route(url, route => route.fulfill({json:[extra]}), {times:1});
  await expectDraftRestoreWarning(page, base, extra.id, [first, second]);
  assert.deepEqual(await saved(), before);
  assert.equal(await selected(), second);
  assert.equal(await draft.count(), 0);
  assert.equal(checks, 1);
  await button("다시 불러오기").click();
  await draft.waitFor();
  assert.equal(await selected(), second);
  await button("미디어 작업실").click();
  assert.equal(await page.getByLabel("영상 프롬프트").inputValue(), "도입부");
  await page.getByRole("tab", {name:"이미지", exact:true}).click();
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(), "포스터 문구");
  await button("미디어 작업실 닫기").click();
  await button("보관함 보기").click();
  await page.locator(".session-link").click();
  assert.equal(await draft.inputValue(), "보관한 대화의 메모");
  assert.equal(checks, 1);
  assert.deepEqual(pageErrors, []);
});

test("재시작 후 모델 목록만 실패해도 같은 섹션의 대화를 옮겨 다니며 각 초안을 이어 쓴다", {timeout:30_000}, async t => {
  const {page,base,token,stop,start,pageErrors}=await openBrowserWorkspace(t);
  const headers={authorization:"Bearer "+token};
  async function api(path,data) {
    const response=await page.request.fetch(base+"/api/"+path,{method:data?"POST":"GET",headers,data});
    assert.ok(response.ok());
    return response.json();
  }
  const project=await api("projects",{name:"전시 준비"});
  const sectionId=(await api("projects")).sections.find(s=>s.projectId===project.id).id;
  async function chat(message) {
    const {id}=await api("sessions",{provider:"mock",model:"",sectionId});
    const sent=await page.request.post(base+"/api/sessions/"+id+"/chat",{headers,data:{message}});
    assert.ok(sent.ok());
    return id;
  }
  const first=await chat("첫 시안");
  const button=name=>page.getByRole("button",{name,exact:true});
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  await page.reload();
  await button("첫 시안").click();
  await draft.fill("첫 대화 메모");
  await stop();
  await start(Number(new URL(base).port));
  const second=await chat("이어서 홍보");
  const calls=trackStartupReads(page,base);
  const histories=[];
  const sends=[];
  page.on("request",r=>{
    for (const id of [first,second]) if (r.url()===base+"/api/sessions/"+id) histories.push(id);
    if (r.url().endsWith("/chat")) sends.push(r.url());
  });
  await page.route(base+"/api/providers",r=>r.fulfill({status:503}),{times:1});
  await page.reload();
  await page.getByRole("alert").filter({hasText:"모델 목록"}).waitFor();
  const open=async title=>{
    await button(title).click();
    await page.locator(".conversation .user-message").filter({hasText:title}).waitFor({timeout:5000});
  };
  await open("첫 시안");
  assert.equal(await draft.inputValue(),"첫 대화 메모");
  await open("이어서 홍보");
  assert.equal(await draft.inputValue(),"");
  await draft.fill("두 번째 초안");
  await draft.press("Enter");
  assert.ok(await button("전송 ↑").isDisabled());
  assert.ok(await button("등록 모델 선택").isDisabled());
  assert.equal(await page.getByText(/연결을 확인하거나 다른 모델/).count(),0);
  await open("첫 시안");
  assert.equal(await draft.inputValue(),"첫 대화 메모");
  await open("이어서 홍보");
  assert.equal(await draft.inputValue(),"두 번째 초안");
  assert.deepEqual(calls,{sessions:1,providers:1,documents:1,writes:0});
  await button("다시 불러오기").press("Enter");
  await button("다시 불러오기").waitFor({state:"hidden"});
  assert.ok(await button("전송 ↑").isEnabled());
  assert.ok(await draft.evaluate(el=>document.activeElement===el));
  assert.equal(await draft.inputValue(),"두 번째 초안");
  assert.deepEqual(histories,[first,second,first,second]);
  assert.equal(calls.sessions,1);
  assert.equal(calls.providers,2);
  assert.deepEqual(sends,[]);
  await draft.press("Enter");
  await page.locator(".reply").filter({hasText:"두 번째 초안"}).waitFor();
  assert.deepEqual(sends,[base+"/api/sessions/"+second+"/chat"]);
  assert.deepEqual(pageErrors,[]);
});

test("작업실 시작 중 모델 목록이 늦어도 기다리면 처음 응답으로 열리고 초점을 빼앗지 않는다", {timeout:30_000}, async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:320, height:568});
  await page.clock.install();
  const held = Promise.withResolvers();
  const calls = trackStartupReads(page, base);
  await page.route(base + "/api/providers", route => held.resolve(route), {times:1});
  await page.reload();
  const route = await held.promise;
  const sidebar = page.getByRole("button", {name:"대화 목록 열기"});
  await sidebar.focus();
  const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
  await page.clock.fastForward(5000);
  assert.equal(await retry.count(), 0);
  await page.clock.fastForward(5000);
  await page.getByRole("status").filter({hasText:/^모델 목록을 기다리고 있습니다/}).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.ok(await sidebar.and(page.locator(":focus")).isVisible());
  assert.ok(await retry.isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.clock.fastForward(30000);
  await route.continue();
  await page.getByRole("button", {name:"첫 대화 시작"}).waitFor();
  assert.deepEqual(calls, {sessions:1, providers:1, documents:1, writes:0});
  assert.equal(await retry.count(), 0);
  assert.deepEqual(pageErrors, []);
});

test("작업실 시작 중 늦은 대화 목록만 취소하고 다시 읽어 같은 탭의 미전송 초안을 연다", {timeout:30_000}, async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("전송하지 않은 메모");
  await page.clock.install();
  const held = Promise.withResolvers();
  const calls = trackStartupReads(page, base);
  await page.route(base + "/api/sessions", route => held.resolve(route), {times:1});
  const providers = page.waitForResponse(base + "/api/providers");
  await page.reload();
  const route = await held.promise;
  await (await providers).finished();
  await page.clock.fastForward(10000);
  await page.getByRole("status").filter({hasText:"대화 목록을 기다리고 있습니다"}).waitFor();
  const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
  await retry.and(page.locator(":focus")).waitFor();
  const aborted = page.waitForEvent("requestfailed", request => request === route.request());
  await retry.press("Enter");
  await aborted;
  await draft.waitFor();
  await route.fulfill({json:[]});
  assert.equal(await draft.inputValue(), "전송하지 않은 메모");
  assert.deepEqual(calls, {sessions:2, providers:1, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("작업실 시작 중 실패와 지연이 겹치면 재시도 범위를 안내하고 두 번째 지연도 복구한다", async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:320, height:568});
  await page.clock.install();
  let sessions = 0;
  let providers = 0;
  await page.route(base + "/api/sessions", route => ++sessions === 1 ? route.fulfill({status:503}) : route.continue());
  await page.route(base + "/api/providers", route => {
    if (++providers > 2) return route.continue();
  });
  await page.reload();
  await page.getByRole("alert").filter({hasText:"대화 목록"}).waitFor();
  await page.clock.fastForward(10000);
  const notice = page.getByRole("status").filter({hasText:/모델 목록.*두 목록/});
  await notice.waitFor();
  const box = await notice.boundingBox();
  assert.ok(box.x >= 12 && box.x + box.width <= page.viewportSize().width - 12);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
  const recovered = page.waitForResponse(base + "/api/sessions");
  await retry.click();
  await (await recovered).finished();
  await page.getByRole("status").filter({hasText:"작업실을 열고 있습니다"}).waitFor();
  assert.equal(await retry.count(), 0);
  await page.clock.fastForward(10000);
  await page.getByRole("status").filter({hasText:/^모델 목록을 기다리고 있습니다/}).waitFor();
  await retry.click();
  await page.getByRole("button", {name:"첫 대화 시작"}).waitFor();
  assert.equal(sessions, 2);
  assert.equal(providers, 3);
  assert.deepEqual(pageErrors, []);
});

test("목록 동시 실패 후 성공한 대화 목록은 유지하고 빈 모델 목록만 다시 읽는다", async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:320, height:568});
  let sessions = 0;
  let providers = 0;
  await page.route(base + "/api/sessions", route => ++sessions === 1 ? route.abort("failed") : route.continue());
  await page.route(base + "/api/providers", route => {
    if (++providers === 1) return route.fulfill({status:503});
    if (providers === 2) return route.fulfill({json:[]});
    if (providers === 3) return route.abort("connectionrefused");
    return route.continue();
  });
  await page.reload();
  const alert = page.getByRole("alert");
  const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
  await alert.filter({hasText:"대화 목록과 모델 목록"}).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await retry.click();
  await alert.filter({hasText:/^모델 목록/}).waitFor();
  assert.match(await alert.innerText(), /응답을 확인/);
  await retry.click();
  await alert.filter({hasText:"작업실 연결"}).waitFor({timeout:5000});
  await retry.click();
  const start = page.getByRole("button", {name:"첫 대화 시작"});
  await start.waitFor();
  assert.ok(await start.isEnabled());
  assert.equal(sessions, 2);
  assert.equal(providers, 4);
  assert.deepEqual(pageErrors, []);
});

test("작업실 목록 재시도 중 인증이 만료되면 로그인으로 돌아간다", async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  let sessions = 0;
  await page.route(base + "/api/sessions", route => route.fulfill({status:++sessions === 1 ? 503 : 401}));
  await page.reload();
  const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
  await retry.click();
  await page.getByLabel("로컬 인증 토큰").waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-token") === null), true);
  assert.equal(await retry.count(), 0);
  assert.equal(sessions, 2);
  assert.deepEqual(pageErrors, []);
});

for (const [delayed, expected] of [["화면 안내", "문서 완료"], ["문서 본문", "문서 본문 대기"]]) {
  test(`초안 복원 검사에서 ${delayed} 대기도 같은 20초 안에 끝나야 한다`, async t => {
    t.mock.timers.enable({apis:["setTimeout"]});
    const page = new EventEmitter();
    const body = Promise.withResolvers();
    const screen = Promise.withResolvers();
    const pending = checkFirstReads(page, "http://localhost", "초안 복원", [{name:"문서", path:"/"}], () => {
      page.emit("request", {
        method: () => "GET", url: () => "http://localhost/",
        response: async () => ({status: () => 200, body: () => body.promise}),
      });
      return screen.promise;
    });
    t.mock.timers.tick(11_500);
    if (delayed === "화면 안내") body.resolve(Buffer.from("ok"));
    else screen.resolve();
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(8_500);
    // Release the late operation so a missing deadline fails instead of hanging.
    body.resolve(Buffer.from("ok"));
    screen.resolve();
    await assert.rejects(pending, error => error.message.includes("시간 초과") && error.message.includes(expected));
    assert.equal(page.listenerCount("request"), 0);
  });
}

for (const [fault, expected] of [
  ["script", "화면 스크립트 연결 실패"],
  ["style", "화면 스타일 실패"],
  ["list", "대화 목록 HTTP 503"],
  ["invalidSession", "대화 목록 응답 확인 실패"],
  ["presence", "대화 존재 확인 HTTP 503"],
  ["broken", "대화 존재 확인 응답 확인 실패"],
  ["other", "대화 존재 확인 응답 확인 실패"],
  ["absent", "대화 존재 확인 응답 확인 실패"],
]) {
  test(`초안 복원 검사에서 ${fault} 오류를 목록 누락 확인으로 오인하지 않는다`, async t => {
    const {page, base, token} = await openBrowserWorkspace(t);
    await page.getByRole("button", {name:"첫 대화 시작"}).click();
    await page.getByRole("textbox", {name:"메시지", exact:true}).fill("비공개 초안");
    const id = await page.evaluate(() => sessionStorage.getItem("ags-session"));
    const list = base + "/api/sessions";
    const headers = {authorization:"Bearer " + token};
    const extra = await (await page.request.post(list, {headers})).json();
    const body = "SENSITIVE_FIXTURE_" + token;
    if (fault === "script") await page.route(base + "/app.js", route => route.abort("connectionfailed"));
    if (fault === "style") await page.route(base + "/app.css", route => route.fulfill({status:503, body}));
    const listed = fault === "invalidSession" ? {...extra, archived:body} : extra;
    await page.route(list, route => route.fulfill(fault === "list" ? {status:503, body} : {json:[listed]}));
    await page.route(list + "/presence", route => {
      if (fault === "presence") return route.fulfill({status:503, body});
      if (fault === "broken") return route.fulfill({body});
      return route.fulfill({json:{sessions:[{id:fault === "other" ? extra.id : id, exists:fault !== "absent"}]}});
    });
    await assert.rejects(expectDraftRestoreWarning(page, base, extra.id, [id]), error => {
      assert.ok(error.message.includes(expected), "초안 복원 실패 단계 누락");
      for (const value of [base, token, id, extra.id, "비공개 초안", "SENSITIVE_FIXTURE_"]) {
        assert.ok(!error.message.includes(value), "초안 복원 진단에 민감한 내용 포함");
      }
      return true;
    });
  });
}

test("작업실 진입 진단은 알려지지 않은 브라우저 실패 문구를 그대로 남기지 않는다", async () => {
  const page = new EventEmitter();
  const pending = checkFirstReads(page, "http://localhost", "작업실 진입", [{name:"모델 목록", path:"/api/providers"}], () => {
    page.emit("request", {
      method: () => "GET", url: () => "http://localhost/api/providers",
      response: async () => null, failure: () => ({errorText:"net::ERR_CONNECTION_RESET PRIVATE_FIXTURE"}),
    });
  });
  await assert.rejects(pending, error => error.message === "작업실 진입 실패 · 모델 목록 연결 실패");
  assert.equal(page.listenerCount("request"), 0);
});

// The login probe and the first conversation list use the same URL.
for (const [stage,api,occurrence,fault,expected] of [
  ["인증","sessions",1,"http","인증 HTTP 503"],
  ["대화 목록","sessions",2,"disconnect","대화 목록 연결 실패"],
  ["대화 목록","sessions",2,"duplicate","대화 목록 응답 확인 실패"],
  ["모델 목록","providers",1,"connectionfailed","모델 목록 연결 실패 (ERR_CONNECTION_FAILED)"],
  ["모델 목록","providers",1,"connectionreset","모델 목록 연결 실패 (ERR_CONNECTION_RESET)"],
  ["모델 목록","providers",1,"connectionrefused","모델 목록 연결 실패 (ERR_CONNECTION_REFUSED)"],
  ["모델 목록","providers",1,"aborted","모델 목록 연결 실패 (ERR_ABORTED)"],
  ["모델 목록","providers",1,"invalid","모델 목록 응답 확인 실패"],
  ["모델 목록","providers",1,"empty","모델 목록 응답 확인 실패"],
  ["작업 목록","tasks",1,"disconnect","작업 목록 연결 실패"],
  ["작업 목록","tasks",1,"broken","작업 목록 응답 확인 실패"],
]) {
  test(`작업실 진입 검사에서 ${stage} 실패를 구분하고 민감한 내용을 남기지 않는다 (${fault})`,async t=>{
    const {base,token,context,openWorkspace}=await prepareBrowserWorkspace(t);
    const diagnostics=[];
    let attempts=0;
    await context.route(base+"/api/"+api,r=>{
      if (++attempts!==occurrence) return r.continue();
      if (fault==="disconnect") return r.abort("connectionfailed");
      if (fault.startsWith("connection") || fault==="aborted") return r.abort(fault);
      if (fault==="duplicate") {
        const session={id:crypto.randomUUID(), title:"SENSITIVE_FIXTURE_"+token, provider:"mock", model:"", preset:"general"};
        return r.fulfill({json:[session,session]});
      }
      if (fault==="invalid") return r.fulfill({json:[{id:"mock", enabled:"SENSITIVE_FIXTURE_"+token, defaultModel:""}]});
      if (fault==="empty") return r.fulfill({json:[]});
      return r.fulfill({status:fault==="http"?503:200,body:"SENSITIVE_FIXTURE_"+token});
    });
    await assert.rejects(openWorkspace(line=>diagnostics.push(line)),error=>{
      assert.ok(error.message.includes(expected),stage+" 실패 단계 누락");
      const logs=[...diagnostics,error.message].join("\n");
      assert.ok(!logs.includes(token) && !logs.includes(base) && !logs.includes("SENSITIVE_FIXTURE_"));
      return true;
    });
    assert.equal(attempts,occurrence,"실패한 첫 요청을 다음 조회로 대체하지 않는다");
  });
}

for (const source of ["본문 검색", "도착한 독립 검토"]) {
  test(`${source}에서 다른 창의 대화 목록이 잘못되면 현재 초안을 유지하고 같은 항목을 다시 연다`, {timeout:30_000}, async t => {
    const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
    const headers = {authorization:"Bearer " + token};
    const list = base + "/api/sessions";
    await page.getByRole("button", {name:"첫 대화 시작"}).click();
    const draft = page.locator('.composer textarea[aria-label="메시지"]');
    await draft.fill("기존 대화에 남길 초안");
    const selected = () => page.evaluate(() => sessionStorage.getItem("ags-session"));
    const original = await selected();
    // Create the target after this window loaded its sidebar.
    const other = await (await page.request.post(list, {headers})).json();
    const path = list + "/" + other.id;
    const search = source === "본문 검색";
    const dialog = page.getByRole("dialog", {name:search ? "대화 본문 검색" : "작업 목록", exact:true});
    const message = "작품 표기 최종 확인";
    if (search) {
      assert.ok((await page.request.post(path + "/chat", {headers, data:{message}})).ok());
      await page.getByRole("combobox", {name:"대화 검색 범위"}).selectOption("body");
      const input = page.getByRole("searchbox", {name:"본문 검색어"});
      await input.fill(message);
      await input.press("Enter");
    } else {
      assert.ok((await page.request.put(base + "/api/settings/collaboration", {headers, data:{enabled:true}})).ok());
      assert.ok((await page.request.post(path + "/review", {headers, data:{
        id:crypto.randomUUID(), approved:true, target:{provider:"mock", model:""}, message,
      }})).ok());
      await page.getByRole("button", {name:"작업 목록", exact:true}).click();
    }
    const item = dialog.getByRole("button", {name:search ? /1턴.*질문/ : /작품 표기 최종 확인/});
    await item.waitFor({timeout:5000});
    const calls = {lists:0, history:0, writes:0};
    page.on("request", req => {
      if (req.url() === list) calls.lists++;
      if (req.url() === path) calls.history++;
      if (req.method() !== "GET" && /\/(chat|review|acknowledge|search)$/.test(req.url())) calls.writes++;
    });
    const wrong = search ? [{...other, title:{private:"PRIVATE_FIXTURE"}}] : [other, {...other, archived:true}];
    for (const failure of [{json:wrong}, {body:"PRIVATE_FIXTURE"}, {json:[]}]) {
      await page.route(list, route => route.fulfill(failure), {times:1});
      await Promise.all([page.waitForResponse(list), item.click()]);
      await page.waitForFunction(id => sessionStorage.getItem("ags-session") !== id ||
        document.querySelector("dialog[open] [role=alert]"), original);
      assert.ok(await selected() === original, "검증하기 전에 다른 대화로 이동했습니다.");
      const notice = await dialog.getByRole("alert").innerText();
      assert.match(notice, failure.json?.length === 0 ? /대화를 찾을 수 없/ : /대화 목록/);
      assert.ok(!notice.includes("PRIVATE_FIXTURE") && !notice.includes(base));
      assert.equal(await draft.inputValue(), "기존 대화에 남길 초안");
      assert.equal(calls.history, 0);
    }
    await item.click();
    await dialog.waitFor({state:"hidden"});
    if (search) await page.locator("article:focus .user-message").filter({hasText:message}).waitFor();
    else await page.getByLabel("반영할 검토 내용").waitFor();
    assert.ok(await selected() === other.id);
    assert.deepEqual(calls, {lists:4, history:1, writes:0});
    assert.equal(await page.evaluate(id => sessionStorage.getItem("ags-draft:" + id), original), "기존 대화에 남길 초안");
    assert.deepEqual(pageErrors, []);
  });
}

test("작업실 진입 검사는 첫 대화 버튼이 보여도 작업 목록을 끝까지 읽고 독립된 프로젝트 조회는 기다리지 않는다",async t=>{
  const {base,context,openWorkspace}=await prepareBrowserWorkspace(t);
  const held=Promise.withResolvers();
  const task=Promise.withResolvers();
  const diagnostics=[];
  let opened=false;
  await context.route(base+"/api/projects",r=>r.fulfill({status:503}));
  await context.route(base+"/api/tasks",async r=>{
    task.resolve(r.request().frame().page());
    await held.promise;
    return r.continue();
  },{times:1});
  const ready=openWorkspace(line=>diagnostics.push(line)).then(result=>{opened=true;return result;});
  try {
    const page=await Promise.race([task.promise,ready.then(result=>result.page)]);
    await page.getByRole("button",{name:"첫 대화 시작"}).waitFor();
    await page.getByRole("button",{name:"프로젝트 목록 다시 불러오기"}).waitFor();
    assert.equal(opened,false);
  } finally {held.resolve();}
  const {pageErrors}=await ready;
  assert.deepEqual(pageErrors,[]);
  assert.deepEqual(diagnostics,[]);
});

test("검사 첫 문서의 연결만 한 번 끊기면 새 탭에서 로그인 화면을 열고 진단을 남긴다", async t => {
  const {base, context, openLogin} = await prepareBrowserWorkspace(t);
  const documents = [];
  const diagnostics = [];
  let styles = 0;
  let api = 0;
  context.on("request", request => {
    if (request.url() === base + "/app.css") styles++;
    if (request.url().startsWith(base + "/api/")) api++;
  });
  await context.route(base + "/", route => {
    documents.push(route.request().frame().page());
    return documents.length === 1 ? route.abort("connectionfailed") : route.continue();
  });
  const {page, login, pageErrors} = await openLogin(line => diagnostics.push(line));
  assert.equal(documents.length, 2);
  assert.ok(documents[0].isClosed());
  assert.ok(documents[1] === page);
  assert.equal(await login.inputValue(), "");
  assert.equal(styles, 1);
  assert.equal(api, 0);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(diagnostics, ["GET /: ERR_CONNECTION_FAILED (1/2)"]);
});

test("검사 첫 문서의 연결이 계속 끊기면 두 번째 실패를 그대로 알린다", async t => {
  const {base, context, openLogin} = await prepareBrowserWorkspace(t);
  const diagnostics = [];
  let documents = 0;
  await context.route(base + "/", route => {
    documents++;
    return route.abort("connectionfailed");
  });
  await assert.rejects(openLogin(line => diagnostics.push(line)), /ERR_CONNECTION_FAILED/);
  assert.equal(documents, 2);
  assert.deepEqual(diagnostics, ["GET /: ERR_CONNECTION_FAILED (1/2)", "GET /: ERR_CONNECTION_FAILED (2/2)"]);
});

test("검사 첫 문서의 HTTP 오류·요청 취소·연결 거절·서버 종료에는 재접속하지 않는다", async t => {
  const {base, context, openLogin, stop} = await prepareBrowserWorkspace(t);
  for (const [failure, expected] of [
    ["http", /GET \/.*503/], ["aborted", /ERR_ABORTED/],
    ["connectionrefused", /ERR_CONNECTION_REFUSED/], ["exit", /ERR_CONNECTION_FAILED/],
  ]) {
    let documents = 0;
    await context.route(base + "/", route => {
      documents++;
      if (failure === "http") return route.fulfill({status:503, body:"unavailable"});
      return route.abort(failure === "exit" ? "connectionfailed" : failure);
    });
    if (failure === "exit") await stop();
    await assert.rejects(openLogin(() => {}), expected);
    assert.equal(documents, 1, failure);
    await context.unroute(base + "/");
  }
});

test("검사 첫 문서 응답 뒤 스타일 연결이 끊기면 문서는 유지하고 앱이 스타일만 복구한다", async t => {
  const {base, context, openLogin} = await prepareBrowserWorkspace(t);
  const diagnostics = [];
  let styles = 0;
  let documents = 0;
  context.on("request", request => {
    if (request.isNavigationRequest()) documents++;
  });
  await context.route(base + "/app.css", route => {
    return ++styles === 1 ? route.abort("connectionfailed") : route.continue();
  });
  const {login} = await openLogin(line => diagnostics.push(line));
  assert.ok(await login.isVisible());
  assert.equal(documents, 1);
  assert.equal(styles, 2);
  assert.deepEqual(diagnostics, ["/app.css: request failed → 200"]);
});

test("처음에 화면 스타일만 누락되면 한 번 복구하고 같은 탭의 초안과 답변 버튼을 표시한다", async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:1280, height:800});
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("합성 질문");
  await draft.press("Enter");
  const review = page.getByRole("button", {name:"문장 독립 검토", exact:true});
  await review.waitFor();
  await draft.fill("이어서 쓸 초안");
  let requests = 0;
  await page.route(base + "/app.css", route => {
    if (++requests === 1) return route.fulfill({status:503, contentType:"text/plain", body:"Unavailable"});
    return route.continue();
  });
  await page.reload();
  await review.waitFor();
  assert.equal(requests, 2);
  assert.equal(await draft.inputValue(), "이어서 쓸 초안");
  const buttons = await page.locator(".reply-actions > button").evaluateAll(items => items.map(el => {
    const {top, height} = el.getBoundingClientRect();
    return {top, height};
  }));
  assert.equal(buttons.length, 3);
  assert.ok(buttons[0].height >= 30);
  assert.deepEqual(buttons[0], buttons[1]);
  assert.deepEqual(buttons[1], buttons[2]);
  await page.reload();
  await review.waitFor();
  assert.equal(requests, 3, "정상 시작에서는 스타일을 한 번만 요청합니다.");
  assert.deepEqual(pageErrors, []);
});

test("스타일 재시도까지 실패하면 작업실 요청을 보류하고 사용자가 화면만 다시 불러온다", async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  const start = page.getByRole("button", {name:"첫 대화 시작"});
  const retry = page.getByRole("button", {name:"화면 스타일 다시 불러오기"});
  let requests = 0;
  let documents = 0;
  let apiCalls = 0;
  page.on("request", request => {
    if (request.isNavigationRequest()) documents++;
    if (request.url().startsWith(base + "/api/")) apiCalls++;
  });
  await page.route(base + "/app.css", route => {
    requests++;
    if (requests === 1) return route.abort("failed");
    if (requests <= 3) return route.fulfill({status:200, contentType:"text/css", body:"/* empty */"});
    return route.continue();
  });
  await page.reload();
  await retry.or(start).waitFor();
  assert.equal(requests, 2);
  assert.equal(apiCalls, 0);
  await page.getByRole("alert").filter({hasText:"화면 스타일"}).waitFor();
  await retry.and(page.locator(":focus")).waitFor();
  await Promise.all([page.waitForResponse(base + "/app.css"), page.keyboard.press("Enter")]);
  await retry.and(page.locator(":focus")).waitFor();
  assert.equal(requests, 3);
  assert.equal(apiCalls, 0);
  await retry.click();
  await start.waitFor();
  assert.equal(requests, 4);
  assert.equal(documents, 1);
  assert.equal(await page.locator('link[rel="stylesheet"][href="/app.css"]').count(), 1);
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
    await page.getByText(/문구 검색은 “검색어”/).waitFor();
    await page.getByRole("button", {name:"이번 전송에 허용"}).click();
    await page.getByRole("button", {name:"폴더 읽기 · 1회 허용 · 로컬 폴더 조회"}).waitFor();
    const draft = page.getByRole("textbox", { name: "메시지", exact: true });
    await draft.fill("“인쇄본”을 언제 어디로 옮겼는지 찾아줘");
    await draft.press("Enter");
    const turn = page.getByRole("article").first();
    const trigger = turn.getByRole("button", { name: "문장 독립 검토", exact:true });
    await trigger.waitFor();
    const row = await Promise.all(["답변 복사","문장 독립 검토","답변 더보기"].map(name =>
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
    await openPanelPage(page, "독립 검토");
    assert.equal(await objective.inputValue(), sentence);
    await openPanelPage(page, "프로젝트 파일");
    await project.waitFor();
    await openPanelPage(page, "독립 검토");
    if (resizedWidth < 1000) {
      const active = review.getByRole("button", {name:"독립 검토", exact:true});
      assert.equal(await active.innerText(), "독립 검토");
      assert.equal(await active.getAttribute("aria-current"), "page");
    } else {
      assert.equal(await page.getByRole("button",{name:"독립 검토 바로가기",exact:true}).getAttribute("aria-pressed"), "true");
    }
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
  await openPanelPage(page, "독립 검토");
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
  const materials = count => page.getByRole("button", {name:"현재 대화 첨부 바로가기", exact:true})
    .and(page.locator(`[aria-description="첨부 자료 ${count}개"]`));
  await materials(0).click();
  assert.equal(await materials(0).locator(".reference-count").count(),0);
  await button("파일에서 줄 고르기").click();
  await checkDock("프로젝트 · 파일");
  await button("일정.md").click();
  await button("2줄 선택").click();
  await button("현재 대화에 첨부").click();
  await panel.getByText("2–2줄을 첨부했습니다.", { exact: true }).waitFor();
  await materials(1).click();
  await checkDock("첨부 자료");
  assert.equal(await materials(1).locator(".reference-count").innerText(), "1");
  await button("패널 확장").click();
  const tab = button("첨부 자료");
  assert.equal(await tab.getAttribute("aria-description"), "첨부 자료 1개");
  assert.equal(await tab.locator(".reference-count").innerText(), "1");
  await button("대화와 나란히 보기").click();
  await materials(1).waitFor();
  await panel.locator("pre").filter({ hasText: /^개막 안내는 금요일까지 확정한다\.$/ }).waitFor();
  await openPanelPage(page, "독립 검토");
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

async function openReviewTask(t) {
  const {page,base,token,pageErrors}=await openBrowserWorkspace(t);
  const folder=await mkdtemp(join(tmpdir(),"ags-review-folder-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  async function api(method,path,data) {
    const response=await page.request.fetch(base+"/api/"+path,{method,headers:{authorization:"Bearer "+token},data});
    assert.ok(response.ok(),path+" "+response.status());
    return response.json();
  }
  const {id}=await api("POST","projects",{name:"일정 검토"});
  const {sections}=await api("GET","projects");
  const sectionId=sections.find(s=>s.projectId===id).id;
  const connect=(previous,writable)=>api("PUT","projects/"+id+"/root",{previous,path:folder,writable});
  const {root}=await connect(null,true);
  await api("PUT","settings/collaboration",{enabled:true});
  const owner=await api("POST","sessions",{sectionId});
  const route="sessions/"+owner.id+"/review";
  const requestReview=message=>api("POST",route,{id:crypto.randomUUID(),approved:true,
    target:{provider:"mock",model:""},message});
  const review=await requestReview("개막일 검토를 부탁합니다.");
  const resultPath=base+"/api/"+route+"/"+review.id;
  const projects=base+"/api/projects";
  await Promise.all([page.waitForResponse(projects),page.reload()]);
  await reachSidebar(page);
  await page.getByRole("button",{name:"작업 목록",exact:true}).click();
  const task=page.getByRole("list",{name:"도착한 독립 검토"}).getByRole("button",{name:/개막일 검토/});
  await task.waitFor();
  const panel=page.locator(".workspace-panel[open]");
  const button=name=>panel.getByRole("button",{name,exact:true});
  const previewPath=base+"/api/sessions/"+owner.id+"/context-preview";
  return {page,pageErrors,projects,task,panel,button,review,resultPath,requestReview,previewPath,readOnly:()=>connect(root,false)};
}

test("도착한 검토 결과가 다른 요청이거나 불완전하면 채택하지 않고 선택한 결과만 다시 읽는다", {timeout:30_000}, async t=>{
  const {page,pageErrors,projects,task,panel,button,review,resultPath,requestReview}=await openReviewTask(t);
  const other=await requestReview("다른 검토의 의견입니다.");
  const wrong=[other,{...review,reply:null},{...review,status:"streaming"},{...review,media:{kind:"image"}},
    {...review,provider:"missing"},{...review,acknowledged:"false"},{...review,finishReason:"unknown"}];
  const calls=[];
  page.on("request",req=>{
    const url=req.url();
    if (url===projects || url.includes("/review") || url.endsWith("/chat") || url.endsWith("/approve"))
      calls.push([req.method(),url]);
  });
  let i=0;
  await page.route(resultPath,r=>r.fulfill({json:wrong[i++]}),{times:wrong.length});
  await task.click();
  const excerpt=panel.getByLabel("반영할 검토 내용");
  const retry=button("다시 읽기");
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("이어 쓸 대화 초안");
  for (const bad of wrong) {
    await retry.or(excerpt).waitFor();
    assert.equal(await excerpt.count(),0,"잘못된 검토 결과를 편집할 수 없어야 합니다. "+bad.id);
    assert.equal(await button("확인 완료").count(),0);
    assert.equal(await button("검토 결과 파일로 저장").count(),0);
    await panel.getByRole("alert").filter({hasText:"검토 결과"}).waitFor();
    await Promise.all([page.waitForResponse(resultPath),retry.press("Enter")]);
  }
  await excerpt.waitFor();
  assert.equal(await excerpt.inputValue(),review.reply);
  assert.ok(await excerpt.and(page.locator(":focus")).isVisible());
  assert.equal(await draft.inputValue(),"이어 쓸 대화 초안");
  await button("검토 결과 파일로 저장").waitFor();
  assert.equal(calls.filter(([,url])=>url===projects).length,1);
  assert.deepEqual(calls.filter(([,url])=>url!==projects),Array(wrong.length+1).fill(["GET",resultPath]));
  assert.deepEqual(pageErrors,[]);
});

test("도착한 검토 결과가 늦으면 중복 조회를 막고 편집 중인 대화 초점은 유지한다", {timeout:30_000}, async t=>{
  const {page,pageErrors,task,panel,button,review,resultPath}=await openReviewTask(t);
  await page.clock.install();
  const first=Promise.withResolvers(), second=Promise.withResolvers();
  let count=0;
  await page.route(resultPath,r=>(++count===1 ? first : second).resolve(r));
  await task.click();
  const initial=await first.promise;
  await page.clock.fastForward(10_000);
  const retry=button("다시 읽기");
  await retry.waitFor({timeout:4000});
  const cancelled=page.waitForEvent("requestfailed",req=>req===initial.request());
  await retry.press("Enter");
  await cancelled;
  const pending=await second.promise;
  await retry.press("Enter");
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("기존 초안");
  await draft.evaluate(el=>el.setSelectionRange(0,2));
  await page.clock.fastForward(10_000);
  await panel.getByRole("status").filter({hasText:/검토 결과가 늦어/}).waitFor();
  await pending.continue();
  await panel.getByLabel("반영할 검토 내용").waitFor();
  assert.equal(await panel.getByLabel("반영할 검토 내용").inputValue(),review.reply);
  await page.keyboard.type("OK");
  assert.equal(await draft.inputValue(),"OK 초안");
  assert.equal(count,2);
  assert.deepEqual(pageErrors,[]);
});

test("좁은 화면에서 도착한 검토를 기다리면 처음 선택한 결과를 한 번만 읽는다", {timeout:30_000}, async t=>{
  const {page,pageErrors,task,panel,button,review,resultPath}=await openReviewTask(t);
  const held=Promise.withResolvers();
  let reads=0;
  await page.clock.install();
  await page.route(resultPath,r=>{reads++;held.resolve(r);});
  await task.click();
  const pending=await held.promise;
  await page.setViewportSize({width:320,height:568});
  await page.clock.fastForward(10_000);
  const retry=button("다시 읽기");
  await retry.waitFor();
  await retry.scrollIntoViewIfNeeded();
  await retry.focus();
  const box=await retry.boundingBox();
  assert.ok(box.x>=0 && box.x+box.width<=320 && box.y>=0 && box.y+box.height<=568);
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await pending.continue();
  const excerpt=panel.getByLabel("반영할 검토 내용");
  assert.equal(await excerpt.inputValue(),review.reply);
  await excerpt.and(page.locator(":focus")).waitFor();
  const field=await excerpt.boundingBox();
  const editor=await panel.locator(".review-editor").boundingBox();
  assert.ok(field.y>=editor.y && field.y+field.height<=editor.y+editor.height);
  assert.equal(await retry.count(),0);
  assert.equal(reads,1);
  assert.deepEqual(pageErrors,[]);
});

test("이전 검토를 접으면 대기 중인 조회를 취소하고 다시 편집한 의견은 유지한다", {timeout:30_000}, async t=>{
  const {page,pageErrors,task,panel,button,review,resultPath,requestReview}=await openReviewTask(t);
  await task.click();
  await panel.getByLabel("반영할 검토 내용").waitFor();
  await button(panelCloseName).click();
  const recent=await requestReview("최근 의견");
  await openPanelPage(page,"독립 검토");
  const history=panel.getByText("검토 이력 2건",{exact:true});
  await history.click();
  const older=panel.getByRole("listitem").filter({hasText:"개막일 검토"});
  const expand=older.getByText("이전 검토 결과 사용",{exact:true});
  const first=Promise.withResolvers();
  let reads=0;
  await page.route(resultPath,r=>{
    reads++;
    if (reads===1) return first.resolve(r);
    if (reads===2) return r.fulfill({json:{...recent,id:review.id}});
    return r.continue();
  });
  await expand.click();
  const held=await first.promise;
  const cancelled=page.waitForEvent("requestfailed",{predicate:req=>req===held.request(),timeout:4000});
  await expand.click();
  await cancelled;
  await expand.click();
  const excerpt=older.getByLabel("반영할 검토 내용");
  await older.getByRole("button",{name:"다시 읽기",exact:true}).click();
  assert.equal(await excerpt.inputValue(),review.reply);
  await excerpt.fill("수정한 의견");
  await history.click();
  await history.click();
  assert.equal(await excerpt.inputValue(),"수정한 의견");
  assert.equal(reads,3);
  assert.deepEqual(pageErrors,[]);
});

test("도착한 검토의 폴더 조회가 실패하면 편집한 의견을 유지하고 저장 권한만 다시 확인한다", async t=>{
  const {page,pageErrors,projects,task,panel,button,review,previewPath}=await openReviewTask(t);
  await page.route(projects,r=>r.fulfill({status:503,json:{error:"fixture"}}),{times:1});
  await task.click();
  const excerpt=panel.getByLabel("반영할 검토 내용");
  assert.equal(await excerpt.inputValue(),review.reply);
  const retry=button("저장 권한 다시 확인");
  const hint=panel.getByText(/프로젝트 섹션에서 작업 폴더를 승인형 저장으로 연결/);
  await retry.or(hint).waitFor();
  assert.equal(await hint.count(),0,"조회 실패를 미연결로 표시하면 안 됩니다.");
  const warning=panel.getByRole("alert").filter({hasText:/저장 권한/});
  await warning.waitFor();
  assert.equal(await button("검토 결과 파일로 저장").count(),0);
  await excerpt.fill("반영할 문장만 남겼습니다.");
  await page.setViewportSize({width:568,height:320});
  await retry.scrollIntoViewIfNeeded();
  const message=await warning.boundingBox();
  const editor=await panel.locator(".review-editor").boundingBox();
  assert.ok(message.y>=editor.y && message.y+message.height<=editor.y+editor.height);
  const reads=[];
  const previews=[];
  page.on("request",req=>{
    // The owner's debounced composer estimate can finish before or during the permission checks.
    if (req.method()==="POST" && req.url()===previewPath) {
      previews.push(req.postDataJSON());
      return;
    }
    const path=new URL(req.url()).pathname;
    if (req.method()!=="GET" || path==="/api/projects" || path.includes("/review") || path==="/api/settings/collaboration")
      reads.push([req.method(),path]);
  });
  await page.route(projects,async r=>{
    const catalog=await (await r.fetch()).json();
    catalog.sections=[];
    await r.fulfill({json:catalog});
  },{times:1});
  await Promise.all([page.waitForResponse(projects),retry.click()]);
  await warning.waitFor();
  assert.equal(await button("검토 결과 파일로 저장").count(),0);
  await retry.click();
  await button("검토 결과 파일로 저장").waitFor();
  assert.equal(await excerpt.inputValue(),"반영할 문장만 남겼습니다.");
  assert.equal(await retry.count(),0);
  if (previews.length) assert.deepEqual(previews,[{message:"",summaryOnly:true}]);
  assert.deepEqual(reads,[["GET","/api/projects"],["GET","/api/projects"]]);
  assert.deepEqual(pageErrors,[]);
});

test("도착한 검토의 권한 재확인 중에는 이전 저장 권한을 쓰지 않고 읽기 전용 전환을 반영한다", {timeout:45_000}, async t=>{
  const {page,pageErrors,projects,task,panel,button,readOnly}=await openReviewTask(t);
  await task.click();
  const save=button("검토 결과 파일로 저장");
  await save.click();
  const name=panel.getByLabel("새 파일 이름");
  await name.fill("교정안.md");
  const edit=panel.getByLabel("수정안",{exact:true});
  await edit.fill("정리 중인 파일 내용");
  const focus=()=>page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await page.route(projects,r=>r.fulfill({status:503,json:{error:"fixture"}}),{times:1});
  await focus();
  const retry=button("저장 권한 다시 확인");
  await retry.waitFor();
  assert.equal(await button("변경 비교").count(),0);
  await retry.click();
  await edit.waitFor();
  assert.equal(await name.inputValue(),"교정안.md");
  assert.equal(await edit.inputValue(),"정리 중인 파일 내용");
  const held=Promise.withResolvers();
  await page.route(projects,r=>held.resolve(r),{times:1});
  await focus();
  const pending=await held.promise;
  await button("변경 비교").waitFor({state:"hidden"});
  await readOnly();
  await pending.continue();
  await panel.getByText(/읽기 전용/).waitFor();
  assert.equal(await save.count(),0);
  assert.equal(await button("변경 비교").count(),0);
  assert.equal(await retry.count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("도착한 검토의 느린 저장 권한 조회만 취소하고 좁은 화면에서 의견 편집을 이어 간다", {timeout:30_000}, async t=>{
  const {page,pageErrors,projects,task,panel,button}=await openReviewTask(t);
  await page.clock.install();
  const first=Promise.withResolvers(), next=Promise.withResolvers();
  let count=0;
  await page.route(projects,r=>(++count===1 ? first : next).resolve(r),{times:2});
  await task.click();
  const pending=await first.promise;
  const excerpt=panel.getByLabel("반영할 검토 내용");
  await excerpt.fill("편집하던 의견");
  await page.setViewportSize({width:320,height:568});
  await page.clock.fastForward(10_000);
  const retry=button("저장 권한 다시 확인");
  await retry.waitFor();
  assert.equal(await button("검토 결과 파일로 저장").count(),0);
  const cancelled=page.waitForEvent("requestfailed",r=>r===pending.request());
  await retry.press("Enter");
  await cancelled;
  const current=await next.promise;
  await excerpt.focus();
  await excerpt.evaluate(input=>input.setSelectionRange(0,4));
  await current.continue();
  await button("검토 결과 파일로 저장").waitFor();
  assert.ok(await excerpt.and(page.locator(":focus")).isVisible());
  await page.keyboard.type("OK");
  assert.equal(await excerpt.inputValue(),"OK 의견");
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.deepEqual(pageErrors,[]);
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
  await openPanelPage(page, "프로젝트 파일");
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
  await openPanelPage(page, "지식 안내도");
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
  const openTab = name => openPanelPage(page,name);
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
  await openPanelPage(page,"프로젝트 파일");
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

test("사이드바 섹션 메뉴에서 소속 섹션의 파일을 열고 초안으로 돌아온다", {timeout:60_000}, async t => {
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
  const label = page.locator(".conversation:visible .section-label").filter({hasText:"전시 / 기획 / 자료"});
  await label.waitFor();
  assert.equal(await label.evaluate(el=>el.closest("button,a")===null),true);
  const panel = page.getByRole("dialog", { name: "프로젝트 · 파일", exact: true });
  const crumb = panel.locator(".project-breadcrumb");
  const list = page.getByRole("button", {name:"전시 / 기획 / 자료 섹션 관리", exact:true});
  const choices = page.getByRole("dialog", {name:"전시 / 기획 / 자료 섹션 대화", exact:true});
  async function openSectionFiles() {
    await reachSidebar(page);
    await list.press("Enter");
    await choices.getByRole("button",{name:"섹션 파일 열기"}).press("Enter");
  }
  async function openOther() {
    const name = "도록 / 자료";
    await page.getByRole("button", {name:name + " 섹션 관리", exact:true}).click();
    await page.getByRole("dialog", {name:name + " 섹션 대화", exact:true}).getByRole("button", {name:"섹션 파일 열기"}).click();
    await crumb.getByText("도록", {exact:true}).waitFor();
    assert.equal(await crumb.getAttribute("data-section"), otherSection.id);
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 850 });
    const focusTarget = width === 1440 ? panel.getByRole("heading", {name:"프로젝트 · 파일",exact:true})
      : panel.getByRole("button", {name:"프로젝트 파일",exact:true});
    await openSectionFiles();
    await choices.waitFor({state:"hidden"});
    await panel.and(page.locator(width === 1440 ? ":not(:modal)" : ":modal")).waitFor();
    await focusTarget.and(page.locator(":focus")).waitFor();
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
      await openSectionFiles();
      await focusTarget.and(page.locator(":focus")).waitFor();
      assert.equal(await panel.evaluate(el => el.matches(":modal")), false);
      await panel.getByRole("button", { name: "전시.md", exact: true }).waitFor();
      assert.equal(await crumb.getAttribute("data-project"), owner.id);
      assert.equal(await crumb.getAttribute("data-section"), section.id);
    }
    await page.keyboard.press("Escape");
    await list.and(page.locator(":focus")).waitFor();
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
  await openSectionFiles();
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
  await label.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".conversation:visible header .section-label").count(), 0);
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
  const tasks = page.getByRole("button",{name:"이 대화 설정",exact:true});
  const choices = panel("이 대화 설정");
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
    await choices.getByRole("button",{name:"컨텍스트 제어",exact:true}).waitFor();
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
  }), "패널이 닫힌 직후 이동한 이 대화 설정 버튼에 포커스 유지");
  await page.keyboard.press("Enter");
  await choices.waitFor();
  await page.keyboard.press("Escape");
  await openPanelPage(page, "독립 검토");
  await openPanelPage(page, "프로젝트 파일");
  await panel("프로젝트 · 파일").getByRole("button",{name:panelCloseName}).click();
  await page.getByRole("button",{name:"독립 검토 바로가기",exact:true}).and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"검토 후 이어 쓸 초안");
  assert.deepEqual(submissions,[]);
  await openPanelPage(page, "독립 검토");
  await choose("둘째 지식 탐색");
  assert.equal(await page.getByRole("dialog").count(),0);
  await launcher("프로젝트 파일").click();
  await openPanelPage(page, "지식 안내도");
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
  assert.equal(await btn("인수인계 노트 바로가기").count(),0);
  await page.keyboard.press("Escape");
  await btn("설정").click(); await btn("기능·확장").click();
  await btn("작업 인수인계 노트 권한 확인하고 켜기").click();
  await btn("작업 인수인계 노트 끄기").waitFor(); await btn("설정 닫기").click();
  await launcher.click();
  await btn("인수인계 노트 바로가기").click();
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
    const tabs = page.getByRole("group",{name:/^(작업 패널 전환|작업 바로가기)$/});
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
  await btn("패널 확장").click();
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
  assert.equal(await btn("패널 확장").count(),0);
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
  await openPanelPage(page, "인수인계 노트");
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

test("작업 목록 배지 조회가 불완전하거나 멈춰도 대화는 유지하고 다음 조회로 복구한다", {timeout:30_000}, async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("배지 갱신 중에도 쓰던 초안");
  const tasks = page.getByRole("button", {name:"작업 목록", exact:true});
  const badge = tasks.locator(".task-count");
  const held = Promise.withResolvers();
  let reads = 0;
  const empty = {approvals:[], reviews:[], recoveries:[]};
  await page.clock.install();
  await page.route(base + "/api/tasks", route => {
    reads++;
    if (reads === 1) return route.fulfill({json:{reviews:[]}});
    if (reads === 2) return held.resolve(route);
    return route.fulfill({json:reads === 3 ? {...empty, prApprovalCount:2} : empty});
  });
  await page.reload();
  await badge.filter({hasText:"!"}).waitFor({timeout:3500});
  assert.match(await tasks.getAttribute("aria-description"), /작업 수/);
  assert.equal(await draft.inputValue(), "배지 갱신 중에도 쓰던 초안");
  await page.clock.fastForward(5000);
  const request = (await held.promise).request();
  const cancelled = page.waitForEvent("requestfailed", r => r === request);
  await page.clock.fastForward(10_000);
  await cancelled;
  assert.equal(reads, 2);
  await page.clock.fastForward(5000);
  await badge.filter({hasText:/^2$/}).waitFor();
  assert.equal(await tasks.getAttribute("aria-description"), "처리할 작업 2건");
  await page.clock.fastForward(5000);
  await badge.waitFor({state:"detached"});
  assert.ok(await tasks.isEnabled());
  assert.equal(await draft.inputValue(), "배지 갱신 중에도 쓰던 초안");
  assert.deepEqual(pageErrors, []);
});

test("작업 목록의 잘못된 항목과 조회 실패는 승인 동작 없이 목록만 다시 읽는다", {timeout:30_000}, async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  const list = page.getByRole("dialog", {name:"작업 목록"});
  const retry = list.getByRole("button", {name:"작업 목록 다시 읽기"});
  const empty = {approvals:[], reviews:[], recoveries:[], media:[], prReviews:[]};
  const bad = [null, {approvals:[null]}, {recoveries:[{}]}, {reviews:[{id:"missing"}]},
    {media:[{kind:"unknown"}]}, {prReviews:[{}]}, {prApprovalCount:-1}, {workflowResults:[null]}];
  const changes = [];
  let reads = 0;
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 2000));
  page.on("request", req => { if (req.method() !== "GET") changes.push(req.method()); });
  await page.route(base + "/api/tasks?include=media", route => {
    const error = bad[reads++];
    if (error === null) return route.fulfill({status:503});
    if (error) return route.fulfill({json:{...empty, ...error}});
    return route.continue();
  });
  await page.getByRole("button", {name:"작업 목록", exact:true}).click();
  for (const [i] of bad.entries()) {
    await list.getByRole("alert").filter({hasText:"작업 목록"}).waitFor({timeout:3500});
    assert.equal(await list.getByRole("list").count(), 0);
    assert.equal(reads, i + 1);
    await Promise.all([page.waitForResponse(base + "/api/tasks?include=media"), retry.press("Enter")]);
  }
  await list.getByText("승인 대기 중인 작업이 없습니다.").waitFor();
  assert.ok(await list.getByRole("heading", {name:"승인 대기"}).and(page.locator(":focus")).isVisible());
  assert.equal(reads, bad.length + 1);
  assert.deepEqual(changes, []);
  assert.deepEqual(pageErrors, []);
});

test("작업 목록 갱신 실패 시 이전 승인 항목을 내리고 다음 자동 조회에서 최신 목록을 표시한다", {timeout:30_000}, async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  const list = page.getByRole("dialog", {name:"작업 목록"});
  const approval = {runId:crypto.randomUUID(), stepId:"check", index:0, stepCount:1, title:"이전 승인",
    workflowPath:"/api/settings/plugins/user-example/workflow/" + crypto.randomUUID()};
  const empty = {approvals:[], reviews:[], recoveries:[], media:[], prReviews:[]};
  const changes = [];
  let reads = 0;
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 2000));
  page.on("request", req => { if (req.method() !== "GET") changes.push(req.method()); });
  await page.route(base + "/api/tasks?include=media", route => {
    reads++;
    if (reads === 1) return route.fulfill({json:{...empty, approvals:[approval]}});
    if (reads === 2) return route.fulfill({json:{...empty, approvals:[{...approval, index:1}]}});
    return route.continue();
  });
  await page.getByRole("button", {name:"작업 목록", exact:true}).click();
  const old = list.getByRole("button", {name:/이전 승인/});
  await old.waitFor();
  await page.clock.fastForward(2000);
  await list.getByRole("alert").waitFor();
  assert.equal(await old.count(), 0);
  await page.clock.fastForward(2000);
  await list.getByText("승인 대기 중인 작업이 없습니다.").waitFor();
  assert.equal(await old.count(), 0);
  assert.equal(reads, 3);
  assert.deepEqual(changes, []);
  assert.deepEqual(pageErrors, []);
});

test("작업 목록이 지연되면 좁은 창에서 다시 읽거나 기다리고 닫을 때 조회를 취소한다", {timeout:30_000}, async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("목록을 닫고 이어 쓸 초안");
  await page.setViewportSize({width:320, height:568});
  await openSidebar(page);
  await page.clock.install();
  const requests = Array.from({length:3}, () => Promise.withResolvers());
  let reads = 0;
  await page.route(base + "/api/tasks?include=media", route => requests[reads++].resolve(route));
  await page.getByRole("button", {name:"작업 목록", exact:true}).click();
  const list = page.getByRole("dialog", {name:"작업 목록"});
  const retry = list.getByRole("button", {name:"작업 목록 다시 읽기"});
  const first = await requests[0].promise;
  await page.clock.fastForward(10_000);
  await retry.waitFor({timeout:3500});
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  const cancelled = page.waitForEvent("requestfailed", r => r === first.request());
  await retry.press("Enter");
  await cancelled;
  const second = await requests[1].promise;
  await retry.press("Enter");
  await page.clock.fastForward(10_000);
  await list.getByRole("status").filter({hasText:"늦어"}).waitFor();
  assert.equal(reads, 2);
  await second.continue();
  await list.getByText("복구할 단계가 없습니다.").waitFor();
  await page.clock.fastForward(2000);
  const third = await requests[2].promise;
  const closed = page.waitForEvent("requestfailed", r => r === third.request());
  await list.getByRole("button", {name:"작업 목록 닫기"}).click();
  await closed;
  await closeSidebar(page);
  assert.equal(await draft.inputValue(), "목록을 닫고 이어 쓸 초안");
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
  await t.waitFor(async () => assert.equal((await items())[0]?.stepId, "final"));
  await button("이 실행 기록 확인").click({timeout:4000});
  const history = list.getByRole("region", {name:"실행 상세"});
  await history.getByText("2단계 · review · 완료", {exact:true}).waitFor();
  await history.getByRole("heading", {name:/전송 승인 대기 · 3 \/ 3단계/}).waitFor();
  await history.getByText("확인하던 2단계는 완료됐습니다. 아래는 3단계의 기록입니다.").waitFor({timeout:4000});
  assert.match(await history.locator("pre").innerText(), /^최종 확인/);
  assert.equal(await list.getByRole("button", {name:"이 문구로 한 번 호출"}).count(), 0);
  assert.deepEqual(sent, []);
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
  assert.equal((await api("POST",path+"/invoke",{...approval,input:"미리보기에 없는 문구"})).status(),400);
  assert.deepEqual(calls,[]);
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
  await button("설정").click();
  assert.equal(await button("확장 관리").getAttribute("aria-pressed"),"true");
  assert.equal(await region.count(),0);
  await button("사용자 · 문구 검토 순서").click();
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
  const attempt = async id => (await (await api("GET",path+"/history/"+id)).json()).trace;
  const resumed = (await (await api("GET",path)).json()).run.id;
  const originalTrace = await attempt(failed.id), retryTrace = await attempt(resumed);
  assert.equal(retryTrace.taskId,failed.id);
  assert.deepEqual(originalTrace.calls.map(c => [c.stepId,c.status]),[["review","completed"],["final","failed"]]);
  assert.deepEqual(retryTrace.calls.map(c => [c.stepId,c.status]),[["final","completed"]]);
  const allCalls = [...(await attempt(run.id)).calls,...(await attempt(stopped)).calls,...originalTrace.calls,...retryTrace.calls];
  assert.equal(new Set(allCalls.map(c => c.logId)).size,6);
  for (const call of allCalls) assert.equal(logs.find(log => log.id === call.logId)?.status,call.status);
  assert.doesNotMatch(JSON.stringify([allCalls,await (await api("GET",path+"/history")).json()]),/내 문구|검토 결과|fixture-only|다시 확인/);
  await button("실행 이력 열기").click();
  await page.getByLabel("저장된 실행").selectOption(resumed);
  const trace = page.getByRole("region",{name:"승인과 모델 호출"});
  await trace.getByText("3단계 · final · 완료").waitFor();
  const finalLog = logs.find(log=>log.id===retryTrace.calls[0].logId);
  await page.route(base+"/api/call-logs/"+finalLog.id,route=>route.fulfill({
    json:{...finalLog,kind:"workspace",body:"PRIVATE_WORKSPACE"},
  }),{times:1});
  await trace.getByText("final 호출 로그").click();
  const retryLog = trace.getByRole("button",{name:"호출 상세 다시 불러오기"});
  await retryLog.waitFor();
  assert.doesNotMatch(await trace.textContent(),/PRIVATE_WORKSPACE/);
  await retryLog.click();
  await trace.getByText(new RegExp(retryTrace.calls[0].logId)).waitFor();
  await button("이전 시도 보기").click();
  await trace.getByText("3단계 · final · 실패").waitFor();
  assert.equal(await trace.getByRole("region",{name:"호출 상세"}).count(),0);
  await trace.getByText("final 호출 로그").click();
  await trace.getByText(new RegExp(originalTrace.calls[1].logId)).waitFor();
  await button("다음 시도 보기").click();
  await trace.getByText("3단계 · final · 완료").waitFor();
  await button("실행 이력 닫기").click();
  assert.equal(calls.length,6);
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
  await detail.getByText("final 호출 로그").click();
  await detail.getByText(/실패 · HTTP 503/).waitFor();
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

async function pausedTask(t, narrow = false) {
  const {page, pageErrors, base, token, stop, start} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer " + token};
  async function api(method, path, data) {
    const response = await page.request.fetch(base + path, {method, headers, data});
    assert.ok(response.ok(), String(response.status()));
    return response.json();
  }
  const source = await readFile(resolve("examples/extensions/review-workflow.ags.json"), "utf8");
  const {id} = JSON.parse(source);
  const {digest} = await api("POST", "/api/settings/plugins/preview", {source});
  await api("POST", "/api/settings/plugins", {source, digest, reviewed:true});
  const catalog = await api("PUT", "/api/settings/extensions/" + id, {enabled:true, approved:true, digest});
  const path = catalog.find(row => row.id === id).workflowPath;
  const run = await api("POST", path + "/start", {approved:true, input:"검토할 초안", target:{provider:"mock", model:""}});
  await stop();
  await start(Number(new URL(base).port));
  const [item] = (await api("GET", "/api/tasks")).recoveries;
  assert.deepEqual([item.runId, item.status], [run.id, "paused"]);
  const history = item.workflowPath + "/history/" + run.id;
  const saved = await api("GET", history);
  await page.reload();
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("작업 목록을 닫고 이어 쓸 초안");
  if (narrow) {
    await page.setViewportSize({width:320, height:568});
    await openSidebar(page);
  }
  await page.getByRole("button", {name:"작업 목록", exact:true}).click();
  const list = page.getByRole("dialog", {name:"작업 목록"});
  const task = list.getByRole("list", {name:"복구할 단계"}).getByRole("button", {name:/승인 전 서버 종료/});
  await task.waitFor();
  const calls = [];
  page.on("request", req => {
    if (req.url().startsWith(base + item.workflowPath)) calls.push([req.method(), req.url().slice(base.length + item.workflowPath.length)]);
  });
  return {page, pageErrors, draft, list, task, saved, calls, history:base + history, path:base + item.workflowPath,
    tasks:expanded => api("GET", expanded ? "/api/tasks?include=media" : "/api/tasks"),
    restart:async () => { await stop(); await start(Number(new URL(base).port)); await page.reload(); },
    readRun:id => api("GET", item.workflowPath + "/history/" + id),
    startRun:input => api("POST", item.workflowPath + "/start", {approved:true, input, target:{provider:"mock", model:""}}),
    detail:list.getByRole("region", {name:"실행 상세"}),
    retry:list.getByRole("button", {name:"저장된 단계 다시 읽기"}),
    restore:list.getByRole("button", {name:"이 단계의 승인 화면 복원"})};
}

test("복구할 단계가 다른 실행이거나 불완전하면 문구와 복원 버튼을 숨기고 선택한 기록만 다시 읽는다", {timeout:30_000}, async t => {
  const {page, pageErrors, list, task, saved, history, calls, detail, retry, restore} = await pausedTask(t);
  const {run} = saved;
  const invalid = [
    {run:{...run, id:crypto.randomUUID(), text:"다른 작업의 문구"}}, {run:{...run, index:0}},
    {run:{...run, status:"failed"}}, {run:{...run, text:null}}, {run:{...run, target:null}},
    {run:{...run, destination:{}}}, {canRestore:"false"}, {trace:{taskId:run.id, calls:[null]}},
    {trace:{taskId:run.id, calls:[{index:run.index, stepId:"review", approvedAt:Date.now(), status:"awaiting"}]}}, null,
  ];
  let reads = 0;
  await page.route(history, route => {
    const change = invalid[reads++];
    return change ? route.fulfill({json:{...saved, ...change}}) : route.fulfill({status:503});
  }, {times:invalid.length});
  await task.click();
  for (const [i] of invalid.entries()) {
    await retry.or(detail).waitFor({timeout:4000});
    assert.equal(await detail.count(), 0, "잘못된 실행 상세 " + i);
    assert.equal(await restore.count(), 0);
    await list.getByRole("alert").filter({hasText:"저장된 단계"}).waitFor();
    await Promise.all([page.waitForResponse(history), retry.press("Enter")]);
  }
  await restore.waitFor();
  assert.equal(await detail.locator("pre").textContent(), run.text);
  assert.ok(await detail.getByRole("heading", {name:/승인 전 서버 종료/}).and(page.locator(":focus")).isVisible());
  assert.deepEqual(calls, Array(invalid.length + 1).fill(["GET", "/history/" + run.id]));
  await restore.click();
  await list.getByRole("button", {name:"이 문구로 한 번 호출"}).waitFor();
  assert.equal(await list.locator("pre").textContent(), run.text);
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"]]);
  assert.deepEqual(pageErrors, []);
});

test("복구할 단계 조회가 늦으면 좁은 창에서 기다리거나 다시 읽고 목록 복귀 시 취소한다", {timeout:30_000}, async t => {
  const {page, pageErrors, list, task, draft, history, saved, calls, retry, detail} = await pausedTask(t, true);
  const held = Array.from({length:3}, () => Promise.withResolvers());
  let reads = 0;
  await page.clock.install();
  await page.route(history, route => held[reads++].resolve(route));
  await task.click();
  const first = await held[0].promise;
  await page.clock.fastForward(10_000);
  await retry.waitFor({timeout:4000});
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  const cancelled = page.waitForEvent("requestfailed", r => r === first.request());
  await retry.press("Enter");
  await cancelled;
  const second = await held[1].promise;
  await retry.press("Enter");
  await page.clock.fastForward(10_000);
  await list.getByRole("status").filter({hasText:"늦어"}).waitFor();
  const back = list.getByRole("button", {name:"작업 목록으로"});
  await back.focus();
  await second.continue();
  assert.equal(await detail.locator("pre").textContent(), saved.run.text);
  assert.ok(await back.and(page.locator(":focus")).isVisible());
  await back.click();
  await task.click();
  const third = await held[2].promise;
  const returning = page.waitForEvent("requestfailed", r => r === third.request());
  await back.click();
  await returning;
  await task.waitFor();
  await list.getByRole("button", {name:"작업 목록 닫기"}).click();
  await closeSidebar(page);
  assert.equal(await draft.inputValue(), "작업 목록을 닫고 이어 쓸 초안");
  assert.deepEqual(calls, Array(3).fill(["GET", "/history/" + saved.run.id]));
  assert.deepEqual(pageErrors, []);
});

test("복구할 단계의 복원 응답이 맞지 않으면 저장 기록만 확인하고 복원이나 호출을 반복하지 않는다", {timeout:30_000}, async t => {
  const {page, pageErrors, task, path, list, saved, calls, restore, detail} = await pausedTask(t);
  await page.route(path + "/restore", async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.fulfill({json:{...await response.json(), text:"일치하지 않는 문구"}});
  });
  await task.click();
  await restore.click();
  await detail.getByText(/더 이상 복원할 수 없습니다/).waitFor({timeout:4000});
  await list.getByRole("alert").filter({hasText:"복원 결과를 확인하지 못했습니다"}).waitFor();
  assert.equal(await restore.count(), 0);
  assert.equal(await list.getByRole("button", {name:"이 문구로 한 번 호출"}).count(), 0);
  assert.deepEqual(calls, [["GET", "/history/" + saved.run.id], ["POST", "/restore"], ["GET", "/history/" + saved.run.id]]);
  await list.getByRole("button", {name:"작업 목록으로"}).click();
  await list.getByRole("button", {name:/문구 검토 순서.*review/}).click();
  await list.getByRole("button", {name:"이 문구로 한 번 호출"}).waitFor();
  assert.equal(await list.locator("pre").textContent(), saved.run.text);
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"]]);
  assert.deepEqual(pageErrors, []);
});

test("복구할 단계의 승인 화면 복원이 거절되면 거절 사유를 유지하고 기록만 다시 조회한다", {timeout:30_000}, async t => {
  const {page, pageErrors, task, path, list, history, retry, saved, calls, restore, detail} = await pausedTask(t);
  const {run, canRestore} = saved;
  let reads = 0;
  await page.route(history, route => ++reads === 2 ? route.fulfill({status:503}) :
    route.fulfill({json:{run, canRestore}}));
  await page.route(path + "/restore", route => route.fulfill({status:409, json:{error:"workspace_model_changed"}}));
  await task.click();
  await restore.click();
  const reason = list.getByRole("alert").filter({hasText:"모델 등록 또는 연결이 변경"});
  await reason.waitFor();
  await list.getByRole("alert").filter({hasText:"저장된 단계"}).waitFor();
  assert.equal(await restore.count(), 0);
  await retry.click();
  await restore.waitFor();
  assert.ok(await reason.isVisible());
  assert.equal(await detail.locator("pre").textContent(), run.text);
  assert.equal(await detail.getByRole("region", {name:"승인과 모델 호출"}).count(), 0);
  assert.equal(reads, 3);
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"]]);
  assert.deepEqual(pageErrors, []);
});

test("승인 단계의 문구·모델·목적지가 복원한 내용과 다르면 다시 확인하기 전에는 호출할 수 없다", {timeout:30_000}, async t => {
  const {page, pageErrors, task, path, list, saved, calls, restore} = await pausedTask(t);
  const invoke = list.getByRole("button", {name:"이 문구로 한 번 호출"});
  const retry = list.getByRole("button", {name:"승인 단계 다시 확인"});
  const invalid = [
    {text:"다른 문구"}, {target:{provider:"openai", model:"other"}}, {destination:"다른 목적지"},
    {target:null}, {text:{}}, null,
  ];
  let reads = 0;
  await page.route(path, async route => {
    const data = await (await route.fetch()).json();
    const change = invalid[reads++];
    if (change) Object.assign(data.run, change);
    else data.models = [];
    await route.fulfill({json:data});
  }, {times:invalid.length});
  await task.click();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  await restore.click();
  for (const [i] of invalid.entries()) {
    await invoke.or(list.getByRole("alert")).waitFor({timeout:4000});
    assert.equal(await invoke.count(), 0, "확인되지 않은 승인 단계 " + i);
    assert.equal(await list.locator("pre").count(), 0);
    await Promise.all([page.waitForResponse(path), retry.press("Enter")]);
  }
  await invoke.waitFor();
  assert.equal(await list.locator("pre").textContent(), saved.run.text);
  assert.equal(await page.locator(":focus").textContent(), "이번에 보낼 문구");
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"]]);
  await invoke.click();
  await list.getByRole("heading", {name:"승인 대기", exact:true}).waitFor();
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"], ["POST", "/invoke"]]);
  assert.deepEqual(pageErrors, []);
});

test("승인 단계 갱신이 늦으면 이전 문구를 숨기고 다시 확인하거나 목록으로 돌아갈 때 조회를 취소한다", {timeout:30_000}, async t => {
  const {page, pageErrors, draft, task, path, list, saved, calls, restore} = await pausedTask(t, true);
  const invoke = list.getByRole("button", {name:"이 문구로 한 번 호출"});
  const retry = list.getByRole("button", {name:"승인 단계 다시 확인"});
  await task.click();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  await restore.click();
  await invoke.waitFor();
  const held = Array.from({length:3}, () => Promise.withResolvers());
  let reads = 0;
  await page.route(path, route => held[reads++].resolve(route));
  await page.clock.fastForward(600);
  const first = await held[0].promise;
  await page.clock.fastForward(10_000);
  assert.equal(await invoke.count(), 0);
  assert.equal(await list.locator("pre").count(), 0);
  await list.getByRole("status").filter({hasText:"늦어"}).waitFor();
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  const cancelled = page.waitForEvent("requestfailed", r => r === first.request());
  await retry.press("Enter");
  await cancelled;
  const second = await held[1].promise;
  await retry.press("Enter");
  const back = list.getByRole("button", {name:"작업 목록으로"});
  await back.focus();
  await second.continue();
  await invoke.waitFor();
  assert.equal(await list.locator("pre").textContent(), saved.run.text);
  assert.ok(await back.and(page.locator(":focus")).isVisible());
  await page.clock.fastForward(600);
  const third = await held[2].promise;
  const returning = page.waitForEvent("requestfailed", r => r === third.request());
  await back.click();
  await returning;
  await list.getByRole("button", {name:"작업 목록 닫기"}).click();
  await closeSidebar(page);
  assert.equal(await draft.inputValue(), "작업 목록을 닫고 이어 쓸 초안");
  assert.equal(reads, 3);
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"]]);
  assert.deepEqual(pageErrors, []);
});

test("승인 단계로 바로 들어가면 저장된 문구와 대조하고 호출 거절 후에는 조회만 다시 한다", {timeout:30_000}, async t => {
  const {page, pageErrors, task, path, list, saved, calls, restore} = await pausedTask(t);
  const invoke = list.getByRole("button", {name:"이 문구로 한 번 호출"});
  const retry = list.getByRole("button", {name:"승인 단계 다시 확인"});
  await task.click();
  await restore.click();
  await invoke.waitFor();
  await list.getByRole("button", {name:"작업 목록으로"}).click();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  await page.route(path + "/history/*", async route => {
    const data = await (await route.fetch()).json();
    await route.fulfill({json:{...data, run:{...data.run, text:"다른 저장 기록"}}});
  }, {times:1});
  await list.getByRole("button", {name:/문구 검토 순서.*review/}).click();
  await invoke.or(retry).waitFor({timeout:4000});
  assert.equal(await invoke.count(), 0);
  assert.equal(await list.locator("pre").count(), 0);
  await retry.click();
  await invoke.waitFor();
  await page.route(path + "/invoke", route => route.fulfill({status:409, json:{error:"workspace_model_changed"}}));
  await page.route(path, route => route.fulfill({status:503}), {times:1});
  await invoke.click();
  const reason = list.getByRole("alert").filter({hasText:"모델 등록 또는 연결이 변경"});
  await reason.waitFor();
  await retry.waitFor();
  assert.equal(await invoke.count(), 0);
  await retry.click();
  await invoke.waitFor();
  assert.ok(await reason.isVisible());
  assert.equal(await list.locator("pre").textContent(), saved.run.text);
  await list.getByRole("button", {name:"이 실행 기록 확인"}).click();
  await list.getByText(/이 단계의 승인 기록이 없습니다/).waitFor();
  assert.ok(await reason.isVisible());
  assert.equal(await invoke.count(), 0);
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"], ["POST", "/invoke"]]);
  assert.deepEqual(pageErrors, []);
});

async function approvedTask(t, narrow = false) {
  const context = await pausedTask(t, narrow);
  const {page, path, task, list, restore, readRun, calls} = context;
  const invoke = list.getByRole("button", {name:"이 문구로 한 번 호출"});
  const recent = list.getByRole("region", {name:"방금 승인한 단계"});
  const open = recent.getByRole("button", {name:"이 실행 기록 확인"});
  const back = list.getByRole("button", {name:"작업 목록으로"});
  await task.click();
  await restore.click();
  const [request] = await Promise.all([page.waitForRequest(path + "/invoke"), invoke.click()]);
  const id = request.postDataJSON().run;
  await list.getByText("승인 대기 중인 작업이 없습니다.").waitFor();
  await open.waitFor({timeout:4000});
  await t.waitFor(async () => assert.equal((await readRun(id)).run.status, "completed"));
  assert.equal(calls.filter(([,suffix]) => suffix === "/history/" + id).length, 0);
  return {...context, invoke, recent, open, back, id};
}

test("방금 승인한 단계에서 복원한 시도의 결과를 읽고 목록을 닫으면 바로가기와 배지가 남지 않는다", {timeout:35_000}, async t => {
  const {page, pageErrors, draft, list, calls, detail, invoke, restore, recent, open, back, id, saved} = await approvedTask(t, true);
  assert.notEqual(id, saved.run.id);
  const title = list.getByRole("heading", {name:"문구 검토 순서", exact:true});
  assert.equal(await title.count(), 0);
  assert.match(await recent.innerText(), /문구 검토 순서/);
  assert.match(await recent.innerText(), /2단계.*review/);
  assert.equal(await list.locator("pre").count(), 0);
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.ok(await open.and(page.locator(":focus")).isVisible());
  assert.ok(await open.evaluate(el => el.getBoundingClientRect().height >= 44));
  const start = calls.length;
  await open.press("Enter");
  await detail.getByRole("heading", {name:"저장된 결과"}).waitFor();
  assert.equal(await title.count(), 1);
  const refresh = list.getByRole("button", {name:"실행 기록 다시 읽기"});
  assert.equal((await back.boundingBox()).width, (await refresh.boundingBox()).width);
  assert.match(await detail.locator("pre").innerText(), /검토할 초안/);
  assert.equal(await invoke.count(), 0);
  assert.equal(await restore.count(), 0);
  await back.click();
  await list.getByText("승인 대기 중인 작업이 없습니다.").waitFor();
  assert.equal(await title.count(), 0);
  assert.ok(await open.and(page.locator(":focus")).isVisible());
  assert.deepEqual(calls.slice(start), [["GET", "/history/" + id]]);
  await list.getByRole("button", {name:"작업 목록 닫기"}).click();
  const tasks = page.getByRole("button", {name:"작업 목록", exact:true});
  await tasks.locator(".task-count").waitFor({state:"detached"});
  await tasks.click();
  await list.getByText("승인 대기 중인 작업이 없습니다.").waitFor();
  assert.equal(await recent.count(), 0);
  await list.getByRole("button", {name:"작업 목록 닫기"}).click();
  await closeSidebar(page);
  assert.equal(await draft.inputValue(), "작업 목록을 닫고 이어 쓸 초안");
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"], ["POST", "/invoke"]]);
  assert.deepEqual(pageErrors, []);
});

test("방금 승인한 단계는 같은 절차에 새 실행이 있어도 원래 결과를 열고 새 승인이 성공할 때만 교체된다", {timeout:35_000}, async t => {
  const {pageErrors, list, calls, detail, invoke, recent, open, back, id, startRun, readRun} = await approvedTask(t);
  const second = await startRun("다음 문서 검토");
  const pending = list.getByRole("listitem").getByRole("button", {name:/문구 검토 순서.*review/});
  await pending.waitFor();
  await open.click();
  assert.match(await detail.locator("pre").innerText(), /검토할 초안/);
  assert.deepEqual(calls.at(-1), ["GET", "/history/" + id]);
  await back.click();
  await pending.click();
  await invoke.click();
  await list.getByText("승인 대기 중인 작업이 없습니다.").waitFor();
  await t.waitFor(async () => assert.equal((await readRun(second.id)).run.status, "completed"));
  assert.equal(await recent.count(), 1);
  await open.click();
  assert.match(await detail.locator("pre").innerText(), /다음 문서 검토/);
  assert.deepEqual(calls.at(-1), ["GET", "/history/" + second.id]);
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"], ["POST", "/invoke"], ["POST", "/invoke"]]);
  assert.deepEqual(pageErrors, []);
});

test("방금 승인한 단계의 결과를 보는 중에 다른 호출의 접수 응답이 늦게 와도 화면을 바꾸지 않는다", {timeout:35_000}, async t => {
  const {page, pageErrors, list, path, calls, invoke, detail, open, back, startRun, id} = await approvedTask(t);
  await startRun("나중에 승인한 문구");
  await list.getByRole("listitem").getByRole("button", {name:/문구 검토 순서.*review/}).click();
  const held = Promise.withResolvers();
  await page.route(path + "/invoke", async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    held.resolve({route,response});
  }, {times:1});
  await invoke.click();
  const {route,response} = await held.promise;
  await back.click();
  await open.click();
  assert.match(await detail.locator("pre").innerText(), /검토할 초안/);
  const received = page.waitForEvent("requestfinished", request => request === route.request());
  await route.fulfill({response});
  await received;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await detail.isVisible());
  await back.click();
  await open.click();
  assert.match(await detail.locator("pre").innerText(), /검토할 초안/);
  assert.deepEqual(calls.at(-1), ["GET", "/history/" + id]);
  assert.equal(calls.filter(([,suffix]) => suffix === "/invoke").length, 2);
  assert.deepEqual(pageErrors, []);
});

test("방금 승인한 단계는 승인 누락 기록을 거부하고 재조회 중 목록으로 돌아가면 조회만 취소한다", {timeout:35_000}, async t => {
  const {page, pageErrors, list, calls, path, detail, invoke, open, back, id, saved} = await approvedTask(t);
  const record = path + "/history/" + id;
  const held = Promise.withResolvers();
  await page.route(record, route => held.resolve(route), {times:1});
  await page.route(record, route => route.fulfill({json:{
    run:{...saved.run, id, status:"awaiting"}, canRestore:false, trace:{taskId:saved.run.id, calls:[]},
  }}), {times:1});
  const start = calls.length;
  await open.click();
  await list.getByRole("alert").filter({hasText:"실행 기록을 확인하지 못했습니다"}).waitFor({timeout:4000});
  assert.equal(await detail.count(), 0);
  assert.equal(await invoke.count(), 0);
  await list.getByRole("button", {name:"실행 기록 다시 읽기"}).click();
  const pending = await held.promise;
  const cancelled = page.waitForEvent("requestfailed", request => request === pending.request());
  await back.click();
  await cancelled;
  await open.click();
  await detail.getByRole("heading", {name:"저장된 결과"}).waitFor();
  assert.deepEqual(calls.slice(start), Array(3).fill(["GET", "/history/" + id]));
  assert.deepEqual(pageErrors, []);
});

async function reopenResults(t, narrow=false) {
  const context = await approvedTask(t,narrow);
  const {page,list,open,recent} = context;
  const toggle = list.getByRole("button", {name:/최근 완료한 순차 처리/});
  const results = list.getByRole("list", {name:"최근 완료한 순차 처리"});
  const tasks = page.getByRole("button", {name:"작업 목록", exact:true});
  const close = list.getByRole("button", {name:"작업 목록 닫기"});
  await open.click();
  await context.detail.getByRole("heading",{name:"저장된 결과"}).waitFor();
  await context.back.click();
  await list.getByText("승인 대기 중인 작업이 없습니다.").waitFor();
  assert.equal(await toggle.count(),0, "방금 승인한 단계와 중복되면 안 됨");
  await close.click();
  await tasks.click();
  await toggle.waitFor({timeout:4000});
  assert.equal(await recent.count(),0);
  assert.equal(await toggle.getAttribute("aria-expanded"),"false");
  assert.equal(await results.count(),0);
  return {...context,toggle,results,close,tasksButton:tasks};
}

async function workflowClipboard(page,denyFirst=false) {
  await page.evaluate(deny => {
    const writes = [];
    Object.defineProperty(navigator.clipboard,"writeText",{value:async text => {
      writes.push(text);
      if (deny && writes.length===1) throw new DOMException("Denied","NotAllowedError");
    }});
    window.workflowWrites = writes;
  },denyFirst);
  return () => page.evaluate(() => window.workflowWrites);
}

test("순차 처리 결과 복사는 좁은 작업 목록에서 거절 후 재시도해도 본문만 전달하고 초안을 유지한다", {timeout:35_000}, async t => {
  const {page,pageErrors,list,detail,draft,results,toggle,close,calls,id,readRun} = await reopenResults(t,true);
  const writes = await workflowClipboard(page,true);
  const expected = (await readRun(id)).run.text;
  const start = calls.length;
  await toggle.click();
  await results.getByRole("button").click();
  await detail.getByRole("heading",{name:"저장된 결과"}).waitFor();
  const copy = detail.getByRole("button",{name:"결과 복사",exact:true});
  await copy.waitFor({timeout:3000});
  assert.equal(await detail.locator("pre").textContent(),expected);
  assert.deepEqual(await writes(),[]);
  assert.ok(await copy.evaluate(el=>el.getBoundingClientRect().height>=44));
  await copy.press("Enter");
  await detail.getByText(/텍스트를 선택해 직접 복사/).waitFor();
  assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.deepEqual(await writes(),[expected]);
  await copy.click();
  await detail.getByText("복사했습니다.",{exact:true}).waitFor();
  assert.deepEqual(await writes(),[expected,expected]);
  assert.deepEqual(calls.slice(start),[["GET","/history/"+id]]);
  await close.click();
  await closeSidebar(page);
  assert.equal(await draft.inputValue(),"작업 목록을 닫고 이어 쓸 초안");
  assert.deepEqual(pageErrors,[]);
});

test("순차 처리 결과 복사는 설정의 현재 결과와 저장된 시도를 구분하고 승인 전 문구는 제외한다", {timeout:35_000}, async t => {
  const {page,pageErrors,list,calls,id,readRun,startRun,saved} = await approvedTask(t);
  const button = name => page.getByRole("button",{name,exact:true});
  await list.getByRole("button",{name:"작업 목록 닫기"}).click();
  const next = await startRun("**교정**\n\n두 번째 결과 · <참조>");
  const writes = await workflowClipboard(page);
  await button("설정").click();
  await button("사용자 · 문구 검토 순서").click();
  const current = page.getByRole("region",{name:"실행 상태"});
  const history = page.getByRole("region",{name:"실행 상세"});
  const copy = region => region.getByRole("button",{name:"결과 복사",exact:true});
  await current.getByText("이번에 보낼 문구").waitFor();
  assert.equal(await copy(current).count(),0);
  await button("이 문구로 한 번 호출").click();
  await current.getByText("처리 결과",{exact:true}).waitFor();
  await button("실행 이력 열기").click();
  const select = page.getByLabel("저장된 실행");
  await select.selectOption(id);
  await history.getByText("저장된 결과",{exact:true}).waitFor();
  const previous = (await readRun(id)).run.text;
  const latest = (await readRun(next.id)).run.text;
  assert.notEqual(previous,latest);
  assert.deepEqual(await writes(),[]);
  const start = calls.length;
  for (const region of [current,history]) {
    await copy(region).click({timeout:3000});
    await region.getByText("복사했습니다.",{exact:true}).waitFor();
  }
  assert.deepEqual(await writes(),[latest,previous]);
  assert.deepEqual(calls.slice(start),[]);
  await select.selectOption(saved.run.id);
  await history.getByText("단계 문구",{exact:true}).waitFor();
  assert.equal(await copy(history).count(),0);
  assert.equal(await history.getByText("복사했습니다.",{exact:true}).count(),0);
  assert.deepEqual(pageErrors,[]);
});

async function openWorkflowSettings(t) {
  const context = await approvedTask(t);
  const {page,list,path,calls} = context;
  await list.getByRole("button",{name:"작업 목록 닫기"}).click();
  await page.getByRole("button",{name:"설정",exact:true}).click();
  await page.getByRole("button",{name:"사용자 · 문구 검토 순서"}).click();
  await page.getByRole("region",{name:"실행 상태"}).getByText("처리 결과").waitFor();
  const panel = page.getByRole("region",{name:"실행 이력"});
  const button = name => panel.getByRole("button",{name,exact:true});
  const start = calls.length;
  return {...context, panel, button, records:path+"/history", select:panel.getByLabel("저장된 실행"),
    savedDetail:panel.getByRole("region",{name:"실행 상세"}), traffic:()=>calls.slice(start).filter(([,suffix])=>suffix)};
}

test("설정 실행 이력은 실패하거나 잘못된 목록을 다시 읽고 같은 작업의 시도 번호를 구분한다", {timeout:35_000}, async t => {
  const {page,pageErrors,panel,button,records,select,traffic,id,saved} = await openWorkflowSettings(t);
  let reads = 0;
  await page.route(records,async route=>{
    if (++reads===1) return route.fulfill({status:503});
    const [row] = await (await route.fetch()).json();
    await route.fulfill({json:reads===2 ? [row,row] : [{...row,id:"../other"}]});
  },{times:3});
  await button("실행 이력 열기").click();
  for (let i=0;i<3;i++) {
    await panel.getByRole("alert").filter({hasText:"실행 이력"}).waitFor({timeout:3500});
    assert.equal(await select.count(),0);
    assert.equal(await panel.getByText("저장된 실행이 없습니다.").count(),0);
    await Promise.all([page.waitForResponse(records),button("실행 이력 다시 읽기").press("Enter")]);
  }
  await select.and(page.locator(":focus")).waitFor({timeout:3500});
  for (const runId of [id,saved.run.id]) {
    const title = await select.locator('option[value="'+runId+'"]').textContent();
    assert.ok(title.includes("시도 "+runId.slice(0,8)));
    assert.ok(title.includes("작업 "+saved.run.id.slice(0,8)));
  }
  assert.deepEqual(traffic(),Array(4).fill(["GET","/history"]));
  assert.deepEqual(pageErrors,[]);
});

test("설정 실행 이력은 상세가 선택한 시도와 다르면 복사와 복원을 막고 해당 시도만 다시 읽는다", {timeout:35_000}, async t => {
  const {page,pageErrors,panel,button,records,select,traffic,id,readRun,saved,savedDetail} = await openWorkflowSettings(t);
  const {run,trace} = await readRun(id);
  const invalid = [
    {run:saved.run}, {run:{...run,index:1}}, {run:{...run,status:"failed"}}, {canRestore:true},
    {trace:{...trace,taskId:id}}, {trace:undefined}, {trace:{...trace,calls:[]}},
    {trace:{...trace,calls:[{...trace.calls[0],stepId:"other"}]}},
  ];
  const endpoint = records+"/"+id;
  await page.route(endpoint,route=>route.fulfill({json:{run,trace,canRestore:false,...invalid.shift()}}),{times:invalid.length});
  const count = invalid.length;
  const input = page.getByLabel("실행 입력");
  await input.fill("다음 작업 초안");
  await button("실행 이력 열기").click();
  await select.selectOption(id);
  for (let i=0;i<count;i++) {
    await panel.getByRole("alert").filter({hasText:"실행 상세"}).waitFor({timeout:3500});
    assert.equal(await select.inputValue(),id);
    assert.equal(await savedDetail.count(),0);
    assert.equal(await button("결과 복사").count(),0);
    assert.equal(await button("이 단계의 승인 화면 복원").count(),0);
    await Promise.all([page.waitForResponse(endpoint),button("실행 상세 다시 읽기").press("Enter")]);
  }
  await savedDetail.getByRole("heading",{name:/완료/}).and(page.locator(":focus")).waitFor({timeout:3500});
  assert.equal(await savedDetail.locator("pre").textContent(),run.text);
  assert.equal(await input.inputValue(),"다음 작업 초안");
  assert.deepEqual(traffic(),[["GET","/history"],...Array(count+1).fill(["GET","/history/"+id])]);
  assert.deepEqual(pageErrors,[]);
});

test("설정 실행 이력은 목록에서 사라진 시도를 다른 결과로 대체하지 않고 이전 형식의 기록을 읽는다", {timeout:35_000}, async t => {
  const {page,pageErrors,panel,button,records,select,id,saved,savedDetail,traffic} = await openWorkflowSettings(t);
  await button("실행 이력 열기").click();
  await select.waitFor();
  await page.route(records+"/"+id,route=>route.fulfill({status:404}),{times:1});
  await select.selectOption(id);
  await button("실행 상세 다시 읽기").waitFor();
  await page.route(records,async route=>{
    const rows = await (await route.fetch()).json();
    await route.fulfill({json:rows.filter(row=>row.id===saved.run.id).map(row=>({...row,taskId:null}))});
  },{times:1});
  await button("목록 새로고침").click();
  await panel.getByText("선택한 시도가 목록에 없습니다.").waitFor({timeout:3500});
  assert.equal(await savedDetail.count(),0);
  assert.equal(await select.inputValue(),"");
  assert.deepEqual(traffic(),[["GET","/history"],["GET","/history/"+id],["GET","/history"]]);
  await page.route(records+"/"+saved.run.id,route=>route.fulfill({json:{run:saved.run,canRestore:false}}),{times:1});
  await select.selectOption(saved.run.id);
  await savedDetail.getByText("단계 문구",{exact:true}).waitFor();
  assert.equal(await savedDetail.locator("pre").textContent(),saved.run.text);
  assert.equal(await panel.getByRole("region",{name:"승인과 모델 호출"}).count(),0);
  assert.equal(await panel.getByText("선택한 시도가 목록에 없습니다.").count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("설정 실행 이력은 느린 조회를 다시 읽거나 시도 전환과 닫기로 취소하고 좁은 창의 선택을 유지한다", {timeout:35_000}, async t => {
  const {page,pageErrors,panel,button,records,select,id,saved,savedDetail,traffic} = await openWorkflowSettings(t);
  await page.setViewportSize({width:320,height:568});
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  const slow = [Promise.withResolvers(),Promise.withResolvers(),Promise.withResolvers()];
  await page.route(records,route=>slow[0].resolve(route),{times:1});
  let reads=1;
  await page.route(records+"/"+id,route=>slow[reads++].resolve(route),{times:2});
  async function cancel(index,action) {
    const held = await slow[index].promise;
    const cancelled = page.waitForEvent("requestfailed",{predicate:req=>req===held.request(),timeout:4000});
    await action();
    await cancelled;
  }
  await button("실행 이력 열기").click();
  await cancel(0,async()=>{
    await page.clock.fastForward(10_000);
    await button("실행 이력 다시 읽기").click({timeout:3500});
  });
  await select.selectOption(id);
  await cancel(1,async()=>{
    await page.clock.fastForward(10_000);
    const retry = button("실행 상세 다시 읽기");
    await retry.waitFor({timeout:3500});
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await retry.press("Enter");
  });
  await cancel(2,async()=>{
    await button("실행 상세 다시 읽기").press("Enter");
    await select.selectOption(saved.run.id);
  });
  await savedDetail.getByText("단계 문구",{exact:true}).waitFor();
  const last = Promise.withResolvers();
  await page.route(records+"/"+id,route=>last.resolve(route),{times:1});
  slow.push(last);
  await select.selectOption(id);
  assert.equal(await savedDetail.count(),0);
  await cancel(3,()=>button("실행 이력 닫기").click());
  await button("실행 이력 열기").click();
  await savedDetail.getByText("저장된 결과",{exact:true}).waitFor();
  assert.equal(await select.inputValue(),id);
  const result = ["GET","/history/"+id], rows = ["GET","/history"];
  assert.deepEqual(traffic(),[rows,rows,result,result,["GET","/history/"+saved.run.id],result,rows,result]);
  assert.deepEqual(pageErrors,[]);
});

test("최근 완료한 순차 처리는 다시 연 목록에서 선택한 결과만 읽고 좁은 창의 초점과 초안을 유지한다", {timeout:35_000}, async t => {
  const {page,pageErrors,draft,calls,list,results,detail,id,back,close,toggle,invoke,restore,tasksButton} = await reopenResults(t,true);
  const start = calls.length;
  await toggle.press("Enter");
  const row = results.getByRole("button",{name:/문구 검토 순서/});
  await row.waitFor();
  assert.ok((await row.innerText()).includes(id.slice(0,8)));
  assert.doesNotMatch(await list.innerText(),/검토할 초안/);
  assert.equal(calls.length,start);
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.ok(await row.evaluate(el => el.getBoundingClientRect().height >= 44));
  const attempt = "시도 " + id.slice(0,8);
  const oneLine = await row.getByText(attempt,{exact:true}).evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length === 1;
  });
  assert.ok(oneLine,"시도 번호는 좁은 창에서도 한 줄로 표시");
  await row.press("Enter");
  await detail.getByRole("heading",{name:"저장된 결과"}).waitFor();
  assert.ok((await list.innerText()).includes(attempt));
  assert.match(await detail.locator("pre").innerText(), /검토할 초안/);
  await detail.getByText("2단계 · review · 완료",{exact:true}).waitFor();
  assert.equal(await invoke.count(),0);
  assert.equal(await restore.count(),0);
  await back.click();
  await row.and(page.locator(":focus")).waitFor();
  assert.deepEqual(calls.slice(start),[["GET","/history/" + id]]);
  await close.click();
  await tasksButton.locator(".task-count").waitFor({state:"detached"});
  await closeSidebar(page);
  assert.equal(await draft.inputValue(),"작업 목록을 닫고 이어 쓸 초안");
  assert.deepEqual(pageErrors,[]);
});

test("최근 완료한 순차 처리는 서버 재시작 뒤 새 경로로 같은 이름의 서로 다른 시도를 구분한다", {timeout:35_000}, async t => {
  const {page,pageErrors,detail,back,results,toggle,id,startRun,readRun,restart,tasks,tasksButton,path,close} = await reopenResults(t);
  await close.click();
  const next = await startRun("두 번째 입력");
  const invoke = page.getByRole("button",{name:"이 문구로 한 번 호출"});
  await tasksButton.click();
  await page.getByRole("button",{name:/문구 검토 순서.*review/}).click();
  await invoke.click();
  await t.waitFor(async () => assert.equal((await readRun(next.id)).run.status,"completed"));
  await close.click();
  await restart();
  assert.equal("workflowResults" in await tasks(false),false);
  const {workflowResults} = await tasks(true);
  assert.deepEqual(workflowResults.map(row => row.runId),[next.id,id]);
  assert.doesNotMatch(JSON.stringify(workflowResults),/검토할 초안|두 번째 입력|destination|target|trace|logId/);
  const newPath = workflowResults[0].workflowPath;
  assert.notEqual(newPath,new URL(path).pathname);
  const reads = [];
  page.on("request",req => {
    if (req.url().includes("/workflow/")) reads.push([req.method(),new URL(req.url()).pathname]);
  });
  await tasksButton.click();
  await toggle.click();
  const rows = results.getByRole("button");
  await rows.nth(1).waitFor();
  assert.deepEqual(reads,[]);
  for (const [i, text] of ["두 번째 입력","검토할 초안"].entries()) {
    await rows.nth(i).click();
    assert.ok((await detail.locator("pre").innerText()).includes(text));
    await back.click();
  }
  assert.deepEqual(reads,[next.id,id].map(runId => ["GET",newPath+"/history/"+runId]));
  assert.deepEqual(pageErrors,[]);
});

test("최근 완료한 순차 처리에서 다른 시도나 미완료 기록은 숨기고 원래 시도만 다시 읽는다", {timeout:35_000}, async t => {
  const {page,pageErrors,detail,list,calls,results,toggle,invoke,restore,path,id,saved} = await reopenResults(t);
  const record = path + "/history/" + id;
  const start = calls.length;
  let reads = 0;
  await page.route(record,async route => {
    const data = await (await route.fetch()).json();
    if (reads++ === 0) data.run.id = saved.run.id;
    else if (reads === 2) {
      data.run = {...saved.run,id,status:"failed"};
      data.trace.calls[0].status = "failed";
      data.canRestore = true;
    } else data.trace.calls = [];
    await route.fulfill({json:data});
  },{times:3});
  await toggle.click();
  await results.getByRole("button").click();
  for (let i=0;i<3;i++) {
    await list.getByRole("alert").filter({hasText:"실행 기록을 확인하지 못했습니다"}).waitFor({timeout:4000});
    assert.equal(await detail.count(),0);
    assert.equal(await invoke.count(),0);
    assert.equal(await restore.count(),0);
    await Promise.all([page.waitForResponse(record),list.getByRole("button",{name:"실행 기록 다시 읽기"}).click()]);
  }
  await detail.getByRole("heading",{name:"저장된 결과"}).waitFor();
  assert.deepEqual(calls.slice(start),Array(4).fill(["GET","/history/"+id]));
  assert.deepEqual(pageErrors,[]);
});

async function uncertainApproval(t, {narrow=false, accept=true} = {}) {
  const context = await pausedTask(t, narrow);
  const {page, task, path, list, restore} = context;
  const invoke = list.getByRole("button", {name:"이 문구로 한 번 호출"});
  let id;
  let running;
  await page.route(path + "/invoke", async route => {
    id = route.request().postDataJSON().run;
    if (!accept) return route.abort();
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    running = await response.json();
    await route.fulfill({json:{...running, id:crypto.randomUUID()}});
  });
  await task.click();
  await restore.click();
  await invoke.click();
  await list.getByRole("alert").filter({hasText:"호출 결과를 확인하지 못했습니다"}).waitFor({timeout:4000});
  if (accept) await t.waitFor(async () => assert.equal((await context.readRun(id)).run.status, "completed"));
  return {...context, invoke, id, running, record:path + "/history/" + id,
    open:list.getByRole("button", {name:"이 실행 기록 확인"}),
    refresh:list.getByRole("button", {name:"실행 기록 다시 읽기"})};
}

test("승인 단계 호출 결과가 다른 실행이면 처리 여부만 다시 확인하고 중복 전송하지 않는다", {timeout:30_000}, async t => {
  const {page, pageErrors, list, calls, invoke, id, open, detail, saved, refresh, record, running} = await uncertainApproval(t);
  await list.getByText("이 단계는 더 이상 승인 대기 중이 아닙니다.").waitFor();
  assert.equal(await invoke.count(), 0);
  assert.notEqual(id, saved.run.id);
  await page.route(record, async route => {
    const data = await (await route.fetch()).json();
    data.trace.calls[0].status = "running";
    await route.fulfill({json:{...data, run:running}});
  }, {times:1});
  const start = calls.length;
  await open.press("Enter", {timeout:4000});
  await detail.getByText("2단계 · review · 모델 응답 대기", {exact:true}).waitFor();
  assert.equal(await invoke.count(), 0);
  assert.equal(await detail.locator("pre").textContent(), saved.run.text);
  await refresh.press("Enter");
  await detail.getByRole("heading", {name:"저장된 결과"}).waitFor();
  assert.match(await page.locator(":focus").textContent(), /^완료/);
  assert.match(await detail.locator("pre").innerText(), /검토할 초안/);
  await detail.getByText("2단계 · review · 완료", {exact:true}).waitFor();
  assert.deepEqual(calls.slice(start), Array(2).fill(["GET", "/history/" + id]));
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"], ["POST", "/invoke"]]);
  assert.deepEqual(pageErrors, []);
});

test("승인 후 실행 기록이 다른 시도나 잘못된 호출을 가리키면 내용을 숨기고 같은 시도만 다시 읽는다", {timeout:30_000}, async t => {
  const {page, pageErrors, list, calls, invoke, id, record, open, detail, refresh, restore, saved} = await uncertainApproval(t);
  await list.getByText("이 단계는 더 이상 승인 대기 중이 아닙니다.").waitFor();
  const badRuns = [
    {id:saved.run.id}, {destination:"다른 목적지"}, {target:{provider:"openai",model:"elsewhere"}},
    {index:10}, {status:"failed"}, {text:{}}, {status:"completed", index:saved.run.index},
  ];
  const invalid = [
    ...badRuns.map(change => data => Object.assign(data.run, change)),
    data => { data.trace.calls[0].stepId = "다른 단계"; },
    data => { data.trace.calls = []; },
    data => { data.trace.calls.push({...data.trace.calls[0], index:0, stepId:"earlier"}); },
    data => { data.trace.calls.push(data.trace.calls[0]); },
    data => { data.trace = null; },
    null,
  ];
  let reads = 0;
  await page.route(record, async route => {
    const data = await (await route.fetch()).json();
    const change = invalid[reads++];
    if (change === null) return route.fulfill({status:503});
    if (change) {
      change(data);
      return route.fulfill({json:data});
    }
    const run = {...saved.run, id, status:"failed"};
    data.trace.calls[0].status = "timeout";
    return route.fulfill({json:{run, trace:data.trace, canRestore:true}});
  });
  const start = calls.length;
  await open.click({timeout:4000});
  for (let i = 0; i < invalid.length; i++) {
    await list.getByRole("alert").filter({hasText:"실행 기록을 확인하지 못했습니다"}).waitFor({timeout:4000});
    assert.equal(await detail.count(), 0);
    assert.equal(await invoke.count(), 0);
    assert.equal(await restore.count(), 0);
    await Promise.all([page.waitForResponse(record), refresh.press("Enter")]);
  }
  await detail.getByText("2단계 · review · 시간 초과", {exact:true}).waitFor();
  assert.equal(await restore.count(), 0);
  assert.equal(await invoke.count(), 0);
  assert.deepEqual(calls.slice(start), Array(invalid.length + 1).fill(["GET", "/history/" + id]));
  assert.deepEqual(pageErrors, []);
});

test("승인 후 실행 기록이 늦어지면 좁은 창에서 재조회와 목록 복귀로 이전 조회를 취소한다", {timeout:30_000}, async t => {
  const {page, pageErrors, draft, list, calls, open, detail, refresh, record, id} = await uncertainApproval(t, {narrow:true});
  await list.getByText("이 단계는 더 이상 승인 대기 중이 아닙니다.").waitFor();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+2000));
  const held = Array.from({length:3}, () => Promise.withResolvers());
  let reads = 0;
  await page.route(record, route => held[reads++].resolve(route));
  const start = calls.length;
  await open.click({timeout:4000});
  const first = await held[0].promise;
  await page.clock.fastForward(10_000);
  await list.getByRole("status").filter({hasText:"늦어"}).waitFor();
  const cancelled = page.waitForEvent("requestfailed", r => r === first.request());
  await refresh.press("Enter");
  await cancelled;
  const second = await held[1].promise;
  await refresh.press("Enter");
  const back = list.getByRole("button", {name:"작업 목록으로"});
  await back.focus();
  await second.continue();
  await detail.getByRole("heading", {name:"저장된 결과"}).waitFor();
  assert.ok(await back.and(page.locator(":focus")).isVisible());
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  await refresh.click();
  const third = await held[2].promise;
  assert.equal(await detail.count(), 0);
  const returning = page.waitForEvent("requestfailed", r => r === third.request());
  await back.click();
  await returning;
  await list.getByRole("button", {name:"작업 목록 닫기"}).click();
  await closeSidebar(page);
  assert.equal(await draft.inputValue(), "작업 목록을 닫고 이어 쓸 초안");
  assert.deepEqual(calls.slice(start), Array(3).fill(["GET", "/history/" + id]));
  assert.deepEqual(pageErrors, []);
});

test("승인 후 실행 기록에 승인이 남지 않은 경우에도 다시 호출하지 않고 작업 목록으로 돌아간다", {timeout:30_000}, async t => {
  const {page, pageErrors, list, calls, invoke, open, detail, refresh, record} = await uncertainApproval(t, {accept:false});
  await page.route(record, async route => {
    const data = await (await route.fetch()).json();
    await route.fulfill({json:{...data, run:{...data.run, text:"다른 문구"}}});
  }, {times:1});
  assert.equal(await invoke.count(), 0);
  await open.click({timeout:4000});
  await list.getByRole("alert").filter({hasText:"실행 기록을 확인하지 못했습니다"}).waitFor();
  assert.equal(await detail.count(), 0);
  assert.equal(await invoke.count(), 0);
  await refresh.click();
  await detail.getByText(/이 단계의 승인 기록이 없습니다/).waitFor();
  assert.equal(await invoke.count(), 0);
  await list.getByRole("button", {name:"작업 목록으로"}).click();
  await list.getByRole("button", {name:/문구 검토 순서.*review/}).waitFor();
  assert.deepEqual(calls.filter(([method]) => method === "POST"), [["POST", "/restore"], ["POST", "/invoke"]]);
  assert.deepEqual(pageErrors, []);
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
  await history.getByText("2단계 · review · 완료").waitFor();
  assert.equal(await history.getByText("last 호출 로그").count(),0);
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
  await history.getByText("3단계 · last · 전송 결과 미확인").waitFor();
  await restore.click(); await active.getByText("이번에 보낼 문구").waitFor();
  assert.equal(await active.locator("pre").textContent(),last);
  assert.equal(inputs.length,2);
  const final = (await (await api("GET",path)).json()).run.id;
  assert.ok((await api("PUT","/api/settings/call-logs",{enabled:false})).ok());
  await button("이 문구로 한 번 호출").click(); await waitForSavedStep(final,"completed",3);
  await reboot("SIGTERM");
  assert.deepEqual(await recoveries(),[]);
  await openHistory();
  await page.getByLabel("저장된 실행").selectOption(final);
  await history.getByText("저장된 결과").waitFor();
  await history.getByText("3단계 · last · 완료").waitFor();
  await history.getByText("연결된 호출 로그 없음").waitFor();
  assert.equal(await history.getByText("last 호출 로그").count(),0);
  assert.equal(await history.locator("pre").textContent(),"최종 결과");
  assert.equal(await restore.count(),0);
  const rows = await (await api("GET",path+"/history")).json();
  assert.deepEqual(rows.map(row => [row.status,row.parent]),[["completed",second.id],["interrupted",first.id],["paused",null]]);
  assert.deepEqual(rows.map(row => row.taskId),[first.id,first.id,first.id]);
  assert.deepEqual(inputs,["문구에서 확인할 점을 짚어 주세요.\n\n본문",last,last]);
  assert.deepEqual(pageErrors,[]);
});

test("배포본에서 모델 비교 패키지를 설치하고 양쪽 결과를 복원해 선택한 답변만 초안에 추가한다", {timeout:60_000}, async t => {
  const calls = [];
  let failSecond = false;
  let smallWindow = true;
  const answers = {"fixture-a":"A의 근거", "fixture-b":"B의 제안"};
  const fixture = createServer(async (req,res) => {
    if (req.method==="GET" && req.url==="/openai/v1/models") {
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:[
        {id:"fixture-a",context_length:8192},{id:"fixture-b",context_length:smallWindow ? 1024 : 8192},
      ]}));
      return;
    }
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
  await button("설정 닫기").click();
  await button("자료 추가").click();
  await button("모델 비교 열기").click();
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
  const cancelled=page.waitForResponse(r=>r.url().endsWith("/invoke") && r.request().postDataJSON().approved===false);
  await button("호출 취소").click();
  const declined=await cancelled;
  assert.deepEqual(await declined.json(),{cancelled:true});
  const endpoint=new URL(declined.url()).pathname;
  const retry={...declined.request().postDataJSON(),approved:true};
  assert.equal((await api("POST",endpoint,retry)).status(),409);
  assert.equal((await api("POST",endpoint,{approved:true,approval:retry.approvals[0]})).status(),400);
  assert.equal(calls.length,0);
  await button("전송 내용 확인").click();
  assert.ok((await api("GET","/api/providers/openai/models?refresh=1")).ok());
  await invoke.click();
  await panel.getByRole("alert").filter({hasText:"예산"}).waitFor();
  assert.equal(calls.length,0);
  smallWindow=false;
  assert.ok((await api("GET","/api/providers/openai/models?refresh=1")).ok());
  await button("전송 내용 확인").click(); await invoke.click();
  assert.equal(await card("a").locator(":scope > pre").textContent(),answers["fixture-a"]); assert.equal(await card("b").locator(":scope > pre").textContent(),answers["fixture-b"]);
  const left = await card("a").boundingBox(), right = await card("b").boundingBox();
  assert.ok(left.x < right.x && Math.abs(left.y-right.y) < 2);
  const logButton = card("b").getByText("이번 호출 로그",{exact:true});
  await page.route(base+"/api/call-logs/*",route=>route.fulfill({status:503}),{times:1});
  await logButton.click();
  await card("b").getByRole("button",{name:"호출 상세 다시 불러오기"}).click();
  const log = card("b").getByRole("region",{name:"호출 상세"});
  await log.getByText(/작업실 모델 호출 · OpenAI fixture-b/).waitFor();
  assert.equal(calls.length,2);
  await logButton.click();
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
  const started=Promise.withResolvers(), disconnected=Promise.withResolvers();
  const fixture = createServer(async (req,res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls.push({url:req.url,authorization:req.headers.authorization,body:JSON.parse(raw)});
    if (calls.length === 2) { res.writeHead(503).end("fixture offline"); return; }
    if (calls.length === 3) {
      res.once("close",()=>disconnected.resolve());
      started.resolve();
      return;
    }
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
  const decline=page.waitForResponse(r=>r.url().endsWith("/invoke") && !r.request().postDataJSON().approved);
  await button("호출 취소").click();
  const cancelled=await decline;
  assert.deepEqual(await cancelled.json(),{cancelled:true});
  assert.equal((await api("POST",new URL(cancelled.url()).pathname,{...cancelled.request().postDataJSON(),approved:true})).status(),409);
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
  const invoked = page.waitForResponse(r => r.url().endsWith("/invoke") && r.request().postDataJSON().approved);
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
  await button("새 기록").click();
  await field("질문").fill("수신 중단 확인");
  await field("사용할 등록 모델").selectOption({label:"OpenAI · model-fixture"});
  await preview();
  const pending=page.waitForRequest(req=>req.url().endsWith("/invoke") && req.postDataJSON().approved);
  await button("확인하고 한 번 호출").click();
  await started.promise;
  const inFlight=(await pending).postDataJSON();
  assert.equal((await api("POST",apiPath,inFlight)).status(),409);
  await button("질문 검토 노트 닫기").click();
  await disconnected.promise;
  assert.equal((await api("POST",apiPath,inFlight)).status(),409);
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
  assert.equal(calls.length,3);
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

test("작업실 바로가기를 ＋와 오른쪽에서 관리하고 끄거나 삭제하면 제거한다", {timeout:60_000}, async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const button = (name,scope=page) => scope.getByRole("button",{name,exact:true});
  const manage = async () => { await button("설정").click(); await button("기능·확장").click(); };
  const pick = file => page.getByLabel(/^플러그인 파일/).setInputFiles(resolve("examples/extensions/"+file+".ags.json"));
  const add = button("자료 추가");
  const plus = page.getByRole("dialog",{name:"자료 추가",exact:true});
  const rail = button("플러그인 작업실 바로가기");
  const menu = page.getByRole("dialog",{name:"플러그인 작업실",exact:true});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  const calls = [];
  const opened = [];
  page.on("request",request => {
    if (/\/plugins\/[^/]+\/(records|models)\//.test(request.url())) opened.push(request.url());
    if (/\/(invoke|preview|attach|workspace-read|chat|entries|file)$/.test(request.url()) && !request.url().endsWith("/plugins/preview"))
      calls.push(request.url());
  });
  await button("첫 대화 시작").click();
  await draft.fill("비공개로 남길 초안");
  await manage();
  await pick("model-comparison");
  await page.getByText("바로가기 · 모델 비교 · ＋와 오른쪽 · 순서 10",{exact:true}).waitFor({timeout:3000});
  await button("확인하고 꺼진 상태로 등록").click();
  await button("모델 비교 작업실 권한 확인하고 켜기").waitFor();
  await button("설정 닫기").click();
  assert.equal(await rail.count(),0);
  await add.click();
  assert.equal(await button("모델 비교 열기",plus).count(),0);
  await page.keyboard.press("Escape");
  await manage();
  await button("모델 비교 작업실 권한 확인하고 켜기").click();
  await pick("research-notes");
  await button("확인하고 꺼진 상태로 등록").click();
  await button("조사 노트 권한 확인하고 켜기").click();
  const card = button("조사 노트 끄기").locator("xpath=ancestor::section[1]");
  await card.getByText("작업실 바로가기 설정",{exact:true}).click();
  await card.getByLabel("표시 위치").selectOption("both");
  await card.getByLabel("표시 이름").fill("질문 보관");
  await card.getByLabel("표시 순서").fill("1");
  await button("설정 저장",card).click();
  await card.getByText("모든 대화에 적용했습니다.").waitFor();
  await button("설정 닫기").click();
  await page.reload();
  await rail.click();
  const items = menu.getByRole("button");
  assert.deepEqual(await items.evaluateAll(rows => rows.map(row => row.getAttribute("aria-label"))),["질문 보관 열기","모델 비교 열기"]);
  await menu.getByText("기록 · 모델 호출 · 초안 추가",{exact:true}).waitFor();
  assert.deepEqual(opened,[]);
  await page.setViewportSize({width:375,height:812});
  await menu.waitFor({state:"hidden",timeout:2500});
  await page.setViewportSize({width:1366,height:820});
  await rail.click();
  await button("질문 보관 열기",menu).click();
  await page.getByRole("dialog",{name:"조사 노트",exact:true}).waitFor();
  await button("조사 노트 닫기").click();
  await rail.and(page.locator(":focus")).waitFor();
  await page.setViewportSize({width:375,height:812});
  await add.click();
  await button("모델 비교 열기",plus).waitFor();
  assert.ok(await plus.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button("모델 비교 열기",plus).click();
  const panel = page.getByRole("dialog",{name:"모델 비교 작업실",exact:true});
  assert.equal(await panel.getByLabel("공통 질문",{exact:true}).inputValue(),"");
  await page.keyboard.press("Escape");
  await add.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"비공개로 남길 초안");
  await page.setViewportSize({width:1366,height:820});
  const search = page.getByRole("combobox",{name:"명령 검색"});
  const beforeSearch = opened.length;
  await draft.press("Control+k");
  await search.fill("질문 보관");
  const plugin = page.getByRole("option",{name:/조사 노트.*질문 보관/});
  await plugin.waitFor();
  assert.equal(opened.length,beforeSearch);
  await plugin.click();
  await button("조사 노트 닫기").click();
  await draft.and(page.locator(":focus")).waitFor();
  await button("작업 바로가기 설정").click();
  const shortcut = page.locator(".rail-settings section").filter({hasText:"조사 노트"});
  await shortcut.getByText("작업실 바로가기 설정",{exact:true}).click();
  assert.equal(await shortcut.getByLabel("표시 이름").inputValue(),"질문 보관");
  await shortcut.getByLabel("표시 위치").selectOption("composer");
  await button("설정 저장",shortcut).click();
  await shortcut.getByText("모든 대화에 적용했습니다.").waitFor();
  await button("바로가기 기본값 복원").click();
  await button("기능·확장").click();
  await card.getByText("작업실 바로가기 설정",{exact:true}).click();
  assert.equal(await card.getByLabel("표시 위치").inputValue(),"composer");
  await button("모델 비교 작업실 끄기").click();
  await button("모델 비교 작업실 권한 확인하고 켜기").waitFor();
  await button("설정 닫기").click();
  assert.equal(await rail.count(),0);
  await draft.press("Control+k");
  await search.fill("모델 비교");
  assert.equal(await page.getByRole("option",{name:/모델 비교/}).count(),0);
  await search.press("Escape");
  await add.click();
  await button("질문 보관 열기",plus).waitFor();
  assert.equal(await button("모델 비교 열기",plus).count(),0);
  await page.keyboard.press("Escape");
  await manage();
  await button("조사 노트 삭제").click();
  await button("등록 사본 삭제 확인").click();
  await button("조사 노트 삭제").waitFor({state:"detached"});
  await button("설정 닫기").click();
  await draft.press("Control+k");
  await search.fill("질문 보관");
  assert.equal(await plugin.count(),0);
  await search.press("Escape");
  await add.click();
  assert.equal(await button("질문 보관 열기",plus).count(),0);
  assert.equal(await draft.inputValue(),"비공개로 남길 초안");
  assert.deepEqual(calls,[]);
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
  await manage();
  // Closing settings can finish before the toggle reaches the server.
  const pending = Promise.withResolvers();
  await page.route(base + "/api/settings/extensions/" + source.id, route => pending.resolve(route), {times:1});
  await button("프로젝트 수첩 끄기").click();
  const toggle = await pending.promise;
  assert.equal(toggle.request().method(), "PUT");
  assert.equal(toggle.request().postDataJSON().enabled, false);
  await button("설정 닫기").click();
  await button("설정").waitFor();
  const saved = page.waitForResponse(r => r.request() === toggle.request());
  await toggle.continue();
  assert.equal((await saved).status(), 200);
  await page.getByRole("button", {name:"프로젝트 수첩", exact:true, includeHidden:true}).waitFor({state:"detached"});
  await manage();
  await button("프로젝트 수첩 권한 확인하고 켜기").waitFor();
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
  await chooseReplyAction(page,"원문 보기");
  assert.equal(await reply.innerText(),original);
  await chooseReplyAction(page,"서식 보기");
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

async function excerptWorkspace(t,python) {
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
  return {page,base,token,pageErrors,stop,start,folder,path,button,session};
}

test("로컬 MCP 도구는 연결 후 직접 켜고 발췌로 한 번 실행하며 연결 해제 시 이전 요청을 차단한다",{timeout:45_000},async t=>{
  const {page,base,token,session,pageErrors,button}=await excerptWorkspace(t);
  const endpoint="/api/sessions/"+session.id+"/extensions/mcp-quote";
  const post=(data)=>page.request.post(base+endpoint,{headers:{authorization:"Bearer "+token},data});
  const calls=[];
  page.on("request",req=>{
    if (new URL(req.url()).pathname===endpoint) calls.push(req.postDataJSON());
  });
  const settings=async()=>{
    await button("설정").click();
    await button("기능·확장").click();
  };
  await settings();
  const connect=button("로컬 MCP 연결하고 도구 확인");
  const enable=button("공백 무시 찾기 권한 확인하고 켜기");
  const tool=page.getByLabel("설정 분류").getByRole("button",{name:"공백 무시 찾기",exact:true});
  const more=button("답변 더보기");
  const replyTool=page.getByRole("article").getByRole("menuitem",{name:"공백 무시 찾기",exact:true});
  await connect.waitFor();
  assert.equal(await enable.count(),0);
  await connect.click();
  await enable.waitFor();
  assert.equal(await tool.count(),0);
  await enable.click();
  await tool.waitFor();
  await button("설정 닫기").click();
  await page.getByRole("textbox",{name:"메시지",exact:true}).fill("개장일은금요일");
  await button("전송 ↑").click();
  await more.click();
  await replyTool.click();
  const dialog=page.getByRole("dialog",{name:"답변에서 공백 무시 찾기"});
  await dialog.getByLabel("한 줄에서 찾을 문구").fill("개장일은금요일");
  await dialog.getByRole("checkbox",{name:/일정.md/}).check();
  assert.equal(calls.length,0);
  await page.setViewportSize({width:360,height:800});
  const run=button("선택한 발췌로 한 번 실행");
  assert.ok(await button("답변에서 공백 무시 찾기 닫기").evaluate(node=>node.offsetHeight<55));
  await run.click();
  assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
  assert.ok(await run.evaluate(node=>node.offsetHeight<55));
  await page.setViewportSize({width:1280,height:800});
  await dialog.getByText("공백을 제외하고 일치").waitFor();
  await dialog.getByText("검증 예제 / 일정.md · 3줄").waitFor();
  assert.equal(calls.length,1);
  assert.equal((await post(calls[0])).status(),409);
  await dialog.getByRole("button",{name:"일치한 원문 열기"}).click();
  const original=page.getByRole("dialog",{name:"근거 원문"});
  await original.getByText("개장일은 금요일이다.").waitFor();
  await page.keyboard.press("Escape");
  await original.waitFor({state:"hidden"});
  const other=await page.context().newPage();
  await other.goto(base);
  await other.getByLabel("로컬 인증 토큰").fill(token);
  const otherButton=name=>other.getByRole("button",{name,exact:true});
  await otherButton("작업실 열기").click();
  await otherButton("설정").click();
  await otherButton("기능·확장").click();
  await otherButton("공백 무시 찾기 끄기").click();
  await dialog.waitFor({state:"hidden"});
  await more.click();
  await replyTool.waitFor({state:"hidden"});
  assert.equal((await post(calls[0])).status(),403);
  await otherButton("공백 무시 찾기 권한 확인하고 켜기").click();
  await replyTool.waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await dialog.count(),0);
  assert.equal(calls.length,1);
  await other.close();
  await settings();
  await button("공백 무시 찾기 끄기").click();
  await enable.waitFor();
  assert.equal(await tool.count(),0);
  assert.equal((await post(calls[0])).status(),403);
  await enable.click();
  await tool.waitFor();
  await button("MCP 연결 해제").click();
  await connect.waitFor();
  assert.equal(await tool.count(),0);
  assert.equal((await post(calls[0])).status(),403);
  await button("설정 닫기").click();
  await more.click();
  assert.equal(await replyTool.count(),0);
  assert.deepEqual(pageErrors,[]);
});

function citationPython() {
  return execFileSync(process.platform === "win32" ? "python" : "python3",
    ["-I", "-c", "import sys; print(sys.executable)"], {encoding:"utf8"}).trim();
}

async function openCitationCheck(t, python=citationPython()) {
  const {page,base,session,button,pageErrors}=await excerptWorkspace(t,python);
  await button("설정").click();
  await button("기능·확장").click();
  await button("인용 검증기 권한 확인하고 켜기").click();
  await button("인용 검증기").click();
  const input=page.getByLabel("확인할 인용문");
  const excerpt=page.getByRole("checkbox",{name:/일정.md/});
  await input.fill("개장일은 금요일이다.");
  await excerpt.check();
  const endpoint=base+"/api/sessions/"+session.id+"/extensions/citation";
  const steps=[];
  page.on("request",request=>{
    if (request.url()===endpoint+"/prepare") steps.push("prepare");
    if (request.url()===endpoint) steps.push("run");
  });
  return {page,button,input,excerpt,endpoint,steps,pageErrors,
    run:button("선택한 발췌로 인용 검증기 실행"),error:page.getByRole("alert")};
}

test("인용 검증기는 승인 준비 실패 시 실행하지 않고 다시 누르면 새 승인을 준비한다",async t=>{
  const {page,input,excerpt,endpoint,steps,run,error,pageErrors}=await openCitationCheck(t);
  for (const response of [{json:{ticket:"invalid"}},{status:409,json:{error:"extension_approval"}}]) {
    await page.route(endpoint+"/prepare",r=>r.fulfill(response),{times:1});
    await run.click();
    await error.waitFor();
    assert.deepEqual(steps.splice(0),["prepare"]);
    assert.match(await error.innerText(),/^승인 준비 실패/);
  }
  const tickets=[];
  await page.route(endpoint,r=>{
    const {ticket,ids}=r.request().postDataJSON();
    tickets.push(ticket);
    return tickets.length===1 ? r.fulfill({status:503,json:{error:"extension_stopped"}}) :
      r.fulfill({json:{protocol:1,rows:[{id:ids[0],value:1}],sources:{}}});
  });
  await run.click();
  await error.filter({hasText:"실행 요청 실패"}).waitFor();
  assert.match(await error.innerText(),/실행 환경/);
  assert.deepEqual(steps,["prepare","run"]);
  assert.equal(await input.inputValue(),"개장일은 금요일이다.");
  assert.ok(await excerpt.isChecked());
  await run.click();
  await page.getByText("검증 예제 / 일정.md · 3줄",{exact:true}).waitFor();
  assert.equal(await error.count(),0);
  assert.deepEqual(steps,["prepare","run","prepare","run"]);
  assert.ok(tickets.length===2 && tickets[0] && tickets[1] && tickets[0]!==tickets[1]);
  assert.deepEqual(pageErrors,[]);
});

test("인용 검증기는 실행 파일이 사라져도 경로와 문구를 노출하지 않고 시작 실패를 알린다", async t => {
  const root = await mkdtemp(join(tmpdir(), "ags-missing-runtime-"));
  t.after(() => rm(root, {recursive:true, force:true}));
  const binary = join(root, "private-runtime.exe");
  await writeFile(binary, "");
  const {page, input, excerpt, endpoint, steps, run, error, pageErrors} = await openCitationCheck(t, binary);
  await rm(binary);
  const [response] = await Promise.all([page.waitForResponse(endpoint), run.click()]);
  assert.equal(response.status(), 503);
  const data = await response.json();
  assert.equal(extensionStopReason(data), "start_failed");
  assert.deepEqual(Object.keys(data).sort(), ["error","reason"]);
  await error.waitFor();
  assert.match(await error.innerText(), /^실행 요청 실패 · 확장 프로그램을 시작하지 못했습니다/);
  assert.ok(!(await error.innerText()).includes("private-runtime"));
  assert.equal(await input.inputValue(), "개장일은 금요일이다.");
  assert.ok(await excerpt.isChecked());
  assert.deepEqual(steps, ["prepare","run"]);
  assert.deepEqual(pageErrors, []);
});

test("인용 검증기는 알려진 중단 원인만 안내하고 재실행마다 새 승인을 받는다", async t => {
  const {page, endpoint, run, steps, input, excerpt, error, pageErrors} = await openCitationCheck(t);
  const tickets = new Set();
  for (const [reason, expected] of [
    ["timeout", "5초"],
    ["output_limit", "8 KiB"],
    ["exit_failed", "비정상 종료"],
    ["PRIVATE_FIXTURE", "실행이 중지되었습니다"],
  ]) {
    await page.route(endpoint, route => {
      tickets.add(route.request().postDataJSON().ticket);
      return route.fulfill({status:503, json:{error:"extension_stopped",reason,detail:"PRIVATE_FIXTURE"}});
    }, {times:1});
    await Promise.all([page.waitForResponse(endpoint), run.click()]);
    await error.waitFor();
    const message = await error.innerText();
    assert.ok(message.includes(expected) && !message.includes("PRIVATE_FIXTURE"), "실행 실패 안내 확인");
    assert.deepEqual(steps.splice(0), ["prepare","run"]);
    assert.equal(await input.inputValue(), "개장일은 금요일이다.");
    assert.ok(await excerpt.isChecked());
  }
  assert.equal(tickets.size, 4);
  assert.deepEqual(pageErrors, []);
});

test("인용 검증기는 선택 밖의 결과와 손상된 응답을 표시하지 않고 발췌를 유지한다",async t=>{
  const {page,endpoint,steps,run,error,excerpt,pageErrors}=await openCitationCheck(t);
  await page.setViewportSize({width:320,height:760});
  for (const reply of [
    id=>({json:{protocol:1,rows:[{id,value:4}],sources:{}}}),
    ()=>({json:{protocol:1,rows:[{id:"other",value:1}],sources:{}}}),
    id=>({json:{protocol:1,rows:[{id,value:1},{id,value:2}],sources:{}}}),
    id=>({json:{protocol:1,rows:[{id,value:1}],sources:{[id]:{rootKey:"wrong"}}}}),
    ()=>({body:"PRIVATE_RESPONSE_TEXT"}),
  ]) {
    await page.route(endpoint,r=>r.fulfill(reply(r.request().postDataJSON().ids[0])),{times:1});
    await run.click();
    await error.or(page.getByText("원문과 일치",{exact:true})).first().waitFor();
    assert.deepEqual(steps.splice(0),["prepare","run"]);
    assert.ok(await error.isVisible());
    assert.match(await error.innerText(),/^결과 확인 실패/);
    assert.doesNotMatch(await error.innerText(),/PRIVATE_RESPONSE_TEXT/);
    assert.equal(await page.getByText("원문과 일치",{exact:true}).count(),0);
    assert.ok(await excerpt.isChecked());
    assert.ok(await error.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth));
  }
  assert.deepEqual(pageErrors,[]);
});

test("인용 검증기는 승인 준비 중 문구를 바꾸거나 실행 중 발췌를 해제하면 이전 요청을 버린다",async t=>{
  const {page,input,excerpt,button,endpoint,steps,run,error,pageErrors}=await openCitationCheck(t);
  for (const preparing of [true,false]) {
    const held=Promise.withResolvers();
    const path=preparing ? endpoint+"/prepare" : endpoint;
    await page.route(path,async r=>{
      await held.promise;
      await r.fulfill({json:preparing ? {ticket:"550e8400-e29b-41d4-a716-446655440000"} : {protocol:1,rows:[],sources:{}}});
    },{times:1});
    const [pending]=await Promise.all([page.waitForRequest(path),run.click()]);
    try {
      assert.ok(await button(preparing ? "승인 준비 중…" : "실행 중…").isDisabled());
      const cancelled=page.waitForEvent("requestfailed",request=>request===pending);
      if (preparing) await input.fill("garden");
      else await excerpt.uncheck();
      await cancelled;
    } finally { held.resolve(); }
    assert.deepEqual(steps.splice(0),preparing ? ["prepare"] : ["prepare","run"]);
  }
  assert.equal(await error.count(),0);
  assert.equal(await page.getByText("선택한 발췌에 일치하는 문구가 없습니다.").count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("동봉한 Python 인용 검증기와 JS 검색 확장을 승인하고 실행한 뒤 끈다", {timeout:60_000}, async t => {
  const {page,base,pageErrors,stop,start,folder,path,button,session}=await excerptWorkspace(t,citationPython());
  // Only stage, status and allowlisted stop reasons may appear in diagnostics.
  async function checkResult(control,expected,tool="citation") {
    const endpoint=base+"/api/sessions/"+session.id+"/extensions/"+tool;
    const stages=new Map();
    let stopped;
    const sent=req=>{
      if (req.method()!=="POST") return;
      if (req.url()===endpoint+"/prepare") stages.set(req,"승인 준비");
      if (req.url()===endpoint) stages.set(req,"실행 요청");
    };
    const received=res=>{
      const req=res.request();
      if (stages.has(req)) stages.set(req,stages.get(req)+" "+res.status());
      if (stages.has(req) && res.status() === 503) stopped = res;
    };
    page.on("request",sent);
    page.on("response",received);
    try {
      await control.click();
      const panel=control.locator("..");
      const result=panel.getByText(expected,{exact:true});
      await result.or(panel.getByRole("alert")).waitFor();
      assert.deepEqual([...stages.values()],["승인 준비 200","실행 요청 200"]);
      assert.ok(await result.isVisible(),"확장 결과 표시 실패");
    } catch (error) {
      const reason = stopped && extensionStopReason(await stopped.json().catch(() => null));
      t.diagnostic(tool+" · "+([...stages.values()].join(" → ") || "요청 없음")+(reason ? " · "+reason : ""));
      throw error;
    } finally {
      page.off("request",sent);
      page.off("response",received);
    }
  }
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
  const check=button("선택한 발췌로 인용 검증기 실행");
  await checkResult(check,"검증 예제 / 일정.md · 3줄");
  await quote.fill("garden");
  await checkResult(check,"검증 예제 / 일정.md · 5줄");
  await quote.fill("개장일은 월요일이다.");
  await checkResult(check,"선택한 발췌에 일치하는 문구가 없습니다.");
  await button("설정 닫기").click();
  const composer = page.getByRole("textbox",{name:"메시지",exact:true});
  await composer.fill("garden");
  await button("전송 ↑").click();
  const reply = page.locator("article").filter({has:page.locator(".user-message",{hasText:"garden"})});
  const runRequests = [];
  page.on("request", r => {
    if (r.method() === "POST" && r.url().endsWith("/extensions/citation")) runRequests.push(r.postDataJSON());
  });
  await chooseReplyAction(reply,"인용 검증기");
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
  await checkResult(run,"검증 예제 / 일정.md · 5줄");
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
  await reply.getByRole("button",{name:"답변 더보기"}).click();
  assert.equal(await reply.getByRole("menuitem",{name:"인용 검증기"}).count(),0);
  await page.getByText("첨부 자료 1개",{exact:true}).click();
  await button("문구·의미 검색 비교").click();
  await page.getByLabel("비교 질문").fill("일정표 x 기타");
  await page.getByRole("checkbox",{name:/일정.md/}).check();
  await checkResult(button("선택한 발췌로 낱말 순위 실행"),"검증 예제 / 일정.md · 순위 점수 100%","word-rank");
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
  await page.getByRole("button", {name:"이 대화 설정", exact:true}).click();
  const options = page.getByRole("dialog", {name:"이 대화 설정", exact:true});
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
    assert.ok(await options.getByRole("button",{name:"이 대화 설정 닫기"}).isDisabled());
  } finally {
    release.resolve();
  }
  const secret = await page.getByLabel("새 개발자 키").inputValue();
  await options.getByRole("button", {name:"이 대화 설정 닫기"}).click();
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

async function visibleComparisonError(dialog, pattern) {
  const alert = dialog.getByRole("alert").filter({hasText:pattern});
  await alert.waitFor();
  assert.ok(await alert.evaluate(el => {
    const box = el.getBoundingClientRect(), viewport = el.closest("dialog").getBoundingClientRect();
    return box.top >= Math.max(0,viewport.top) && box.bottom <= Math.min(innerHeight,viewport.bottom) &&
      box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1;
  }), "비교 오류가 대화상자 안에 온전히 보여야 합니다.");
}

async function memoryComparisonWorkspace(t) {
  const calls = [];
  let allowed = false;
  const fixture = createServer(async (req,res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    const {input} = JSON.parse(body);
    calls.push(input);
    if (allowed) {
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({
        data:input.map((_,index)=>({index,embedding:[1,index]})),
      }));
      return;
    }
    res.writeHead(403,{"content-type":"application/json"}).end(JSON.stringify({
      error:{code:"PERMISSION_DENIED", message:"upstream-private"}, input,
    }));
  });
  fixture.listen(0,"127.0.0.1");
  await once(fixture,"listening");
  t.after(() => { fixture.closeAllConnections(); fixture.close(); });
  const port = fixture.address().port;
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t,port);
  const folder = await mkdtemp(join(tmpdir(),"ags-memory-errors-"));
  t.after(() => rm(folder,{recursive:true,force:true}));
  async function api(method,path,data) {
    const r = await page.request.fetch(base+"/api/"+path,{headers:{authorization:"Bearer "+token},method,data});
    assert.ok(r.ok(),path+" "+r.status());
    return r;
  }
  const connection = await (await api("PUT","settings/connections/custom",
    {revision:0,defaultModel:"",baseUrl:"http://127.0.0.1:"+port+"/v1/"})).json();
  await api("PUT","settings/embeddings",{provider:"custom",revision:connection.view.revision,model:"fixture"});
  const project = await (await api("POST","projects",{name:"개막 일정"})).json();
  const sectionId = (await (await api("GET","projects")).json()).sections.find(s=>s.projectId===project.id).id;
  await api("PUT","projects/"+project.id+"/root",{previous:null,path:folder,writable:true});
  const session = await (await api("POST","sessions",{sectionId})).json();
  const path = "sessions/"+session.id;
  for (let i=1;i<=3;i++) {
    assert.match(await (await api("POST",path+"/chat",{message:`로컬 원문 ${i}`})).text(),/event: done/);
    const draft = await (await api("POST",path+"/checkpoint",{action:"draft",provider:"mock",model:""})).json();
    const summary = i+"번째 기록\n"+"외부에 반복 노출하면 안 되는 승인 원문\n".repeat(16);
    await api("POST",path+"/checkpoint",{...draft,action:"save",approved:true,summary});
  }
  async function open(width,height) {
    await page.setViewportSize({width,height});
    await page.reload();
    await openPanelPage(page,"구간 요약");
    await page.getByRole("button",{name:"구간 요약 검색 비교"}).click();
    const dialog = page.getByRole("dialog",{name:"구간 요약 검색 비교"});
    await dialog.getByLabel("비교 질문").fill("질문 원문");
    for (let i=0;i<3;i++) await dialog.getByRole("checkbox").nth(i).check();
    await dialog.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    return dialog;
  }
  return {page,api,pageErrors,open,calls,folder,allow:()=>{allowed=true;}};
}

for (const width of [1440,320]) {
  test(`프로젝트 자료 첫 화면에서 최근 자료·즐겨찾기·연결 폴더를 둘러보고 검색 후 돌아온다 (${width}px)`, async t=>{
    const {page,base,token,pageErrors}=await openBrowserWorkspace(t);
    const folder=await mkdtemp(join(tmpdir(),"ags-materials-browse-"));
    t.after(()=>rm(folder,{recursive:true,force:true}));
    await cp(resolve("examples/P2-game-design"),folder,{recursive:true});
    await mkdir(join(folder,"기획"));
    await writeFile(join(folder,"기획","안내.md"),"현재 폴더에서 고른 원문");
    const api=async(method,route,data)=>{
      const res=await page.request.fetch(`${base}/api/${route}`,{method,data,headers:{authorization:"Bearer "+token}});
      assert.ok(res.ok(),route);
      return res.json();
    };
    const {id}=await api("POST","projects",{name:"게임 기획"});
    const project=`projects/${id}`;
    const section=await api("POST",project+"/sections",{name:"출시 검토"});
    const old=await api("POST","sessions",{sectionId:section.id});
    const {root}=await api("PUT",project+"/root",{previous:null,path:folder});
    const {rootKey}=await api("GET",project+"/shortcuts");
    const path="02-출시-결정.md";
    const {version}=await api("POST",project+"/file",{path,root,start:79});
    await api("POST",project+"/attach",{path,version,root,start:79,end:80,session:old.id});
    await api("PUT",project+"/shortcuts",{rootKey,path:"기획",kind:"folder",pinned:true});
    await api("PUT",project+"/shortcuts",{rootKey,path,kind:"file",pinned:true});
    const session=await api("POST","sessions",{sectionId:section.id});
    await page.setViewportSize({width,height:740});
    await page.reload();
    await page.waitForFunction(id=>sessionStorage.getItem("ags-session")===id,session.id);
    const draft=page.getByRole("textbox",{name:"메시지",exact:true});
    await draft.fill("이어서 작성할 초안");
    await draft.evaluate(el=>el.setSelectionRange(1,4,"backward"));
    const activity=()=>api("GET",project+"/activity");
    const before=await activity();
    const overview=await api("GET",project+"/materials");
    assert.deepEqual(Object.keys(overview).sort(),["directory","favorites","recent","recentFolders","rootKey"]);
    assert.deepEqual(overview.recent,[{path,start:79,end:80}]);
    assert.deepEqual(overview.directory.entries.find(e=>e.name===path),{name:path,kind:"file"});
    assert.deepEqual(overview.recentFolders,[]);
    const calls=[];
    page.on("request",r=>{
      if(r.method()==="POST" && !r.url().endsWith("/context-preview")) calls.push(new URL(r.url()).pathname.split("/").pop());
    });
    const dialog=page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
    const button=(name,scope=dialog)=>scope.getByRole("button",{name,exact:true});
    const region=name=>dialog.getByRole("region",{name,exact:true});
    const search=dialog.getByLabel("검색 문구");
    const recent=button(path+" · 79–80줄",region("최근 자료"));
    const favorites=region("즐겨찾기");
    const directory=region("연결된 폴더");
    await openProjectMaterials(page);
    await recent.waitFor({timeout:3200});
    await button(path,directory).waitFor();
    assert.ok(await button(path,favorites).isVisible());
    assert.ok(await dialog.evaluate(el=>[el,...el.querySelectorAll(".material-list")].every(n=>n.scrollWidth<=n.clientWidth+1)));
    assert.deepEqual(await activity(),before);
    assert.deepEqual(calls,[]);
    await button("기획",favorites).click();
    const file=button("안내.md",directory);
    await file.waitFor();
    assert.deepEqual(calls,["entries"]);
    await search.fill("달빛 여관 귀환");
    await button("파일 검색").click();
    await button("79–80줄 함께 열기").click();
    await dialog.getByText("79–80줄 · 범위 직접 입력").waitFor();
    if(width<760) await button("목록으로").click();
    await button("검색 지우기").click();
    await search.and(page.locator(":focus")).waitFor();
    assert.equal(await search.inputValue(),"");
    await file.click();
    await dialog.getByText("현재 폴더에서 고른 원문",{exact:true}).waitFor();
    if(width<760){
      await button("목록으로").click();
      await file.and(page.locator(":focus")).waitFor({timeout:2500});
    }
    await button("상위 폴더",directory).click();
    await button("기획",directory).waitFor();
    await recent.click();
    await dialog.getByText("79–80줄 · 범위 직접 입력").waitFor();
    assert.match(await dialog.locator(".material-reader:visible").innerText(),/하루 한 번, 무료/);
    assert.equal(calls.filter(a=>a==="file").length,3);
    assert.ok(calls.every(a=>["entries","search","file"].includes(a)));
    await button("첨부하고 초안으로").click();
    await draft.and(page.locator(":focus")).waitFor({timeout:3000});
    assert.deepEqual(await draft.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),["이어서 작성할 초안",1,4,"backward"]);
    const refs=await api("GET",`sessions/${session.id}/references`);
    assert.deepEqual(refs.map(r=>[r.path,r.start,r.end]),[[path,79,80]]);
    await openProjectMaterials(page);
    await recent.waitFor();
    const other=join(folder,"다른 폴더");
    await mkdir(other);
    await writeFile(join(other,path),"바뀐 폴더의 동명 문서");
    await api("PUT",project+"/root",{previous:root,path:other});
    await button(path,favorites).click();
    await dialog.getByText(/연결 폴더가 바뀌었습니다/).waitFor({timeout:3000});
    assert.doesNotMatch(await dialog.innerText(),/바뀐 폴더의 동명 문서/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    await openProjectMaterials(page);
    await button(path,directory).waitFor();
    assert.equal(await recent.count(),0);
    assert.equal(await button(path,favorites).count(),0);
    await region("최근 자료").getByText(/첨부한 파일과 줄 범위/).waitFor();
    await favorites.getByText(/별표로 고정/).waitFor();
    assert.deepEqual(pageErrors,[]);
  });
}

for (const width of [1280,360]) {
  test(`결정 검색에서 근거를 첨부하고 초안 선택과 검색 위치를 복원한다 (${width}px)`, async t => {
    const {page,base,token,pageErrors}=await openBrowserWorkspace(t);
    const folder=await mkdtemp(join(tmpdir(),"ags-decision-return-"));
    t.after(()=>rm(folder,{recursive:true,force:true}));
    await cp(resolve("examples/P2-game-design"),folder,{recursive:true});
    const topic="달빛 여관 귀환", path="02-출시-결정.md";
    await writeFile(join(folder,"00-색인.md"),(topic+" 관련 검토\n").repeat(12));
    const api=async(method,route,data)=>{
      const response=await page.request.fetch(base+route,{method,data,headers:{authorization:`Bearer ${token}`}});
      assert.ok(response.ok(),route);
      return response.json();
    };
    const {id}=await api("POST","/api/projects",{name:"게임 기획"});
    const section=(await api("GET","/api/projects")).sections.find(s=>s.projectId===id);
    const root=`/api/projects/${id}/root`;
    const connected=await api("PUT",root,{previous:null,path:folder});
    const session=await api("POST","/api/sessions",{sectionId:section.id});
    const refs=()=>api("GET",`/api/sessions/${session.id}/references`);
    await page.setViewportSize({width,height:740});
    await page.reload();
    const draft=page.getByRole("textbox",{name:"메시지",exact:true});
    const text="결정 확인\n".repeat(22)+"기획안은 여기서 계속";
    await draft.fill(text);
    const position=()=>draft.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection,el.scrollTop]);
    await draft.evaluate(el=>{
      el.setSelectionRange(48,52,"backward");
      el.scrollTop=166;
    });
    const before=await position();
    assert.ok(before[3]>0);
    const calls=[];
    page.on("request",r=>{
      if (/\/(search|file|attach|entries|chat|search-comparison|memory-comparison)$/.test(r.url()))
        calls.push(r.url().split("/").pop());
    });
    const dialog=page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
    const button=(name,root=dialog)=>root.getByRole("button",{name,exact:true});
    const enter=async()=>{
      if(width<760) await openProjectMaterials(page);
      else await button("프로젝트 자료 바로가기",page).click();
      await dialog.getByRole("textbox",{name:"검색 문구"}).waitFor({timeout:3000});
      assert.equal(await button("검색").getAttribute("aria-pressed"),"true");
    };
    await enter();
    const search=dialog.getByRole("textbox",{name:"검색 문구"});
    await search.and(page.locator(":focus")).waitFor({timeout:3000});
    await page.keyboard.insertText(topic);
    const filter=dialog.getByRole("checkbox",{name:"대소문자 구분"});
    await filter.check();
    await button("파일 검색").click();
    const hit=button("79–80줄 함께 열기");
    const list=dialog.getByRole("region",{name:"검색 결과 목록"});
    await hit.focus();
    const top=await list.evaluate(el=>el.scrollTop);
    assert.ok(top>0);
    await hit.press("Enter");
    await dialog.getByText("79–80줄 · 범위 직접 입력").waitFor();
    assert.match(await dialog.locator(".document-line[data-selected=true]").last().innerText(),/하루 한 번, 무료/);
    await button("첨부하고 초안으로").click();
    await draft.and(page.locator(":focus")).waitFor({timeout:3000});
    assert.equal(await draft.inputValue(),text);
    assert.deepEqual(await position(),before);
    assert.deepEqual((await refs()).map(r=>[r.path,r.start,r.end]),[[path,79,80]]);
    assert.deepEqual(calls,["search","file","attach"]);
    await enter();
    await hit.and(page.locator(":focus")).waitFor({timeout:3000});
    assert.equal(await filter.isChecked(),true);
    assert.equal(await search.inputValue(),topic);
    assert.equal(await hit.getAttribute("aria-current"),"true");
    assert.equal(await list.evaluate(el=>el.scrollTop),top);
    assert.deepEqual(calls,["search","file","attach"]);
    await hit.click();
    await button("81줄 선택").click();
    await writeFile(join(folder,path),"새 머리말\n"+await readFile(join(folder,path),"utf8"));
    await button("첨부하고 초안으로").click();
    await dialog.getByRole("alert").filter({hasText:"내용이 바뀌었습니다"}).waitFor();
    assert.ok(await button("첨부하고 초안으로").isDisabled());
    assert.ok(await button("첨부만").isDisabled());
    assert.equal((await refs()).length,1);
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    const other=join(folder,"다른 폴더");
    await mkdir(other);
    await api("PUT",root,{previous:connected.root,path:other});
    await enter();
    await search.and(page.locator(":focus")).waitFor({timeout:3000});
    assert.equal(await search.inputValue(),"");
    assert.equal(await hit.count(),0);
    assert.deepEqual(pageErrors,[]);
  });
}

test("프로젝트 자료는 목록 옆 공간에 따라 원문과 발췌를 확대하고 줄 범위를 유지한다", async t => {
  const {page,folder,pageErrors,calls} = await memoryComparisonWorkspace(t);
  await cp(resolve("examples/P2-game-design"),folder,{recursive:true});
  const size = (width,height=840)=>page.setViewportSize({width,height});
  await size(1366);
  await page.reload();
  await openProjectMaterials(page);
  const dialog = page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  const reader = dialog.locator(".material-reader:visible");
  const button = name=>dialog.getByRole("button",{name,exact:typeof name==="string"});
  await dialog.getByLabel("검색 문구").fill("달빛 여관 귀환");
  await button("파일 검색").click();
  await button("79–80줄 함께 열기").click();
  await reader.getByText("79–80줄 · 범위 직접 입력").waitFor();

  async function measure(width) {
    await size(width);
    return reader.locator("pre, .approved-summary").evaluate(el=>{
      const style = getComputedStyle(el);
      const menu = el.closest(".material-layout").querySelector(".material-nav button");
      return {
        menu:getComputedStyle(menu).fontSize, font:parseFloat(style.fontSize),
        line:parseFloat(style.lineHeight), padding:parseFloat(style.paddingLeft),
        width:el.getBoundingClientRect().width,
      };
    });
  }
  async function checkScale() {
    const laptop = await measure(1366), desktop = await measure(1920);
    const wide = await measure(2560), ultra = await measure(3840);
    for (const key of ["font","line","padding","width"]) {
      assert.ok(laptop[key]<desktop[key] && desktop[key]<wide[key], key);
      assert.ok(ultra[key]<=wide[key]*1.02, key);
    }
    for (const view of [laptop,desktop,wide,ultra]) {
      assert.equal(view.menu,laptop.menu);
      assert.ok(view.font>=16 && view.font<=20 && view.width<=view.font*58);
    }
    return laptop;
  }
  const split = await checkScale();
  await button("79줄 선택").click();
  await button("80줄 선택").click({modifiers:["Shift"]});
  for (const [w,h] of [[1366,768],[760,600],[759,600],[375,740],[320,640]]) {
    await size(w,h);
    assert.deepEqual(await reader.locator("[data-line][aria-pressed=true]").evaluateAll(
      els=>els.map(el=>el.dataset.line)), ["79","80"]);
    assert.ok(await reader.evaluate(el=>[el,el.querySelector("pre")].every(x=>x.scrollWidth<=x.clientWidth+1)));
    assert.ok(await reader.evaluate(el=>el.querySelector("pre").getBoundingClientRect().bottom <=
      el.querySelector(".excerpt-toolbar").getBoundingClientRect().top), w+"px 원문과 첨부 줄 분리");
    for (const name of w<760 ? ["목록으로","첨부만","첨부하고 초안으로"] : ["첨부만","첨부하고 초안으로"]) {
      assert.ok(await button(name).evaluate(el=>{
        const r=el.getBoundingClientRect();
        return r.top>=0 && r.bottom<=innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }), w+"px "+name);
    }
  }
  await button("목록으로").click();
  await button("79–80줄 함께 열기").and(page.locator(":focus")).press("Enter");
  await button("첨부만").click();
  await reader.getByText("79–80줄을 첨부했습니다.").waitFor();
  await button("첨부").click();
  await button(/02-출시-결정/).click();
  await reader.getByText(/하루 한 번, 무료/).waitFor();
  await checkScale();
  await button("구간 요약").click();
  await button(/2번째 기록/).click();
  assert.ok((await measure(1920)).font>split.font);
  await button("개념 안내도").click();
  await button(/^이동과 복귀 ·/).click();
  await button(/^달빛 여관 귀환 ·/).click();
  await button(/^승인 결정 원문 ·/).click();
  await reader.getByText(/기록한 버전/).waitFor();
  assert.ok((await measure(1366)).font>split.font, "같은 창에서도 목록 없는 원문이 더 넓다");
  assert.deepEqual(calls,[]);
  assert.deepEqual(pageErrors,[]);
});

test("프로젝트 자료의 검색·안내도·구간 요약에서 원문을 확인하고 승인한 대상만 비교한다", async t => {
  const {page,folder,pageErrors,calls,allow} = await memoryComparisonWorkspace(t);
  await cp(resolve("examples/P2-game-design"),folder,{recursive:true});
  await page.reload();
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("출시 규칙 확인 중");
  const reads = [];
  page.on("request",r=>{
    if (/\/(file|entries|search|memory-comparison|search-comparison)$/.test(r.url()))
      reads.push(r.url().split("/").pop());
  });
  const dialog = page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  const press = (name,root=dialog)=>root.getByRole("button",{name,exact:typeof name==="string"}).click({timeout:4000});
  await press("프로젝트 자료 바로가기",page);
  await dialog.getByLabel("검색 문구").and(page.locator(":focus")).waitFor({timeout:3000});
  const query = dialog.getByLabel("검색 문구");
  const topic = "달빛 여관 귀환";
  await query.fill(topic);
  assert.deepEqual(reads,[]);
  await press("파일 검색");
  const hit = dialog.locator(".workspace-search li").filter({hasText:"승인 결정:"});
  await press("79–80줄 함께 열기",hit);
  const reader = dialog.locator(".material-reader:visible");
  await reader.getByText("79–80줄 · 범위 직접 입력").waitFor();
  await reader.getByText(/검색한 버전 [a-f0-9]{8}/).waitFor();
  assert.match(await reader.innerText(),/하루 한 번, 무료/);
  assert.deepEqual(reads,["search","file"]);
  await press("첨부만",reader);
  await reader.getByText("79–80줄을 첨부했습니다.").waitFor();

  await press("개념 안내도");
  await press(/^이동과 복귀 ·/);
  await press(/^달빛 여관 귀환 ·/);
  await press(/^승인 결정 원문 ·/);
  await dialog.getByText(/기록한 버전 [a-f0-9]{8}/).waitFor();
  await dialog.getByLabel("지식 문서").getByText("79–80줄 · 범위 직접 입력").waitFor();
  await press("구간 요약");
  await press(/2번째 기록/);
  await press("원본 대화 열기");
  const original = page.getByRole("dialog",{name:"요약의 원본 대화"});
  await original.getByText("로컬 원문 2",{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await original.waitFor({state:"hidden"});
  await press("검색");
  assert.equal(await query.inputValue(),topic);
  await press("첨부 발췌");
  await dialog.getByRole("textbox",{name:"비교 질문"}).fill(topic);
  await dialog.getByRole("checkbox",{name:/02-출시-결정/}).check();
  assert.deepEqual(calls,[]);
  allow();
  await press("승인하고 검색 비교");
  const results=dialog.locator(".comparison-results:visible");
  await results.getByRole("heading",{name:"문구 일치"}).waitFor();
  assert.equal(calls.length,1);
  assert.equal(calls[0].length,2);
  assert.match(calls[0][1],/승인 결정:/);
  await press(/79–80줄 원문 열기/,results.locator("ol"));
  const source=page.getByRole("dialog",{name:"근거 원문",exact:true});
  await source.getByRole("heading",{name:"기록한 근거 · 79–80줄"}).waitFor();
  await page.keyboard.press("Escape");

  await page.setViewportSize({width:360,height:740});
  await press("섹션 기억");
  await dialog.getByRole("textbox",{name:"비교 질문"}).fill("최근 기록");
  await dialog.getByRole("checkbox",{name:/2번째 기록/}).check();
  assert.equal(calls.length,1);
  await press("승인하고 기억 비교");
  await results.getByRole("heading",{name:"최근성 반영순"}).waitFor();
  assert.match(await results.innerText(),/의미 유사도순/);
  assert.match(await results.innerText(),/최근성 \+/);
  assert.equal(calls.length,2);
  assert.equal(calls[1].length,2);
  assert.match(calls[1][1],/^2번째 기록/);
  assert.deepEqual(reads.filter(p=>p==="search-comparison" || p==="search"),["search","search-comparison"]);
  await press("원본 대화 열기",results.locator("ol").last());
  await original.getByText("로컬 원문 2",{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await original.waitFor({state:"hidden"});
  await press("첨부 발췌");
  await results.getByRole("heading",{name:"문구 일치"}).waitFor();
  assert.equal(await dialog.getByRole("textbox",{name:"비교 질문"}).inputValue(),topic);
  await press("파일 내용");
  await press("목록으로");
  await hit.locator(":focus").waitFor();
  await press("구간 요약");
  await press("목록으로");
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await press("개념 안내도");
  await dialog.getByLabel("지식 문서").getByText("79–80줄 · 범위 직접 입력").waitFor();
  await press("81줄 선택");
  await press("지식 발췌 추가");
  await dialog.getByText("81–81줄을 첨부했습니다.").waitFor();
  await press("이전 문서");
  await dialog.getByRole("button",{name:/^승인 결정 원문 ·/}).waitFor();
  // Removing a previously compared excerpt must not disable comparison of the remaining one.
  await press("첨부");
  await press(/02-출시-결정.*79–80줄/);
  await press("첨부 빼기");
  await dialog.getByRole("button",{name:/02-출시-결정.*81–81줄/}).waitFor({timeout:3000});
  await press("검색");
  await press("첨부 발췌");
  await dialog.getByRole("checkbox",{name:/81–81줄/}).check();
  assert.equal(await dialog.getByRole("textbox",{name:"비교 질문"}).inputValue(),topic);
  assert.ok(await dialog.getByRole("button",{name:"승인하고 검색 비교"}).isEnabled());
  assert.equal(await results.count(),0);
  await page.keyboard.press("Escape");
  assert.equal(await draft.inputValue(),"출시 규칙 확인 중");
  assert.equal(calls.length,2);
  await openProjectMaterials(page);
  await press("구간 요약");
  await press("구간 요약 작성");
  await dialog.waitFor({state:"hidden"});
  await page.getByRole("button",{name:"구간 요약 검색 비교"}).waitFor({timeout:3000});
  assert.equal(await draft.inputValue(),"출시 규칙 확인 중");
  assert.deepEqual(pageErrors,[]);
});

test("펼친 기억 비교의 실패 원인을 즉시 보여주고 호출 기록에는 안전한 진단만 남긴다", {timeout:60_000}, async t => {
  const {page,api,pageErrors,open} = await memoryComparisonWorkspace(t);
  await api("PUT","settings/call-logs",{enabled:true});
  for (const [width,height] of [[1280,860],[360,740]]) {
    const dialog = await open(width,height);
    const response = page.waitForResponse(r=>r.url().endsWith("/memory-comparison") && r.request().method()==="POST");
    await dialog.getByRole("button",{name:"승인하고 기억 비교"}).click();
    assert.deepEqual(await (await response).json(),{error:"provider_auth",stage:"batch"});
    await visibleComparisonError(dialog,/일괄 임베딩 실패.*접근 권한/);
    assert.equal(await dialog.getByRole("checkbox",{checked:true}).count(),3);
  }
  const logs = (await (await api("GET","call-logs/export")).json()).filter(l=>l.kind==="embedding");
  assert.equal(logs.length,2);
  assert.doesNotMatch(JSON.stringify(logs),/질문 원문|승인 원문|upstream-private/);
  await page.setViewportSize({width:1280,height:860});
  await page.reload();
  await page.getByRole("button",{name:"기록",exact:true}).click();
  const detail = page.getByRole("region",{name:"호출 상세"});
  await detail.getByText(/실패 · HTTP 403/).waitFor();
  await detail.getByText(/일괄 임베딩 실패.*접근 권한/).waitFor();
  await detail.locator("pre").filter({hasText:"PERMISSION_DENIED"}).waitFor();
  assert.deepEqual(pageErrors,[]);
});

for (const [width,height] of [[1280,860],[360,740]]) {
  test(`펼친 기억 비교 재시도 후 첫 결과를 보여 주고 원문을 닫으면 읽던 순위로 돌아온다 (${width}px)`, async t => {
    const {page,pageErrors,open,calls,allow} = await memoryComparisonWorkspace(t);
    const dialog = await open(width,height);
    const approve = dialog.getByRole("button",{name:"승인하고 기억 비교"});
    await approve.click();
    await visibleComparisonError(dialog,/일괄 임베딩 실패.*접근 권한/);
    allow();
    await approve.click();
    const heading = dialog.getByRole("heading",{name:"의미 유사도순"});
    const lists = dialog.locator(".comparison-results ol");
    const first = lists.first().getByRole("listitem").first();
    await first.waitFor();
    // 클릭이나 포커스 조작으로 자동 스크롤되기 전에 제목과 첫 항목 전체가 보이는지 확인한다.
    for (const row of [heading,first]) {
      assert.ok(await row.evaluate(el=>{
        const box = el.getBoundingClientRect(), viewport = el.closest("dialog").getBoundingClientRect();
        return box.top >= Math.max(0,viewport.top) && box.bottom <= Math.min(innerHeight,viewport.bottom) &&
          box.left >= Math.max(0,viewport.left) && box.right <= Math.min(innerWidth,viewport.right);
      }),"검색 결과가 대화상자 안에 보여야 합니다.");
    }
    assert.ok(await heading.evaluate(el=>document.activeElement===el));
    assert.equal(await dialog.getByRole("alert").count(),0);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1],calls[0]);
    const source = page.getByRole("dialog",{name:"요약의 원본 대화"});
    for (const [item,keyboard] of [[first,true],[lists.last().getByRole("listitem").last(),false]]) {
      const opener = item.getByRole("button",{name:"원본 대화 열기"});
      const index = (await item.innerText()).match(/(\d+)번째 기록/)[1];
      if (keyboard) {
        await page.keyboard.press("Tab");
        assert.ok(await opener.evaluate(el=>document.activeElement===el));
      } else await opener.scrollIntoViewIfNeeded();
      const position = await dialog.evaluate(el=>el.scrollTop);
      if (keyboard) await page.keyboard.press("Enter");
      else await opener.click();
      await source.getByText(`로컬 원문 ${index}`,{exact:true}).waitFor();
      if (keyboard) await page.keyboard.press("Escape");
      else await source.getByRole("button",{name:"요약의 원본 대화 닫기"}).click();
      await source.waitFor({state:"hidden"});
      assert.ok(await opener.evaluate(el=>document.activeElement===el));
      assert.equal(await dialog.evaluate(el=>el.scrollTop),position);
      assert.equal(await dialog.getByLabel("비교 질문").inputValue(),"질문 원문");
      assert.equal(await dialog.getByRole("checkbox",{checked:true}).count(),3);
      assert.equal(await dialog.locator("fieldset pre").count(),3);
      assert.equal(calls.length,2);
    }
    assert.deepEqual(pageErrors,[]);
  });
}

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
  const catalog=await api("PUT",`/api/settings/extensions/${ranker.id}`,{enabled:true,approved:true,digest:ranker.digest});
  const submitRanking=async endpoint=>{
    const plan={scope,ids:rankConsent.ids,input:rankConsent.input,digest:ranker.digest,
      activation:catalog.find(row=>row.id===ranker.id).activation};
    const {ticket}=await api("POST",endpoint+"/prepare",plan);
    return send("POST",endpoint,{...plan,approved:true,ticket});
  };
  assert.equal((await send("POST",comparePath,{...consent,approved:false})).status(),400);
  const other = await api("POST",`/api/projects/${project.id}/sections`,{name:"다른 섹션"});
  const separate = await api("POST","/api/sessions",{sectionId:other.id});
  assert.equal((await send("POST",`/api/sessions/${separate.id}/memory-comparison`,consent)).status(),409);
  assert.equal((await submitRanking(`/api/sessions/${separate.id}/extensions/${ranker.id}/memory-rank`)).status(),409);
  await page.evaluate(id => sessionStorage.setItem("ags-session",id),session.id);
  await page.reload();
  await openPanelPage(page, "구간 요약");
  await page.getByRole("button",{name:"구간 요약 검색 비교"}).click();
  const dialog = page.getByRole("dialog",{name:"구간 요약 검색 비교"});
  await dialog.getByLabel("비교 질문").fill(query);
  await dialog.getByRole("checkbox",{name:new RegExp(old)}).check();
  await dialog.getByRole("checkbox",{name:new RegExp(fresh)}).check();
  assert.equal(calls.length,0);
  const approve = dialog.getByRole("button",{name:"승인하고 기억 비교"});
  await dialog.getByLabel("비교 질문").fill("일요일");
  const local = dialog.getByRole("button",{name:"선택한 요약으로 낱말 순위 실행"});
  const ranked = dialog.locator("li").filter({hasText:"순위 점수"});
  for (const scores of [[1],[1,1.1]]) {
    await page.route(base+rankPath,r=>{
      const {ids}=r.request().postDataJSON();
      const rows=scores.map((value,i)=>({id:ids[i],value}));
      return r.fulfill({json:{protocol:1,rows,sources:{}}});
    },{times:1});
    await local.click();
    await dialog.getByRole("alert").filter({hasText:"결과 확인 실패"}).waitFor();
    assert.equal(await ranked.count(),0);
  }
  await local.click();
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
  assert.ok(await dialog.getByRole("heading",{name:"의미 유사도순"}).evaluate(el=>document.activeElement===el));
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
  assert.equal((await submitRanking(rankPath)).status(),409);
  await approve.click();
  await dialog.getByRole("alert").filter({hasText:"선택한 기억"}).waitFor();
  await api("PUT","/api/settings/section-memory",{enabled:false});
  assert.equal((await send("POST",comparePath,consent)).status(),409);
  assert.equal((await submitRanking(rankPath)).status(),409);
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
  await openPanelPage(page, "지식 안내도");
  await guidePanel.getByRole("region",{name:"지식 문서"}).getByText("INDEX.md",{exact:true}).waitFor();
  await guidePanel.getByRole("button",{name:/^이동과 복귀 ·/}).waitFor();
  assert.deepEqual(directoryReads,[]);
  page.off("request",trackDirectory);
  assert.equal(await guidePanel.getByLabel("프로젝트 선택").count(),0);
  assert.equal((await guidePanel.boundingBox()).x,attachmentBounds.x);
  await openPanelPage(page, "첨부 자료");
  await openPanelPage(page, "독립 검토");
  await page.getByRole("dialog", {name:"독립 검토",exact:true}).waitFor();
  await openPanelPage(page, "첨부 자료");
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
  const grant = page.getByRole("button", {name:"이번 전송에 허용"});
  const badge = page.getByRole("button", {name:"폴더 읽기 · 1회 허용 · 로컬 폴더 조회"});
  await openFolderReadOptions(page);
  await page.getByText(/문구 검색은 “검색어”/).waitFor();
  await grant.click();
  await badge.waitFor();
  const question = "“인쇄본”을 언제 어디로 옮겼는지 찾아줘";
  const input = page.getByRole("textbox", { name: "메시지", exact: true });
  await input.fill(question);
  await input.press("Enter");
  const turn = page.getByRole("article").filter({ has: page.getByText(question, { exact: true }) });
  await turn.getByText(/원문 · notes\/register\.md · 5줄\s+11월 9일 · 인쇄본을 자료실로 이관했다\./).waitFor();
  await checkFolderStatus(page);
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
  await badge.waitFor();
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

// Playwright의 자동 스크롤이 버튼 가림을 감추지 않도록 클릭 전에 검사한다.
async function assertStudioVisible(locator) {
  const visible = await locator.evaluate(el => {
    const {left,right,top,bottom} = el.getBoundingClientRect();
    return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight &&
      el.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2));
  });
  assert.ok(visible, await locator.innerText()+" / "+JSON.stringify(locator.page().viewportSize()));
}

async function studioTextSize(locator) {
  return locator.evaluate(el=>{
    const style = getComputedStyle(el);
    return {
      font: parseFloat(style.fontSize), line: parseFloat(style.lineHeight),
      width: el.getBoundingClientRect().width, padding: parseFloat(style.paddingLeft),
    };
  });
}

function assertStudioScale([laptop,desktop,large,ultra]) {
  for (const key of ["font","line","width","padding"]) {
    assert.ok(laptop[key]<desktop[key] && desktop[key]<large[key], key+" should grow");
    if (key!=="width") assert.ok(ultra[key]<=large[key]*1.02, key+" should level off");
  }
  for (const view of [laptop,desktop,large,ultra]) {
    assert.ok(view.font>=16 && view.font<=20 && view.width<=view.font*40+1);
  }
}

test("미디어 작업실은 폭에 맞춰 초안과 결과·기록을 전환하고 입력과 선택을 유지한다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button",{name:"미디어 작업실",exact:true}).click();
  const studio = page.getByRole("dialog",{name:"미디어 작업실"});
  const button = name=>studio.getByRole("button",{name,exact:true});
  const resize = width=>page.setViewportSize({width,height:740});
  const prompt = studio.getByLabel("이미지 프롬프트");
  await prompt.fill("전시 포스터");
  const panels = async expected=>{
    const visible = await studio.locator(".image-columns > section:visible").evaluateAll(els=>els.map(el=>el.getAttribute("aria-label")));
    assert.deepEqual(visible,expected);
    assert.ok(await studio.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  };
  const draft="이미지 초안",result="결과 미리보기",history="생성 기록";
  await page.setViewportSize({width:1366,height:768});
  assert.ok(await prompt.evaluate(el=>el.getBoundingClientRect().bottom<=
    el.closest(".studio-editor").querySelector(".studio-confirm").getBoundingClientRect().top));
  for (const width of [1201,1200,1199,980,979,841,840,839,360]) {
    await resize(width);
    await panels(width>=1200 ? [draft,result,history] : width>=840 ? [draft,result] : [draft]);
    await assertStudioVisible(button("보낼 내용 확인"));
  }
  await button("기록").click();
  await studio.getByLabel("선별 상태").selectOption("favorite");
  await resize(840);
  await panels([draft,history]);
  await button("결과 보기").press("Enter");
  await panels([draft,result]);
  await button("생성 기록 보기").click();
  await panels([draft,history]);
  await prompt.focus();
  await panels([draft,history]);
  await resize(839);
  await panels([draft]);
  assert.ok(await prompt.evaluate(el=>document.activeElement===el));
  await resize(840);
  await panels([draft,history]);
  await resize(1200);
  await panels([draft,result,history]);
  assert.equal(await studio.getByLabel("선별 상태").inputValue(),"favorite");
  assert.equal(await prompt.inputValue(),"전시 포스터");
  await prompt.focus();
  await resize(839);
  await panels([draft]);
  assert.ok(await prompt.evaluate(el=>document.activeElement===el));
  assert.deepEqual(pageErrors,[]);
});

test("미디어 작업실은 작은 높이에서도 초안 확인과 유료 승인·복귀를 가리지 않는다", {timeout:45_000}, async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  for (const provider of ["openai","gemini"]) {
    const response = await page.request.put(base+"/api/settings/connections/"+provider, {
      headers:{authorization:"Bearer "+token}, data:{revision:0,baseUrl:"",defaultModel:"",key:"fixture"},
    });
    assert.ok(response.ok());
  }
  const button = name => page.getByRole("button",{name,exact:true});
  await button("첫 대화 시작").click();
  await page.getByRole("textbox",{name:"메시지",exact:true}).waitFor();
  await button("미디어 작업실").click();
  const studio = page.getByRole("dialog",{name:"미디어 작업실",exact:true});
  const check = button("보낼 내용 확인");
  for (const label of ["이미지","영상"]) {
    await studio.getByRole("tab",{name:label,exact:true}).click();
    const prompt = page.getByLabel(label+" 프롬프트");
    await prompt.waitFor();
    for (const [width,height] of [[1280,800],[1164,727],[1024,640],[980,740],[979,740],[640,400],[360,780]]) {
      await page.setViewportSize({width,height});
      await assertStudioVisible(check);
    }
    const text = (label+" 작업실의 긴 장면 설명\n").repeat(60);
    await prompt.fill(text);
    const sizes = [];
    for (const width of [1366,1920,2560,3840]) {
      await page.setViewportSize({width,height:900});
      const size = await studioTextSize(prompt);
      sizes.push(size);
      await assertStudioVisible(check);
      await check.click();
      const preview = studio.locator(".studio-draft .image-preview pre");
      assert.equal(await preview.textContent(),text.trim());
      const sent = await studioTextSize(preview);
      assert.equal(sent.font,size.font);
      assert.equal(sent.line,size.line);
      assert.ok(Math.abs(sent.width-size.width)<=1);
      await assertStudioVisible(button("확인하고 "+label+" 생성"));
      await button("다시 편집").click();
      assert.equal(await prompt.inputValue(),text);
    }
    assertStudioScale(sizes);
    // At 840px the result moves alongside the editor, leaving less room to write.
    await page.setViewportSize({width:839,height:740});
    const single = await studioTextSize(prompt);
    await page.setViewportSize({width:840,height:740});
    assert.ok((await studioTextSize(prompt)).font<single.font);
    for (const [width,height] of [[980,740],[640,400],[320,640]]) {
      await page.setViewportSize({width,height});
      await assertStudioVisible(check);
      const before = await check.boundingBox();
      await check.click();
      const approve = button("확인하고 "+label+" 생성");
      await assertStudioVisible(studio.getByText("확인하면 유료로 한 번 생성합니다."));
      await assertStudioVisible(button("다시 편집"));
      await assertStudioVisible(approve);
      // 확인을 연달아 눌러도 같은 위치에서 유료 생성이 실행되면 안 된다.
      const after = await approve.boundingBox();
      assert.ok(before.x+before.width <= after.x || after.y+after.height <= before.y);
      await button("다시 편집").click();
      await prompt.and(page.locator(":focus")).waitFor({timeout:3000});
      assert.equal(await prompt.inputValue(),text);
      await assertStudioVisible(check);
    }
  }
  assert.deepEqual(pageErrors,[]);
});

test("답변 도구는 한 줄에 남고 더보기에서 선택 구절을 제작 초안으로만 넘긴다", async t=>{
  const {page,pageErrors}=await openBrowserWorkspace(t);
  const button=(name,root=page)=>root.getByRole("button",{name,exact:true});
  await button("첫 대화 시작").click();
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("첫 문장입니다. 바다가 보이는 창가에서.");
  await draft.press("Enter");
  const article=page.getByRole("article").first();
  const more=button("답변 더보기",article);
  const menu=article.getByRole("menu",{name:"답변 더보기"});
  await button("답변 복사",article).waitFor();
  await draft.fill("쓰던 초안");
  const requests=[];
  page.on("request",r=>{
    const path=new URL(r.url()).pathname;
    if (r.method()==="POST" && !path.endsWith("/context-preview")) requests.push(path);
  });
  for(const width of [1440,1000,375,320]){
    await page.setViewportSize({width,height:640});
    const row=article.locator(".reply-actions");
    assert.equal(await row.getByRole("button").count(),3);
    const controls=await Promise.all(["답변 복사","문장 독립 검토","답변 더보기"].map(name=>button(name,article).boundingBox()));
    for (const box of controls) {
      assert.equal(box.y,controls[0].y);
      assert.ok(box.x>=0 && box.x+box.width<=width);
      if(width<=375) assert.ok(box.height>=44 && box.width>=44);
    }
    await more.press("Enter");
    const listen=menu.getByRole("menuitem",{name:"답변 읽어주기"});
    await listen.and(page.locator(":focus")).waitFor({timeout:3000});
    const area=await menu.boundingBox();
    assert.ok(area.x>=0 && area.x+area.width<=width && area.y>=0 && area.y+area.height<=640);
    await page.keyboard.press("ArrowDown");
    await menu.getByRole("menuitem",{name:"미디어 제작"}).and(page.locator(":focus")).waitFor({timeout:3000});
    await page.keyboard.press("Escape");
    await more.and(page.locator(":focus")).waitFor({timeout:3000});
  }
  await article.locator(".reply").evaluate(el=>{
    const text=el.firstChild;
    const excerpt="바다가 보이는 창";
    const start=text.textContent.indexOf(excerpt);
    window.getSelection().setBaseAndExtent(text,start+excerpt.length,text,start);
  });
  await chooseReplyAction(article,"미디어 제작");
  const source=page.getByLabel("제작 초안에 넣을 내용");
  assert.equal(await source.inputValue(),"바다가 보이는 창");
  await page.keyboard.press("Escape");
  await more.and(page.locator(":focus")).waitFor({timeout:3000});
  await chooseReplyAction(article,"답변 읽어주기");
  await button("답변 읽어주기 닫기").click();
  await more.and(page.locator(":focus")).waitFor({timeout:3000});
  await more.click();
  await draft.click();
  await menu.waitFor({state:"hidden"});
  assert.equal(await draft.inputValue(),"쓰던 초안");
  assert.deepEqual(requests,[]);
  await draft.fill("다른 답변의 첫 문장입니다.");
  await draft.press("Enter");
  const next=page.getByRole("article").nth(1);
  const nextMore=button("답변 더보기",next);
  await nextMore.waitFor();
  await article.locator(".reply").evaluate(el=>window.getSelection().selectAllChildren(el));
  // A fast End key must not be swallowed by delayed initial focus.
  assert.equal(await nextMore.evaluate(el=>{
    el.click();
    return document.activeElement.textContent;
  }),"답변 읽어주기");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  assert.match(await source.inputValue(),/다른 답변의 첫 문장/);
  assert.deepEqual(pageErrors,[]);
});

test("미디어 작업실은 직접 고른 탭만 기억하고 제작 바로가기에서 원래 버튼으로 돌아온다", async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:`Bearer ${token}`};
  const chat = await (await page.request.post(`${base}/api/sessions`,{headers,data:{provider:"mock",model:""}})).json();
  const sent = await page.request.post(`${base}/api/sessions/${chat.id}/chat`,{headers,data:{message:"홍보물 제작"}});
  assert.ok(sent.ok());
  await page.reload();
  const button = name => page.getByRole("button",{name,exact:true});
  const studio = page.getByRole("dialog",{name:"미디어 작업실",exact:true});
  const selected = name => studio.getByRole("tab",{name,exact:true,selected:true});
  const launcher = button("미디어 작업실");
  const focused = element => element.and(page.locator(":focus")).waitFor();
  await button("홍보물 제작").click();
  await launcher.click();
  await studio.getByText("연결된 대화 · 홍보물 제작").waitFor({timeout:3000});
  await selected("이미지").press("ArrowRight");
  await focused(selected("영상"));
  await page.getByLabel("영상 프롬프트").fill("보존할 영상 초안");
  await page.keyboard.press("Escape");
  await focused(launcher);
  await chooseReplyAction(page,"미디어 제작");
  await page.getByLabel("제작 초안에 넣을 내용").fill("초대장");
  await button("이미지 초안에 추가").click();
  await selected("이미지").waitFor();
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),"초대장");
  await button("미디어 작업실 닫기").click();
  await focused(button("답변 더보기"));
  await launcher.click();
  await selected("영상").waitFor();
  assert.equal(await page.getByLabel("영상 프롬프트").inputValue(),"보존할 영상 초안");
  await page.setViewportSize({width:375,height:812});
  await page.keyboard.press("Escape");
  await focused(button("대화 목록 열기"));
  await openSidebar(page);
  await launcher.click();
  await selected("영상").waitFor();
  await studio.getByRole("tab",{name:"이미지",exact:true}).click();
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),"초대장");
  await button("미디어 작업실 닫기").click();
  await focused(launcher);
  await launcher.click();
  await selected("이미지").waitFor();
  assert.deepEqual(pageErrors,[]);
});

test("미디어 초안은 종류·대화별로 복원하고 연결이 바뀌면 다시 확인한다", {timeout:60_000}, async t => {
  const {page,base,token,stop,start,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:`Bearer ${token}`};
  const button = name => page.getByRole("button",{name,exact:true});
  const tab = name => page.getByRole("tab",{name,exact:true});
  const image = page.getByLabel("이미지 프롬프트");
  const video = page.getByLabel("영상 프롬프트");
  const connect = async revision => {
    const r = await page.request.put(`${base}/api/settings/connections/openai`, {
      headers, data:{revision,baseUrl:"",defaultModel:"",key:`fixture-${revision}`},
    });
    assert.ok(r.ok());
    return (await r.json()).view.revision;
  };
  const revision = await connect(0);
  const sends = [];
  page.on("request", r => {
    if (r.method() === "POST" && /\/api\/(images|videos)$/.test(r.url())) sends.push(r.url());
  });
  await button("첫 대화 시작").click();
  await page.getByRole("textbox",{name:"메시지",exact:true}).fill("쓰던 대화");
  await button("미디어 작업실").click();
  const studio = page.getByRole("dialog",{name:"미디어 작업실",exact:true});
  await studio.getByRole("tab",{name:"이미지",exact:true}).waitFor();
  assert.doesNotMatch(await studio.innerText(),/새 대화/);
  await page.getByLabel("이미지 모델",{exact:true}).selectOption("gpt-image-2");
  await image.fill("인쇄용 포스터");
  await button("미디어 작업실 닫기").click();
  await button("미디어 작업실").click();
  await image.waitFor();
  assert.equal(await image.inputValue(),"인쇄용 포스터");
  await tab("영상").click();
  await video.fill("창문으로 들어오는 빛");
  await tab("이미지").click();
  assert.equal(await page.getByLabel("이미지 모델",{exact:true}).inputValue(),"gpt-image-2");
  await button("보낼 내용 확인").click();
  await button("확인하고 이미지 생성").waitFor();
  await tab("이미지").press("ArrowRight");
  await tab("영상").and(page.locator(":focus")).waitFor();
  await tab("영상").press("ArrowLeft");
  assert.equal(await button("확인하고 이미지 생성").count(),0);
  await button("보낼 내용 확인").click();
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("textbox",{name:"메시지",exact:true}).inputValue(),"쓰던 대화");
  await button("＋ 새 대화").click();
  await page.waitForFunction(() => document.querySelectorAll(".session-row").length === 2);
  await button("미디어 작업실").click();
  await tab("영상").click();
  assert.equal(await video.inputValue(),"");
  await video.fill("둘째 대화");
  await button("미디어 작업실 닫기").click();
  await page.locator(".session-row:not(:has([aria-current])) .session-link").click();
  await connect(revision);
  await stop(); await start(Number(new URL(base).port)); await page.reload();
  await page.setViewportSize({width:375,height:812});
  await openSidebar(page);
  await button("미디어 작업실").click();
  assert.equal(await video.inputValue(),"창문으로 들어오는 빛");
  await tab("이미지").click();
  await page.getByText(/연결이 바뀌었습니다/).waitFor();
  assert.equal(await image.inputValue(),"인쇄용 포스터");
  assert.equal(await button("확인하고 이미지 생성").count(),0);
  assert.ok(await button("보낼 내용 확인").isDisabled());
  if (process.platform === "win32") {
    await button("OpenAI 연결 설정 · 키 등록됨").waitFor();
  } else {
    // Supplied keys only live in server memory outside Windows. Reconnect from the restored draft.
    await button("OpenAI 연결 설정 · 키 재입력 필요").click();
    await page.getByLabel("API 키",{exact:true}).fill("fixture-after-restart");
    await button("연결 저장").click();
    await button("OpenAI 연결 설정 · 키 등록됨").waitFor();
    assert.ok(await button("보낼 내용 확인").isDisabled());
    assert.equal(await image.inputValue(),"인쇄용 포스터");
  }
  await button("변경 확인").click();
  await button("보낼 내용 확인").click();
  assert.equal(await page.locator(".image-preview pre").innerText(),"인쇄용 포스터");
  await button("다시 편집").click();
  await studio.getByRole("button",{name:"기록",exact:true}).click();
  await page.getByText("생성 기록이 없습니다.").waitFor();
  await button("결과").click();
  await page.getByRole("heading",{name:"결과 미리보기"}).waitFor();
  await button("초안").click();
  assert.ok(await studio.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button("초안 지우기").click();
  await button("지우기 확인").click();
  assert.equal(await image.inputValue(),"");
  await tab("영상").click();
  assert.equal(await video.inputValue(),"창문으로 들어오는 빛");
  await tab("이미지").click();
  assert.equal(await image.inputValue(),"");
  assert.deepEqual(sends,[]);
  assert.deepEqual(pageErrors,[]);
});

test("미디어 작업실에서 영상을 확인 후 한 번 생성하고 수신 중단·서버 재시작 후 MP4 재생을 지원한다", {timeout:60_000}, async t => {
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
  await button("미디어 작업실").waitFor();
  await button("미디어 작업실").click();
  await page.getByRole("tab",{name:"영상",exact:true}).click();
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
  await button("미디어 작업실 닫기").click();
  await button("미디어 작업실").click();
  await page.getByRole("button",{name:/^결과 열기 · /}).click();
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
  await page.setViewportSize({width:320,height:650});
  await openSidebar(page);
  await button("미디어 작업실").click();
  const studio = page.getByRole("dialog",{name:"미디어 작업실"});
  await studio.getByRole("button",{name:"기록",exact:true}).click();
  await studio.getByLabel("기록 범위").selectOption({label:"소속 정보 없음"});
  await page.getByRole("button",{name:/^결과 열기 · /}).click();
  await loaded();
  assert.ok(await player.isVisible());
  assert.ok(await studio.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.equal(requests.length,3); assert.equal(downloads,1);
  assert.ok(keys.every(key => key === "synthetic-video"));
  assert.deepEqual(pageErrors,[]);
});

test("열린 작업 목록에서 영상 실패를 확인하고 연결 변경 뒤에는 이전 재실행 승인을 거절한다", {timeout:60_000},async t=>{
  const reply = Promise.withResolvers();
  let calls = 0;
  const fixture = createServer(async (req,res)=>{
    calls++; req.resume();
    await reply.promise; res.writeHead(503).end();
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(()=>{reply.resolve(); fixture.closeAllConnections(); fixture.close();});
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:"Bearer "+token};
  const register = async revision=>{
    const response = await page.request.put(base+"/api/settings/connections/gemini",{headers,
      data:{revision,defaultModel:"fixture",key:"fixture-"+revision,baseUrl:""}});
    assert.ok(response.ok());
    return (await response.json()).view.revision;
  };
  const revision = await register(0);
  const button = name=>page.getByRole("button",{name,exact:true});
  await button("미디어 작업실").click();
  await page.getByRole("tab",{name:"영상",exact:true}).click();
  await page.getByLabel("영상 프롬프트").fill("바람에 펄럭이는 깃발");
  await page.getByLabel("영상 길이").selectOption("11");
  await page.getByLabel("영상 해상도").selectOption("4k");
  await button("보낼 내용 확인").click(); await button("확인하고 영상 생성").click();
  await page.getByRole("tab",{name:"이미지",exact:true}).click();
  await button("미디어 작업실 닫기").click(); await button("작업 목록").click();
  const list = page.getByRole("list",{name:"이미지·영상 생성"});
  await list.getByRole("button",{name:/영상 · 생성 중/}).waitFor();
  reply.resolve();
  await list.getByRole("button",{name:/영상 · 생성 실패/}).click();
  await button("재실행 검토").click();
  const studio = page.getByRole("dialog",{name:"미디어 작업실"});
  await studio.locator(".image-preview").getByText("바람에 펄럭이는 깃발").waitFor();
  assert.match(await studio.locator(".image-preview").innerText(),/11초 · 4K \(확대\) · 16:9/);
  await register(revision);
  const originalSize = page.viewportSize();
  await page.setViewportSize({width:640,height:400});
  await assertStudioVisible(button("재실행 취소"));
  await assertStudioVisible(button("확인하고 영상 재실행"));
  await assertStudioVisible(studio.getByText(/한 번 더 결제/));
  await button("확인하고 영상 재실행").click();
  await assertStudioVisible(studio.getByText(/공급자 연결이 바뀌었습니다/));
  await page.setViewportSize(originalSize);
  assert.equal(calls,1);
  const jobs = await (await page.request.get(base+"/api/videos",{headers})).json();
  assert.deepEqual(jobs.map(job=>job.status),["failed"]);
  await button("미디어 작업실 닫기").click();
  await button("작업 목록").and(page.locator(":focus")).waitFor();
  await button("미디어 작업실").click();
  await studio.getByRole("tab",{name:"이미지",selected:true}).waitFor();
  assert.deepEqual(pageErrors,[]);
});

test("작업 목록에서 생성 상태를 보고 수신 중단 후 새 승인으로만 재실행하며 초안을 보존한다", {timeout:75_000},async t=>{
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const calls = [];
  const running = Promise.withResolvers();
  const fixture = createServer(async (req,res)=>{
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(req.url);
    if (calls.length === 1) { running.resolve(); return; }
    if (calls.length === 2) { res.writeHead(503).end(); return; }
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:[{b64_json:png}]}));
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(()=>{ fixture.closeAllConnections(); fixture.close(); });
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:"Bearer "+token};
  const api = (method,path,data)=>page.request.fetch(base+path,{method,headers,data});
  const button = name=>page.getByRole("button",{name,exact:true});
  const list = page.getByRole("dialog",{name:"작업 목록"});
  const tasks = list.getByRole("list",{name:"이미지·영상 생성"});
  const studio = page.getByRole("dialog",{name:"미디어 작업실"});
  const prompt = "먼 산에 눈이 내린다. ".repeat(15)+"원문 끝";
  const input = page.getByLabel("이미지 프롬프트");
  const post = ()=>page.waitForRequest(r=>r.method()==="POST" && r.url().endsWith("/api/images"));
  const session = await (await api("POST","/api/sessions",{provider:"mock",model:""})).json();
  await api("POST","/api/sessions/"+session.id+"/chat",{message:"전시 기획 원본"});
  await api("PUT","/api/settings/connections/openai",{revision:0,defaultModel:"fixture",key:"fixture",baseUrl:""});
  await page.reload();
  await button("전시 기획 원본").click(); await button("미디어 작업실").click();
  await studio.getByRole("radio",{name:"세로 9:16"}).check({timeout:3000});
  await studio.getByLabel("이미지 품질").selectOption("xhigh");
  await studio.getByLabel("이미지 해상도").selectOption("1728x3072");
  await input.fill(prompt); await button("보낼 내용 확인").click();
  const first = post();
  await button("확인하고 이미지 생성").click();
  const original = (await first).postDataJSON();
  await running.promise;
  await input.fill("다음 작업 문구");
  await button("미디어 작업실 닫기").click();
  await button("＋ 새 대화").click();
  await page.waitForFunction(id=>sessionStorage.getItem("ags-session") !== id,session.id);
  assert.equal((await (await api("GET","/api/tasks")).json()).media,undefined);
  const rows = (await (await api("GET","/api/tasks?include=media")).json()).media;
  assert.equal(rows[0].id,original.id);
  assert.deepEqual(Object.keys(rows[0]).sort(),["created","id","kind","sessionId","status","title"]);
  assert.ok(!JSON.stringify(rows).includes("원문 끝"));
  await button("작업 목록").click();
  await tasks.getByRole("button",{name:/이미지 · 생성 중/}).click();
  await studio.getByText(/공급자.*과금/).waitFor();
  assert.equal(await input.inputValue(),"다음 작업 문구");
  await button("수신 중단").click();
  await button("재실행 검토").waitFor();
  assert.equal((await api("POST","/api/images/"+original.id+"/stop")).status(),409);
  await button("미디어 작업실 닫기").click();
  await page.setViewportSize({width:390,height:780}); await reachSidebar(page);
  await button("작업 목록").click();
  await tasks.getByRole("button",{name:/이미지 · 중단됨/}).click();
  await button("재실행 검토").click();
  await studio.getByText(prompt,{exact:true}).waitFor();
  assert.match(await studio.locator(".image-preview").innerText(),/1728 × 3072/);
  assert.match(await studio.locator(".image-preview").innerText(),/품질 매우 높음/);
  assert.equal(calls.length,1);
  await button("재실행 취소").click();
  await button("재실행 검토").click();
  const retry = post();
  await button("확인하고 이미지 재실행").click();
  const body = (await retry).postDataJSON();
  assert.equal(body.approvedRetryOf,original.id);
  assert.equal(body.aspectRatio,"9:16");
  assert.deepEqual(body.options,{quality:"xhigh",size:"1728x3072"});
  for (const options of [{quality:"high",size:"1728x3072"},{quality:"xhigh"}])
    assert.equal((await api("POST","/api/images",{...body,id:crypto.randomUUID(),options})).status(),409);
  assert.equal((await api("POST","/api/images",{...body,id:crypto.randomUUID(),aspectRatio:"2:3",
    options:{quality:"xhigh",size:"2048x3072"}})).status(),409);
  assert.notEqual(body.id,original.id);
  assert.equal(body.prompt,prompt);
  assert.equal(body.session,session.id);
  await button("재실행 검토").waitFor();
  assert.equal((await api("POST","/api/images",body)).status(),202);
  assert.equal((await api("POST","/api/images",{...body,id:crypto.randomUUID(),prompt:"다른 요청",preview:"다른 요청"})).status(),409);
  assert.equal(calls.length,2);
  await button("미디어 작업실 닫기").click(); await reachSidebar(page);
  await button("작업 목록").click();
  await tasks.getByRole("button",{name:/이미지 · 생성 실패/}).click();
  await button("재실행 검토").click();
  await studio.getByRole("button",{name:"결과",exact:true}).click();
  assert.ok(await button("재실행 검토").isEnabled());
  await button("재실행 검토").click();
  await button("확인하고 이미지 재실행").click();
  await studio.locator(".studio-result img").waitFor();
  await studio.getByRole("button",{name:"초안",exact:true}).click();
  assert.equal(await input.inputValue(),"다음 작업 문구");
  assert.ok(await studio.getByRole("radio",{name:"정사각 1:1"}).isChecked());
  assert.equal(await studio.getByLabel("이미지 품질").inputValue(),"auto");
  assert.equal(await studio.getByLabel("이미지 해상도").inputValue(),"1024x1024");
  await button("미디어 작업실 닫기").click(); await reachSidebar(page);
  assert.equal(await button("작업 목록").locator(".task-count").count(),0);
  await button("작업 목록").click();
  await tasks.getByRole("button",{name:/이미지 · 완료/}).waitFor();
  assert.equal(await list.getByRole("heading").nth(1).innerText(),"이미지·영상 생성");
  assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await tasks.getByRole("button",{name:/이미지 · 완료/}).click();
  await studio.locator(".studio-result img").waitFor();
  await button("생성 정보").click();
  const info = page.getByRole("dialog",{name:"생성 정보"});
  const attempts = studio.getByRole("list",{name:"미디어 시도 이력"});
  await info.getByText("시도 이력 3건 · 완료 1건").click();
  await attempts.getByText("3차 · 완료").waitFor();
  assert.equal(await attempts.getByRole("listitem").count(),3);
  await t.waitFor(async ()=>assert.ok(await info.evaluate(el=>{
    const box = el.getBoundingClientRect();
    const row = el.querySelector("li[aria-current=true]").getBoundingClientRect();
    return row.top >= box.top && row.bottom <= box.bottom + 1;
  })));
  assert.match(await attempts.locator("[aria-current=true]").innerText(),/2차에서 재실행/);
  assert.ok(await info.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.doesNotMatch(await attempts.innerText(),/먼 산|원문 끝/);
  await button("1차 · 중단됨 열기").click();
  await button("재실행 검토").waitFor();
  assert.equal(await info.count(),0);
  await studio.getByText("시도 이력 3건 · 완료 1건").click();
  await button("2차 · 생성 실패 열기").click();
  await studio.getByRole("alert").filter({hasText:"받지 못했습니다"}).waitFor();
  await studio.getByText("시도 이력 3건 · 완료 1건").click();
  assert.match(await attempts.locator("[aria-current=true]").innerText(),/1차에서 재실행/);
  await button("3차 · 완료 열기").click();
  await studio.locator(".studio-result img").waitFor();
  await studio.getByRole("button",{name:"초안",exact:true}).click();
  assert.equal(await input.inputValue(),"다음 작업 문구");
  assert.equal(calls.length,3);
  assert.deepEqual(pageErrors,[]);
});

test("지원 종료 이미지 모델은 직접 교체하고 재승인해야 하며 이전 기록과 편집 중인 초안은 유지한다", {timeout:60_000},async t=>{
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const calls = [];
  const fixture = createServer(async (req,res)=>{
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:[{b64_json:png}]}));
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(()=>{fixture.closeAllConnections(); fixture.close();});
  const {page,base,token,pageErrors,dir,stop,start} = await openBrowserWorkspace(t,fixture.address().port,"",true);
  const headers = {authorization:"Bearer "+token};
  const imageUrl = base+"/api/images";
  const retired = "gpt-image-1-mini";
  const original = crypto.randomUUID();
  const prompt = "과거 작업의 온전한 문구";
  const settings = {model:retired,prompt,format:"PNG 1장 · 1024 × 1024",references:[]};
  await stop();
  const db = new DatabaseSync(join(dir,"sessions.sqlite"));
  try {
    for (const [title,status] of [["교체할 작업","failed"],["이전 완성작","completed"],["설정 없는 기록","failed"]]) {
      const id = title==="교체할 작업" ? original : crypto.randomUUID();
      db.prepare("INSERT INTO image_jobs VALUES(?,?,?,?,?,?,?)").run(id,"fixture",retired,title,Date.now(),status,status==="completed"?png:null);
      if (title!=="설정 없는 기록")
        db.prepare("INSERT INTO media_details(kind,jobId,settings) VALUES('image',?,?)").run(id,JSON.stringify(settings));
    }
  } finally {db.close();}
  await start(Number(new URL(base).port));
  await page.reload();
  const button = name=>page.getByRole("button",{name,exact:true});
  const studio = page.getByRole("dialog",{name:"미디어 작업실"});
  const job = title=>studio.getByRole("listitem").filter({hasText:title});
  const choice = studio.getByLabel("교체 모델",{exact:true});
  const input = studio.getByLabel("이미지 프롬프트");
  await button("미디어 작업실").click();
  await job("설정 없는 기록").getByRole("button",{name:/^작업 열기 · /}).click();
  await studio.getByText(/저장된 설정이 없어/).waitFor();
  assert.equal(await choice.count(),0);
  await page.getByRole("button",{name:/^결과 열기 · /}).click();
  await button("이어 만들기").click(); await button("설정 불러오기").click();
  await studio.getByText(/지원이 종료된 모델입니다/).waitFor();
  await button("초안에 적용").click();
  assert.equal(await input.inputValue(),prompt);
  assert.equal(await studio.getByLabel("이미지 모델",{exact:true}).inputValue(),retired);
  assert.ok(await button("보낼 내용 확인").isDisabled());
  await studio.getByLabel("이미지 모델",{exact:true}).selectOption("gpt-image-2");
  await input.fill("다른 초안");
  await button("보낼 내용 확인").click(); await button("다시 편집").click();
  await job("교체할 작업").getByRole("button",{name:/^작업 열기 · /}).click();
  assert.equal(await choice.inputValue(),"");
  assert.ok(await button("재실행 검토").isDisabled());
  await choice.selectOption("gpt-image-2");
  await button("재실행 검토").click();
  const preview = studio.locator(".image-preview");
  await preview.getByText(prompt,{exact:true}).waitFor();
  assert.match(await preview.innerText(),/gpt-image-1-mini.*→.*gpt-image-2/);
  await button("재실행 취소").click();
  assert.equal(await input.inputValue(),"다른 초안");
  await page.setViewportSize({width:320,height:740});
  await choice.selectOption("gpt-image-2.6-flare");
  assert.ok(await button("재실행 검토").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
  await button("재실행 검토").click();
  await preview.getByText(prompt,{exact:true}).waitFor();
  assert.match(await preview.innerText(),/gpt-image-1-mini.*→.*gpt-image-2\.6-flare/);
  assert.ok(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.equal(calls.length,0);
  const post = page.waitForRequest(r=>r.method()==="POST" && r.url()===imageUrl);
  await button("확인하고 이미지 재실행").click();
  const body = (await post).postDataJSON();
  assert.equal(body.approvedRetryOf,original);
  assert.equal(body.replacesModel,retired);
  assert.notEqual(body.id,original);
  await studio.locator(".studio-result img").waitFor();
  assert.equal(calls.length,1);
  assert.equal(calls[0].model,"gpt-image-2.6-flare");
  assert.equal(calls[0].prompt,prompt);
  assert.ok(!("replacesModel" in calls[0]));
  assert.ok(!("retryOf" in calls[0]) && !("approvedRetryOf" in calls[0]));
  await button("생성 정보").click();
  await studio.getByText("시도 이력 2건 · 완료 1건").click();
  const attempts = studio.getByRole("list",{name:"미디어 시도 이력"});
  assert.match(await attempts.innerText(),/gpt-image-1-mini/);
  assert.match(await attempts.locator("[aria-current=true]").innerText(),/gpt-image-2\.6-flare/);
  await button("생성 정보 닫기").click();
  for (const [patch,status] of [[{approvedRetryOf:undefined},400],[{replacesModel:"gpt-image-2"},400],
    [{replacesModel:undefined},409],[{model:"gpt-image-1-mini"},400],[{options:{quality:"high"}},409]]) {
    const data = {...body,id:crypto.randomUUID(),...patch};
    assert.equal((await page.request.post(imageUrl,{headers,data})).status(),status);
  }
  assert.equal(calls.length,1);
  const read = async id=>(await page.request.get(imageUrl+"/"+id+"/settings",{headers})).json();
  assert.deepEqual(await read(original),settings);
  assert.deepEqual(await read(body.id),{...settings,model:calls[0].model});
  await button("초안").click();
  assert.equal(await input.inputValue(),"다른 초안");
  assert.equal(await studio.getByLabel("이미지 모델",{exact:true}).inputValue(),"gpt-image-2");
  assert.deepEqual(pageErrors,[]);
});

test("직접 입력한 이미지 크기를 확인한 뒤 생성하고 잘못된 이전 규격은 문구를 보존해 수정한다", {timeout:45_000}, async t=>{
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const calls = [];
  const fixture = createServer(async (req,res)=>{
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks)));
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:[{b64_json:png}]}));
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(()=>fixture.close());
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t,fixture.address().port,"",true);
  const button = name=>page.getByRole("button",{name,exact:true});
  const prompt = page.getByLabel("이미지 프롬프트");
  const size = page.getByLabel("이미지 해상도",{exact:true});
  const editor = page.getByRole("dialog",{name:"이미지 해상도 직접 입력",exact:true});
  const width = editor.getByLabel("가로 (px)");
  const height = editor.getByLabel("세로 (px)");
  await button("미디어 작업실").click();
  await prompt.fill("해변 풍경");
  await page.setViewportSize({width:320,height:740});
  await button("직접 입력").click({timeout:3500});
  await width.fill("1920");
  await height.fill("1080");
  await editor.locator("[aria-live]").getByText(/16의 배수/).waitFor();
  assert.ok(await button("크기 적용").isDisabled());
  assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await editor.getByRole("button",{name:/1792 × 1008/}).waitFor({timeout:2400});
  await editor.getByRole("button",{name:/1920 × 1088/}).click();
  await editor.getByText(/30:17/).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await size.inputValue(),"1024x1024");
  await button("직접 입력").click();
  await width.fill("1280");
  await height.fill("960");
  await editor.getByText(/4:3/).waitFor();
  await button("크기 적용").click();
  await page.getByLabel("이미지 모델",{exact:true}).selectOption("gpt-image-2");
  assert.match(await size.innerText(),/4:3 · 1280 × 960/);
  assert.equal(calls.length,0);
  const key = "ags-draft:media:image:";
  await page.evaluate(key=>{
    const saved = JSON.parse(sessionStorage.getItem(key));
    saved.options.size="1279x960";
    sessionStorage.setItem(key,JSON.stringify(saved));
  },key);
  await page.reload(); await openSidebar(page); await button("미디어 작업실").click();
  assert.ok(await button("보낼 내용 확인").isDisabled());
  assert.equal(await prompt.inputValue(),"해변 풍경");
  await button("크기 다시 선택").click();
  assert.equal(await width.inputValue(),"1279");
  await editor.getByRole("button",{name:/1280 × 960/}).click();
  await button("크기 적용").click();
  await button("보낼 내용 확인").click();
  assert.match(await page.locator(".image-preview").innerText(),/4:3 · PNG 1장 · 1280 × 960/);
  assert.doesNotMatch(await page.locator(".image-preview").innerText(),/각각 2배/);
  assert.equal(calls.length,0);
  const posted = page.waitForRequest(r=>r.url()===base+"/api/images" && r.method()==="POST");
  await button("확인하고 이미지 생성").click();
  const body = (await posted).postDataJSON();
  await button("이어 만들기").waitFor();
  assert.equal(body.aspectRatio,"4:3");
  assert.equal(body.options.size,"1280x960");
  assert.deepEqual(calls.map(r=>r.size),["1280x960"]);
  const headers = {authorization:"Bearer "+token};
  for(const [size,status] of [["1280x959",400],["1280x1280",400],["1536x1152",409]]) {
    const data = {...body,options:{...body.options,size}};
    assert.equal((await page.request.post(base+"/api/images",{headers,data})).status(),status);
  }
  await page.setViewportSize({width:1280,height:860});
  assert.match(await button("결과 열기 · 해변 풍경").innerText(),/1280×960/);
  await button("이어 만들기").click();
  await button("설정 불러오기").click();
  await button("초안에 적용").click();
  assert.match(await size.innerText(),/4:3 · 1280 × 960/);
  await page.getByRole("radio",{name:"세로 9:16"}).check();
  assert.equal(await size.inputValue(),"864x1536");
  assert.equal(calls.length,1);
  assert.deepEqual(pageErrors,[]);
});

test("영상용 이미지 비율은 새 영상 초안에 이어지고 비교와 설정 복원에도 같은 크기가 남는다", {timeout:45_000}, async t=>{
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const calls = [];
  const fixture = createServer(async (req,res)=>{
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks)));
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:[{b64_json:png}]}));
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(()=>fixture.close());
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:"Bearer "+token};
  const chat = await (await page.request.post(base+"/api/sessions",{headers,data:{provider:"mock",model:""}})).json();
  await page.request.post(base+"/api/sessions/"+chat.id+"/chat",{headers,data:{message:"영상 첫 장면"}});
  await page.request.put(base+"/api/settings/connections/openai",{headers,data:{revision:0,defaultModel:"fixture",key:"fixture",baseUrl:""}});
  const button = name=>page.getByRole("button",{name,exact:true});
  const radio = name=>page.getByRole("radio",{name,exact:true});
  const size = page.getByLabel("이미지 해상도");
  await page.reload();
  await button("영상 첫 장면").click();
  await button("미디어 작업실").click();
  await page.setViewportSize({width:320,height:740});
  for (const [name,prompt,pixels] of [["세로 9:16","등대","1728x3072"],["가로 16:9","수평선","1536x864"]]) {
    await radio(name).check({timeout:4000});
    if (prompt==="등대") {
      assert.equal(await size.inputValue(),"864x1536");
      await size.selectOption(pixels);
      await radio("가로 3:2").check();
      assert.equal(await size.inputValue(),"3072x2048");
      await radio("가로 16:9").check();
      assert.equal(await size.inputValue(),"3072x1728");
      await radio(name).check();
    }
    assert.equal(await size.inputValue(),pixels);
    assert.ok(await size.evaluate(el=>{
      const panel = el.closest(".studio-draft");
      const choices = Array.from(panel.querySelectorAll(".studio-ratios label"));
      return panel.scrollWidth<=panel.clientWidth+1 && choices.length===5 && choices.every(label=>{
        const rect = label.getBoundingClientRect();
        return rect.width>=44 && rect.height>=44 && label.scrollWidth<=label.clientWidth+1 && rect.bottom<=el.getBoundingClientRect().top;
      });
    }));
    await page.getByLabel("이미지 프롬프트").fill(prompt);
    await button("보낼 내용 확인").click();
    assert.ok((await page.locator(".image-preview").innerText()).includes(name+" · PNG 1장 · "+pixels.replace("x"," × ")));
    await button("확인하고 이미지 생성").click();
    await button("이어 만들기").click();
    await button("영상으로 만들기").click();
    await page.getByRole("img",{name:"참조 이미지 원본"}).waitFor();
    assert.ok(await radio(name).isChecked());
    assert.ok(await page.getByLabel("영상 프롬프트").isEnabled());
    await button("초안 지우기").click();
    await button("지우기 확인").click();
    await page.getByRole("tab",{name:"이미지",exact:true}).click();
    await page.locator(".studio-panes").getByRole("button",{name:"초안",exact:true}).click();
  }
  assert.deepEqual(calls.map(r=>r.size),["1728x3072","1536x864"]);
  await page.locator(".studio-panes").getByRole("button",{name:"기록",exact:true}).click();
  await button("비교 선택").click();
  await button("비교 담기 · 수평선").click();
  await button("비교 담기 · 등대").click();
  await button("두 결과 비교").click();
  assert.match(await page.locator(".media-pair").innerText(),/16:9 · PNG 1장 · 1536 × 864[\s\S]*9:16 · PNG 1장 · 1728 × 3072/);
  await button("B 선택").click();
  await button("이어 만들기").click();
  await button("설정 불러오기").click();
  await page.getByText(/gpt-image-2.6-flare · 9:16 · PNG 1장 · 1728 × 3072/).waitFor({timeout:3000});
  await button("초안에 적용").click();
  assert.ok(await radio("세로 9:16").isChecked());
  assert.equal(await size.inputValue(),"1728x3072");
  assert.equal(calls.length,2);
  assert.deepEqual(pageErrors,[]);
});

test("참조 이미지를 새 이미지와 영상에 승인 후 한 번만 보내고 같은 섹션에서 설정을 복원한다", {timeout:75_000}, async t => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const bytes = Buffer.from(png,"base64");
  const mp4 = await readFile(new URL("./fixtures/indigo.mp4",import.meta.url));
  const calls = [];
  const fixture = createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (req.url === "/openai/v1/images/edits") {
      const form = await new Response(body,{headers:{"content-type":req.headers["content-type"]}}).formData();
      const source = form.get("image");
      calls.push({fields:[...form.keys()].sort(),model:form.get("model"),prompt:form.get("prompt"),size:form.get("size"),
        quality:form.get("quality"),type:source?.type,name:source?.name,data:source && Buffer.from(await source.arrayBuffer())});
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:[{b64_json:png}]}));
    } else if (req.url === "/gemini/v1beta/interactions") {
      calls.push(JSON.parse(body));
      res.end(JSON.stringify({output_video:{uri:"files/clip"}}));
    } else if (req.url === "/gemini/v1beta/files/clip") res.end('{"state":"ACTIVE"}');
    else if (req.url === "/gemini/v1beta/files/clip:download?alt=media")
      res.writeHead(200,{"content-type":"video/mp4"}).end(mp4);
    else { calls.push(req.url); res.writeHead(404).end(); }
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(()=>fixture.close());
  const {page,base,token,dir,start,stop,pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:"Bearer "+token};
  const send = (method,path,data)=>page.request.fetch(base+path,{headers,method,data});
  const json = async (method,path,data)=>{
    const r = await send(method,path,data); assert.ok(r.ok(),path+" "+r.status()); return r.json();
  };
  const button = name=>page.getByRole("button",{name,exact:true});
  const tab = name=>page.getByRole("tab",{name,exact:true});
  const mock = {provider:"mock",model:""};
  const project = await json("POST","/api/projects",{name:"참조 테스트"});
  const sectionId = (await json("GET","/api/projects")).sections.find(s=>s.projectId === project.id).id;
  const source = await json("POST","/api/sessions",{sectionId,...mock});
  const next = await json("POST","/api/sessions",{sectionId,...mock});
  const outside = await json("POST","/api/sessions",mock);
  await send("POST","/api/sessions/"+next.id+"/chat",{message:"후속 이미지 기획"});
  await stop();
  const id = crypto.randomUUID();
  const reference = {id,sha256:createHash("sha256").update(bytes).digest("hex")};
  const db = new DatabaseSync(join(dir,"sessions.sqlite"));
  try {
    db.prepare("INSERT INTO image_jobs VALUES(?,?,?,?,?,?,?)").run(id,"fixture","gpt-image-1-mini","공유하지 않을 원래 문구",1,"completed",png);
    db.prepare("INSERT INTO media_origins(kind,jobId,sessionId,sectionId,projectId) VALUES('image',?,?,?,?)")
      .run(id,source.id,sectionId,project.id);
    db.prepare("INSERT INTO media_details(kind,jobId,adopted) VALUES('image',?,1)").run(id);
  } finally {db.close();}
  await start(Number(new URL(base).port));
  for (const provider of ["openai","gemini"])
    await json("PUT","/api/settings/connections/"+provider,{revision:0,defaultModel:"fixture",key:"fixture",baseUrl:""});
  await page.reload();
  await button("후속 이미지 기획").click();
  await button("미디어 작업실").click();
  await tab("영상").click();
  await page.getByLabel("영상 프롬프트").fill("파도가 밀려온다");
  const ratio = name=>page.getByRole("radio",{name,exact:true});
  await ratio("세로 9:16").check({timeout:3000});
  const seconds = page.getByLabel("영상 길이");
  const resolution = page.getByLabel("영상 해상도");
  assert.equal(await seconds.inputValue({timeout:3000}),"4");
  assert.equal(await resolution.inputValue(),"720p");
  await seconds.selectOption("15");
  await resolution.selectOption("1080p");
  await tab("이미지").click();
  await page.getByLabel("이미지 프롬프트").fill("하늘을 맑게");
  await button("이 섹션 채택작").click();
  await page.getByRole("button",{name:/^결과 열기 · /}).click();
  assert.equal(await button("설정 불러오기").count(),0);
  assert.equal(await button("참조 이미지로 사용").count(),0);
  await button("이어 만들기").focus();
  await page.keyboard.press("Enter");
  await button("참조 이미지로 사용").waitFor({timeout:3000});
  await page.keyboard.press("Escape");
  await button("이어 만들기").and(page.locator(":focus")).waitFor();
  assert.equal(calls.length,0);
  await button("이어 만들기").click();
  await button("참조 이미지로 사용").click();
  const draft = page.locator(".studio-draft");
  const preview = page.locator(".image-preview");
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),"하늘을 맑게");
  await button("보낼 내용 확인").click();
  await preview.getByRole("img",{name:"참조 이미지 원본"}).waitFor();
  await button("다시 편집").click();
  await ratio("가로 16:9").check();
  await page.getByLabel("이미지 품질").selectOption("max");
  await page.getByLabel("이미지 해상도").selectOption("3072x1728");
  await button("직접 입력").click();
  await page.getByLabel("가로 (px)").fill("2048");
  await page.getByLabel("세로 (px)").fill("1152");
  await button("크기 적용").click();
  await button("참조 이미지 빼기").click();
  assert.equal(await draft.getByRole("img").count(),0);
  await button("이어 만들기").click();
  await button("참조 이미지로 사용").click();
  await button("보낼 내용 확인").click();
  assert.equal(calls.length,0);
  const post = path=>page.waitForRequest(r=>r.url()===base+path && r.method()==="POST");
  const edit = post("/api/images");
  await button("확인하고 이미지 생성").click();
  const image = (await edit).postDataJSON();
  assert.deepEqual(image.approvedImage,reference);
  assert.equal(JSON.stringify(image).includes(png),false);
  await page.getByRole("img",{name:"하늘을 맑게",exact:true}).waitFor();
  assert.deepEqual(calls,[{fields:["image","model","n","output_format","prompt","quality","size"],model:"gpt-image-2.6-flare",
    size:"2048x1152",quality:"max",prompt:"하늘을 맑게",type:"image/png",name:"reference.png",data:bytes}]);
  assert.equal((await send("POST","/api/images",{...image,model:"gpt-image-2"})).status(),400);
  assert.equal((await send("POST","/api/images",{...image,options:{...image.options,quality:"high"}})).status(),409);
  assert.equal((await send("POST","/api/images",{...image,options:{quality:"max"}})).status(),409);
  await button("이 섹션 채택작").click();
  assert.match(await page.getByRole("list",{name:"생성 기록"}).innerText(),/16:9 · 2048×1152/);
  assert.match(await button("결과 열기 · 하늘을 맑게").getAttribute("aria-description"),/품질 최대 · 2048×1152/);
  assert.deepEqual((await json("GET","/api/images/"+image.id+"/settings")).referenceImage,reference);
  assert.equal((await send("POST","/api/images",image)).status(),202);
  assert.equal((await send("POST","/api/images",{...image,aspectRatio:"2:3"})).status(),400);
  assert.equal((await send("POST","/api/images",{...image,aspectRatio:"2:3",options:{quality:"max",size:"2048x3072"}})).status(),409);
  assert.equal((await send("POST","/api/images",{...image,aspectRatio:"9:16"})).status(),400);
  const changed = {...reference,sha256:"0".repeat(64)};
  assert.equal((await send("POST","/api/images",{...image,approvedImage:changed})).status(),409);
  for (const [patch,status] of [
    [{approvedImage:changed},409],[{approvedImage:{...reference,data:png}},400],
    [{session:outside.id},409],[{session:""},400],[{model:"gpt-image-1-mini"},400],
  ]) assert.equal((await send("POST","/api/images",{...image,id:crypto.randomUUID(),...patch})).status(),status);
  await page.setViewportSize({width:390,height:810});
  await button("이 섹션 채택작").and(page.locator(":focus")).waitFor();
  await button("결과").click();
  await button("이어 만들기").click();
  await button("영상으로 만들기").click();
  assert.equal(await page.getByLabel("영상 프롬프트").inputValue(),"파도가 밀려온다");
  await draft.getByRole("img",{name:"참조 이미지 원본"}).waitFor();
  await button("보낼 내용 확인").click();
  await button("미디어 작업실 닫기").click();
  const stored = await page.evaluate(()=>JSON.stringify(sessionStorage));
  assert.ok(stored.includes(image.id) && !stored.includes(png) && !stored.includes("approvedImage"));
  await page.reload(); await openSidebar(page);
  await button("미디어 작업실").click();
  await page.getByRole("tab",{name:"이미지",selected:true}).waitFor();
  await tab("영상").click();
  assert.equal(await button("확인하고 영상 생성").count(),0);
  assert.ok(await ratio("세로 9:16").isChecked());
  await button("보낼 내용 확인").click();
  assert.match(await draft.innerText(),/MP4 15초 · 1080p \(확대\) · 9:16/);
  assert.match(await draft.innerText(),/64 MiB.*12 MiB/);
  assert.ok(await draft.evaluate(el=>el.scrollWidth <= el.clientWidth+1));
  await preview.getByRole("img",{name:"참조 이미지 원본"}).waitFor();
  const confirmVideo = button("확인하고 영상 생성");
  await confirmVideo.and(page.locator(":enabled")).waitFor();
  assert.ok(await confirmVideo.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
  assert.equal(calls.length,1);
  const clip = post("/api/videos");
  await button("확인하고 영상 생성").click();
  const video = (await clip).postDataJSON();
  assert.deepEqual(video.approvedImage,{...reference,id:image.id});
  await page.waitForFunction(()=>document.querySelector("video")?.videoWidth === 32);
  assert.deepEqual(calls[1].input,[{type:"image",mime_type:"image/png",data:png},{type:"text",text:"파도가 밀려온다"}]);
  await button("생성 정보").click();
  await page.getByText(/원본 .*독립 검토 가능/).waitFor({timeout:3000});
  await page.keyboard.press("Escape");
  assert.equal(calls[1].response_format.aspect_ratio,"9:16");
  assert.equal(calls[1].response_format.duration,"15s");
  assert.equal(calls[1].response_format.resolution,"1080p");
  assert.equal((await send("POST","/api/videos",{...video,options:{durationSeconds:16,resolution:"720p"}})).status(),400);
  assert.equal((await send("POST","/api/videos",{...video,options:{durationSeconds:15,resolution:"720p"}})).status(),409);
  assert.equal((await send("POST","/api/videos",{...video,aspectRatio:"16:9"})).status(),409);
  assert.equal((await send("POST","/api/videos",{...video,aspectRatio:"2:3"})).status(),400);
  assert.equal((await send("POST","/api/videos",video)).status(),202);
  assert.equal((await send("POST","/api/videos",{...video,approvedImage:reference})).status(),409);
  assert.equal((await send("POST","/api/videos",{...video,id:crypto.randomUUID(),session:outside.id})).status(),409);
  assert.equal(calls.length,2);
  await button("이어 만들기").click();
  assert.equal(await button("영상으로 만들기").count(),0);
  await button("설정 불러오기").click();
  await button("초안에 적용").click();
  await draft.getByRole("img",{name:"참조 이미지 원본"}).waitFor();
  assert.equal(await page.getByLabel("영상 프롬프트").inputValue(),"파도가 밀려온다");
  assert.ok(await ratio("세로 9:16").isChecked());
  await ratio("가로 16:9").check();
  await seconds.selectOption("3");
  await resolution.selectOption("360p");
  await button("보낼 내용 확인").click();
  assert.match(await draft.innerText(),/MP4 3초 · 360p · 16:9/);
  assert.equal(calls.length,2);
  await confirmVideo.click();
  // The previous player can still be ready while the new request is being accepted.
  await button("생성 정보").click();
  await page.getByRole("dialog",{name:"생성 정보"}).getByText(/16:9/).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(()=>document.querySelector(".studio-result video")?.videoWidth === 32);
  assert.equal(calls[2].response_format.aspect_ratio,"16:9");
  assert.equal(calls[2].response_format.duration,"3s");
  assert.equal(calls[2].response_format.resolution,"360p");
  assert.deepEqual(calls[2].input,calls[1].input);
  await page.locator(".studio-panes").getByRole("button",{name:"기록",exact:true}).click();
  const history = page.getByRole("list",{name:"생성 기록"});
  await history.getByText(/9:16 · 15초 · 1080p \(확대\)/).waitFor({timeout:4000});
  await history.getByText(/16:9 · 3초 · 360p/).waitFor({timeout:4000});
  await button("비교 선택").click();
  for (const aspect of ["16:9","9:16"]) {
    await history.getByRole("listitem").filter({hasText:`완료 · ${aspect}`}).getByRole("button",{name:/^비교 담기 · /}).click();
  }
  await button("두 결과 비교").click();
  const pair = page.locator(".media-pair");
  assert.match(await pair.innerText(),/3초 · 360p · 16:9[\s\S]*15초 · 1080p \(확대\) · 9:16/);
  assert.ok(await pair.evaluate(el=>el.scrollWidth <= el.clientWidth+1));
  await button("B 선택").click();
  await button("이어 만들기").click();
  await button("설정 불러오기").click();
  await button("초안에 적용").click();
  assert.ok(await ratio("세로 9:16").isChecked());
  assert.equal(await seconds.inputValue(),"15");
  assert.equal(await resolution.inputValue(),"1080p");
  await draft.getByRole("img",{name:"참조 이미지 원본"}).waitFor();
  await button("보낼 내용 확인").and(page.locator(":enabled")).waitFor();
  await page.route(base+"/api/images/"+image.id+"/result",route=>route.fulfill({
    contentType:"image/png",body:Buffer.from("파일 변경"),
  }),{times:1});
  await button("보낼 내용 확인").click();
  await preview.getByRole("alert").first().waitFor();
  assert.ok(await confirmVideo.isDisabled());
  assert.equal(calls.length,3);
  assert.deepEqual(pageErrors,[]);
});

test("답변에서 미디어 제작 후 원본을 독립 검토하고 채택한 근거를 새 대화에서 다시 연다", {timeout:60_000}, async t => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const calls = [];
  const fixture = createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks)));
    if (req.url === "/openai/v1/images/generations")
      return res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:[{b64_json:png}]}));
    if (req.url === "/gemini/v1beta/models/gemini-3.5-flash:streamGenerateContent?alt=sse")
      return res.writeHead(200,{"content-type":"text/event-stream"}).end('data: {"candidates":[{"content":{"parts":[{"text":"여백이 충분합니다."}]},"finishReason":"STOP"}]}\n\n');
    res.writeHead(404).end();
  });
  fixture.listen(0,"127.0.0.1"); await once(fixture,"listening");
  t.after(() => fixture.close());
  const {page,base,token,stop,start,pageErrors} = await openBrowserWorkspace(t,fixture.address().port);
  const headers = {authorization:"Bearer "+token};
  const send = (method,path,data) => page.request.fetch(base+path,{headers,method,data});
  async function json(method,path,data) {
    const r = await send(method,path,data); assert.ok(r.ok(),path+" "+r.status()); return r.json();
  }
  for (const [provider,defaultModel] of [["openai","fixture"],["gemini","gemini-3.5-flash"]])
    await json("PUT","/api/settings/connections/"+provider,{revision:0,defaultModel,key:"fixture",baseUrl:""});
  await json("PUT","/api/settings/collaboration",{enabled:true});
  const project = await json("POST","/api/projects",{name:"시안"});
  const sectionId = (await json("GET","/api/projects")).sections.find(s => s.projectId === project.id).id;
  const mock = {provider:"mock",model:""};
  const chat = await json("POST","/api/sessions",{sectionId,...mock});
  const route = "/api/sessions/"+chat.id;
  const title = "내부 메모. 바다가 보이는 창.";
  await send("POST",route+"/chat",{message:title});
  const button = name => page.getByRole("button",{name,exact:true});
  await page.reload();
  await button(title).click();
  await page.setViewportSize({width:390,height:810});
  await page.getByRole("textbox",{name:"메시지",exact:true}).fill("보존할 초안");
  await chooseReplyAction(page,"미디어 제작");
  await page.getByLabel("제작할 문장").selectOption("1");
  await button("이미지 초안에 추가").click();
  assert.ok(await page.locator(".image-studio").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),"바다가 보이는 창.");
  const resolution = page.getByLabel("이미지 해상도");
  assert.equal(await resolution.inputValue(),"1024x1024");
  await resolution.selectOption("2048x2048");
  await page.getByRole("radio",{name:"세로 2:3"}).check({timeout:3000});
  assert.equal(await resolution.inputValue(),"2048x3072");
  const quality = page.getByLabel("이미지 품질");
  const model = page.getByLabel("이미지 모델",{exact:true});
  await quality.selectOption("max");
  await model.selectOption("gpt-image-2");
  assert.deepEqual(await quality.locator("option").evaluateAll(rows=>rows.map(row=>row.value)),["auto","low","medium","high"]);
  assert.equal(await quality.inputValue(),"auto");
  await page.getByText(/품질을 자동으로 변경/).waitFor();
  await quality.selectOption("high");
  assert.equal(await resolution.inputValue(),"2048x3072");
  await page.setViewportSize({width:320,height:740});
  assert.ok(await resolution.evaluate(el=>el.closest(".studio-draft").scrollWidth<=el.closest(".studio-draft").clientWidth+1));
  await button("보낼 내용 확인").click();
  assert.match(await page.locator(".image-preview").innerText(),/2048 × 3072/);
  assert.match(await page.locator(".image-preview").innerText(),/12 MiB/);
  assert.match(await page.locator(".image-preview").innerText(),/품질 높음/);
  assert.equal(calls.length,0);
  await button("확인하고 이미지 생성").click();
  await button("원본 독립 검토").and(page.locator(":enabled")).waitFor();
  const toolbar = page.getByRole("group",{name:"결과 작업",exact:true});
  await toolbar.waitFor({timeout:3000});
  const infoSizes = [];
  const titles = [];
  for (const width of [1366,1920,2560,3840]) {
    await page.setViewportSize({width,height:900});
    const title = page.locator(".studio-result .media-result-heading h3");
    titles.push((await studioTextSize(title)).font);
    await assertStudioVisible(button("생성 정보"));
    await button("생성 정보").click();
    const info = page.getByRole("dialog",{name:"생성 정보",exact:true});
    infoSizes.push(await studioTextSize(info));
    await assertStudioVisible(button("생성 정보 닫기"));
    assert.ok(await info.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".studio-result img.generated-image").evaluate(el=>getComputedStyle(el).objectFit),"contain");
  }
  assertStudioScale(infoSizes);
  assert.ok(titles[0]<titles[1] && titles[1]<titles[2] && titles[2]<=titles[3] && titles[3]<=20);
  for (const [width,height] of [[1280,860],[1140,740],[980,740],[320,740],[360,740],[375,810],[390,810]]) {
    await page.setViewportSize({width,height});
    const fit = await toolbar.evaluate(el=>{
      const boxes = Array.from(el.querySelectorAll("button"),b=>b.getBoundingClientRect()).filter(r=>r.width);
      const panel = el.closest(".studio-result");
      const canvas = panel.querySelector(".studio-canvas").getBoundingClientRect();
      const row = el.getBoundingClientRect();
      return boxes.length === 5 && boxes.every(r=>Math.abs(r.top-boxes[0].top)<2 && r.bottom<=innerHeight+1 &&
        r.left>=row.left-1 && r.right<=row.right+1) &&
        panel.scrollWidth<=panel.clientWidth+1 && canvas.height>innerHeight/2;
    });
    assert.ok(fit,"결과 작업 한 줄과 이미지 영역 "+width);
    await button("생성 정보").click();
    const info = page.getByRole("dialog",{name:"생성 정보",exact:true});
    await info.getByText(/2048 × 3072.*품질 높음/).waitFor();
    assert.match(await info.innerText(),/gpt-image-2/);
    assert.ok(await info.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.left>=0 && r.right<=innerWidth+1 && r.top>=0 && r.bottom<=innerHeight+1;
    }));
    await page.keyboard.press("Escape");
    await button("생성 정보").and(page.locator(":focus")).waitFor();
  }
  assert.equal(calls.length,1);
  await button("원본 독립 검토").click();
  await page.getByText(/PNG 원본/).waitFor();
  assert.equal(calls[0].size,"2048x3072");
  assert.equal(calls[0].quality,"high");
  assert.equal(await page.getByRole("dialog",{name:"독립 검토",exact:true}).getAttribute("data-expanded"),"true");
  const approve = button("승인하고 검토 요청");
  assert.ok(await approve.isDisabled());
  await page.getByRole("combobox",{name:"검토 모델",exact:true}).selectOption(JSON.stringify(["gemini","gemini-3.5-flash"]));
  await approve.and(page.locator(":enabled")).waitFor();
  const originalPreview = page.getByRole("img",{name:"검토할 원본",exact:true});
  const previousUrl = await originalPreview.getAttribute("src");
  await button("대화로 돌아가기").click();
  // A studio opened from a procedure may hand a specific original to the existing review editor.
  const path="/api/settings/skills";
  const example=await json("POST",path+"/preview",{example:true});
  const [installed]=await json("POST",path,{example:true,digest:example.digest,reviewed:true});
  const [activeSkill]=await json("PUT",path+"/"+installed.id,{enabled:true});
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox",{name:"명령 검색"}).fill("exhibition-promo");
  await page.getByRole("option",{name:/전시 홍보물 제작/}).click();
  await button("미디어 작업실 · 이미지 열기").click();
  await page.locator(".studio-panes").getByRole("button",{name:"기록",exact:true}).click();
  await page.getByRole("button",{name:/^결과 열기 · /}).click();
  page.once("dialog",dialog=>dialog.accept());
  await button("원본 독립 검토").click();
  await approve.and(page.locator(":enabled")).waitFor();
  await button("작업 절차로 돌아가기").click();
  await page.getByRole("button",{name:/포스터 선택/,pressed:true}).waitFor();
  assert.equal(calls.length,1);
  await page.keyboard.press("Escape");
  await openSidebar(page);
  await button("미디어 작업실").click();
  await page.locator(".studio-panes").getByRole("button",{name:"기록",exact:true}).click();
  await page.getByRole("button",{name:/^결과 열기 · /}).click();
  page.once("dialog",dialog=>dialog.accept());
  await button("원본 독립 검토").click();
  await approve.and(page.locator(":enabled")).waitFor();
  assert.notEqual(await originalPreview.getAttribute("src"),previousUrl);
  await page.getByLabel("검토 모델에 보낼 내용").fill("여백을 검토하세요.");
  await page.getByText("Google Gemini · gemini-3.5-flash에 PNG 1개와 작성한 요청을 보냅니다.",{exact:true}).waitFor();
  assert.equal(calls.length,1);
  const posted = page.waitForRequest(r=>r.url().endsWith(route+"/review") && r.method()==="POST");
  await approve.click();
  const body = (await posted).postDataJSON();
  await button("검토한 결과 열기").waitFor();
  assert.deepEqual(calls[1].contents,[{role:"user",parts:[{text:"여백을 검토하세요."},{inlineData:{mimeType:"image/png",data:png}}]}]);
  assert.equal(JSON.stringify(calls).includes("내부 메모"),false);
  assert.equal(JSON.stringify(body).includes(png),false);
  assert.equal((await json("POST",route+"/review",body)).id,body.id);
  const changed = {...body,media:{...body.media,sha256:"0".repeat(64)}};
  assert.equal((await send("POST",route+"/review",changed)).status(),409);
  assert.equal((await send("POST",route+"/review",{...changed,id:crypto.randomUUID()})).status(),409);
  assert.equal((await send("POST",route+"/review",{...body,id:crypto.randomUUID(),target:{provider:"openai",model:"fixture"}})).status(),400);
  const other = await json("POST","/api/sessions",mock);
  assert.equal((await send("POST","/api/sessions/"+other.id+"/review",{...body,id:crypto.randomUUID()})).status(),409);
  await button("검토한 결과 열기").click();
  await button("최종 채택").click();
  await button("최종 채택").and(page.locator('[aria-pressed="true"]')).waitFor();
  await button("미디어 작업실 닫기").click();
  await button("검토한 결과 열기").and(page.locator(":focus")).waitFor();
  await page.setViewportSize({width:1280,height:800});
  await button("대화와 나란히 보기").click();
  await page.locator(".workspace-panel[open]:not(:modal)").waitFor();
  const draft=page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.focus();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox",{name:"명령 검색"}).fill("exhibition-promo");
  await page.getByRole("option",{name:/전시 홍보물 제작/}).click();
  const steps=page.getByRole("dialog",{name:"작업 절차"});
  await steps.getByRole("button",{name:/채택 기록/}).click();
  await button("채택작 고르기").click({timeout:4000});
  const skill=page.getByRole("dialog",{name:"채택 기록",exact:true});
  const select=skill.getByLabel("채택한 결과");
  await select.selectOption({index:1});
  await skill.getByLabel("근거로 남길 검토").selectOption(body.id);
  await skill.getByText("여백이 충분합니다.",{exact:true}).waitFor();
  const saveRecord=button("채택 기록 저장");
  assert.equal(await saveRecord.isEnabled(),false);
  await skill.getByLabel("선택 이유").fill("일정과 제목이 잘 보입니다.");
  await skill.getByLabel("남은 일").fill("인쇄소 전달");
  await page.setViewportSize({width:360,height:740});
  // Allow the panel's matchMedia change and any deferred modal layout to run.
  await skill.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.ok(await skill.evaluate(el=>el.contains(document.elementFromPoint(innerWidth/2,innerHeight/2))),
    "창을 좁혀도 채택 기록이 독립 검토 패널 위에 있어야 합니다.");
  assert.equal(await skill.getByLabel("남은 일").and(page.locator(":focus")).inputValue({timeout:3000}),"인쇄소 전달");
  assert.ok(await skill.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const recordPath="/api/images/"+body.media.id+"/adoptions";
  assert.deepEqual(await json("GET",recordPath),[]);
  page.once("dialog",d=>d.dismiss());
  await page.keyboard.press("Escape");
  assert.equal(await skill.getByLabel("선택 이유").inputValue(),"일정과 제목이 잘 보입니다.");
  await saveRecord.click();
  await skill.getByText("채택 기록을 저장했습니다.",{exact:true}).waitFor();
  const [record]=await json("GET",recordPath);
  assert.equal(record.reviewId,body.id);
  assert.equal(record.sha256,body.media.sha256);
  assert.doesNotMatch(JSON.stringify(record),/내부 메모|여백이 충분합니다/);
  await page.keyboard.press("Escape");
  await steps.getByRole("button",{name:/채택 기록/,pressed:true}).and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".workspace-panel:modal").waitFor();
  await button("대화로 돌아가기").click();
  await json("DELETE",path+"/"+activeSkill.id,{confirmed:true});
  await page.setViewportSize({width:1320,height:850});
  assert.equal(await page.getByRole("textbox",{name:"메시지",exact:true}).inputValue(),"보존할 초안");
  await stop(); await start(Number(new URL(base).port));
  const next = await json("POST","/api/sessions",{sectionId,...mock});
  await send("POST","/api/sessions/"+next.id+"/chat",{message:"후속 기획"});
  await page.reload(); await button("후속 기획").click();
  await button("미디어 작업실").click();
  await button("이 섹션 채택작").click();
  assert.equal(await page.getByLabel("선별 상태").inputValue(),"adopted");
  assert.equal(await page.getByLabel("기록 범위").inputValue(),"section:"+sectionId);
  await page.getByRole("button",{name:/^결과 열기 · /}).click();
  assert.equal(await button("최종 채택").getAttribute("aria-pressed"),"true");
  await button("생성 정보").click();
  await page.getByText("채택 기록 1건",{exact:true}).click();
  await page.getByText("일정과 제목이 잘 보입니다.",{exact:true}).waitFor();
  await page.getByText("인쇄소 전달",{exact:true}).waitFor();
  await page.locator(".adoption-history").getByText("여백이 충분합니다.",{exact:true}).waitFor();
  await page.getByText("채택 기록 1건",{exact:true}).click();
  await page.getByText("검토 근거 1건",{exact:true}).click();
  await page.getByText("여백이 충분합니다.",{exact:true}).filter({visible:true}).waitFor();
  await page.keyboard.press("Escape");
  await button("이어 만들기").click();
  await button("설정 불러오기").click();
  await button("초안에 적용").click();
  assert.equal(await resolution.inputValue(),"2048x3072");
  assert.equal(await quality.inputValue(),"high");
  assert.equal(calls.length,2);
  assert.deepEqual(pageErrors,[]);
});

test("미디어 갤러리는 보이는 순서로 이동하고 새 기록이 와도 선택과 초점·목록 위치를 지킨다", {timeout:45_000}, async t => {
  const {page,base,token,dir,stop,start,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer "+token};
  const {id:project} = await (await page.request.post(base+"/api/projects",{headers,data:{name:"달력"}})).json();
  await stop();
  const db = new DatabaseSync(join(dir,"sessions.sqlite"));
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  try {
    for (let i=0; i<=60; i++) {
      const id = crypto.randomUUID();
      const status = i===1 ? "failed" : i===2 ? "interrupted" : "completed";
      db.prepare("INSERT INTO image_jobs VALUES(?,?,?,?,?,?,?)").run(id,"fixture","gpt-image-2","달력 "+i,i,status,status==="completed" ? png : null);
      if (i%3 === 0) db.prepare("INSERT INTO media_origins(kind,jobId,projectId) VALUES('image',?,?)").run(id,project);
    }
  } finally { db.close(); }
  await start(Number(new URL(base).port)); await page.reload();
  const button = name => page.getByRole("button",{name,exact:true});
  const list = page.getByRole("list",{name:"생성 기록"});
  const result = page.getByRole("region",{name:"결과 미리보기"});
  const card = i => list.getByRole("listitem").filter({has:page.getByText("달력 "+i,{exact:true})});
  const shown = i => result.getByRole("img",{name:"달력 "+i,exact:true}).waitFor({timeout:4000});
  const filter = page.getByLabel("기록 범위");
  // Hold back a new row until the reader has scrolled away from the front.
  let loading = true;
  await page.route(base+"/api/images",async route=>{
    const response = await route.fetch();
    const rows = await response.json();
    if (loading) { rows.shift(); rows[0].status = "running"; }
    await route.fulfill({response,json:rows});
  });
  await button("미디어 작업실").click();
  await card(58).waitFor();
  assert.equal(await list.getByRole("button",{name:/비교 담기/}).count(),0);
  await card(58).locator("img").click();
  await shown(58);
  assert.equal(await card(0).locator("img").count(),0);
  await filter.selectOption({label:"프로젝트 · 달력"});
  await shown(58);
  await result.getByText("필터 밖").waitFor();
  assert.ok(await button("다음 결과").isDisabled());
  await card(18).getByText("달력 18",{exact:true}).click();
  await shown(18);
  await page.keyboard.press("ArrowRight");
  await shown(15);
  const focused = button("결과 열기 · 달력 15");
  await focused.and(page.locator(":focus")).waitFor({timeout:3000});
  const topInGallery = el=>el.getBoundingClientRect().top-el.closest("ul").getBoundingClientRect().top;
  const before = await focused.evaluate(topInGallery);
  loading = false;
  await card(60).waitFor({timeout:5000});
  await shown(15);
  assert.ok(await focused.evaluate(el=>el===document.activeElement));
  assert.ok(Math.abs(await focused.evaluate(topInGallery)-before)<1.5);
  await focused.dispatchEvent("keydown",{key:"ArrowRight",isComposing:true,bubbles:true});
  await page.keyboard.press("Shift+ArrowRight");
  await shown(15);
  await button("이전 결과").click();
  await shown(18);
  await page.keyboard.press("ArrowLeft");
  await shown(21);
  await button("다음 결과").click();
  await shown(18);
  await button("생성 정보").click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await shown(18);
  const prompt = page.getByLabel("이미지 프롬프트");
  await prompt.fill("이어 쓰는 초안");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await prompt.evaluate(el=>el.selectionStart),"이어 쓰는 초안".length-1);
  await shown(18);
  await filter.selectOption({label:"전체 기록"});
  await card(2).getByText("달력 2",{exact:true}).click();
  await result.getByText("달력 2",{exact:true}).waitFor();
  await page.keyboard.press("ArrowRight");
  await result.getByText("달력 1",{exact:true}).waitFor();
  await button("다음 결과").click();
  await shown(0);
  assert.ok(await button("다음 결과").isDisabled());
  await page.setViewportSize({width:320,height:680});
  const studio = page.getByRole("dialog",{name:"미디어 작업실"});
  await studio.getByRole("button",{name:"기록",exact:true}).click();
  assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await card(8).getByText("달력 8",{exact:true}).click();
  await shown(8);
  await page.keyboard.press("ArrowLeft");
  await shown(9);
  await button("다음 결과").click();
  await shown(8);
  assert.ok(await result.evaluate(el=>el.scrollWidth<=el.clientWidth));
  for (let i=0; i<12; i++) await page.keyboard.press("ArrowLeft");
  await shown(20);
  await studio.getByRole("button",{name:"기록",exact:true}).click();
  assert.ok(await card(20).evaluate(el=>{
    const row = el.getBoundingClientRect(), bounds = el.parentElement.getBoundingClientRect();
    return row.top>=bounds.top-1 && row.bottom<=bounds.bottom+1;
  }),"기록으로 돌아왔을 때 결과에서 이동한 카드가 보인다");
  assert.equal(await card(1).getByText("생성 실패",{exact:true}).count(),1);
  assert.equal(await card(2).getByText("중단됨",{exact:true}).count(),1);
  await studio.getByRole("button",{name:"초안",exact:true}).click();
  assert.equal(await prompt.inputValue(),"이어 쓰는 초안");
  assert.deepEqual(pageErrors,[]);
});

async function imageSelectionWorkspace(t) {
  const {page,base,token,dir,stop,start,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer "+token};
  const button = name => page.getByRole("button",{name,exact:true});
  const tab = name => page.getByRole("tab",{name,exact:true});
  const add = async name => (await (await page.request.post(base+"/api/projects",{headers,data:{name}})).json()).id;
  const first = await add("전시"), second = await add("도서");
  await stop();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const db = new DatabaseSync(join(dir,"sessions.sqlite"));
  const ids = Array.from({length:25}, () => crypto.randomUUID());
  try {
    for (const [i,id] of ids.entries()) {
      db.prepare("INSERT INTO image_jobs VALUES(?,?,?,?,?,?,?)").run(id,"fixture","gpt-image-2","시안 "+i,i,"completed",png);
      db.prepare("INSERT INTO media_origins(kind,jobId,projectId) VALUES('image',?,?)").run(id,i ? second : first);
    }
  } finally { db.close(); }
  await start(Number(new URL(base).port)); await page.reload();
  return {page,base,headers,stop,start,pageErrors,button,tab,ids,png,second};
}

test("미디어 썸네일은 스크롤 전후 알림이 함께 와도 마지막에 보이는 카드만 읽는다", async t => {
  const {page,base,button,ids,pageErrors} = await imageSelectionWorkspace(t);
  // Batch the browser's actual observations across a scroll, without inventing visibility.
  await page.evaluate(() => {
    window.IntersectionObserver = class extends IntersectionObserver {
      constructor(notify, options) {
        const pending = new WeakMap();
        super((entries, observer) => {
          for (const entry of entries) {
            const first = pending.get(entry.target);
            if (first) {
              pending.delete(entry.target);
              notify([first, entry], observer);
            } else {
              pending.set(entry.target, entry);
              entry.target.dataset.initiallyVisible = String(entry.isIntersecting);
            }
          }
        }, options);
      }
    };
  });
  await button("미디어 작업실").click();
  const list = page.getByRole("list",{name:"생성 기록"});
  const top = button("결과 열기 · 시안 24");
  const bottom = button("결과 열기 · 시안 0");
  await top.locator('[data-initially-visible="true"]').waitFor({state:"attached"});
  await bottom.locator('[data-initially-visible="false"]').waitFor({state:"attached"});
  const result = i => base + "/api/images/" + ids[i] + "/result";
  const reads = [];
  page.on("request", request => {
    if (request.url() === result(0)) reads.push("시안 0");
    if (request.url() === result(24)) reads.push("시안 24");
  });
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await bottom.locator("img").or(top.locator("img")).first().waitFor();
  assert.deepEqual(reads, ["시안 0"]);
  await bottom.locator("img").evaluate(img => img.decode());
  assert.equal(await top.locator("img").count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("미디어 선별은 재시작 후에도 남고 비교 쌍은 필터와 탭을 오갈 때만 유지한다", {timeout:60_000}, async t => {
  const {page,base,headers,stop,start,pageErrors,button,tab,ids,png,second} = await imageSelectionWorkspace(t);
  await button("미디어 작업실").click();
  const list = page.getByRole("list",{name:"생성 기록"});
  const item = i => list.getByRole("listitem").filter({has:page.getByText("시안 "+i,{exact:true})});
  const filter = page.getByLabel("기록 범위");
  await filter.selectOption({label:"프로젝트 · 전시"});
  assert.equal(await list.getByRole("listitem").count(),1);
  await list.locator("img").first().evaluate(img=>img.decode());
  assert.equal(await list.getByRole("button",{name:/비교 담기/}).count(),0);
  await button("비교 선택").click();
  await button("비교 담기 · 시안 0").click();
  await filter.selectOption({label:"프로젝트 · 도서"});
  await button("비교 담기 · 시안 5").click();
  await button("비교 A 해제 · 시안 0").waitFor();
  await button("비교 B 해제 · 시안 5").waitFor();
  await button("비교 B 해제 · 시안 5").click();
  assert.ok(await button("두 결과 비교").isDisabled());
  await button("비교 담기 · 시안 5").click();
  const scroll = await list.evaluate(el => el.scrollTop);
  assert.ok(scroll > 0);
  await button("두 결과 비교").click();
  const result = page.getByRole("region",{name:"결과 미리보기"});
  await result.getByRole("img",{name:"시안 0",exact:true}).evaluate(el=>el.decode());
  await result.getByRole("img",{name:"시안 5",exact:true}).evaluate(el=>el.decode());
  assert.equal(await result.getByRole("img").count(),2);
  const mark = async (i,name) => {
    const updated = page.waitForResponse(r=>r.url().endsWith("/"+ids[i]+"/selection") && r.ok());
    await button(name).click(); await updated;
    await page.getByRole("button",{name,exact:true,pressed:true}).waitFor();
  };
  await mark(0,"즐겨찾기");
  await button("B 선택").click();
  await mark(5,"최종 채택");
  await button("비교 닫기").click();
  assert.equal(await filter.inputValue(),"project:"+second);
  assert.equal(await list.evaluate(el => el.scrollTop),scroll);
  await tab("영상").click(); await tab("이미지").click();
  await item(5).waitFor();
  await button("두 결과 비교").waitFor();
  assert.equal(await filter.inputValue(),"project:"+second);
  assert.equal(await list.evaluate(el => el.scrollTop),scroll);
  await button("두 결과 비교").click();
  await page.setViewportSize({width:320,height:680});
  assert.ok(await result.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button("비교 닫기").click();
  await button("생성 정보").click();
  await page.getByText(/저장된 설정이 없습니다/).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await result.getByRole("button",{name:"최종 채택",exact:true}).count(),1);
  assert.equal(await button("설정 불러오기").count(),0);
  await button("다른 이름으로 저장").click();
  const name = page.getByLabel("파일 이름",{exact:true});
  assert.ok(await name.evaluate(input => input === document.activeElement && input.selectionEnd === input.value.length));
  await name.fill("../잘못된 경로");
  assert.ok(await button("파일 저장").isDisabled());
  await name.fill("선택한 표지");
  const next = page.waitForEvent("download");
  await button("파일 저장").click();
  const file = await next;
  assert.equal(file.suggestedFilename(),"선택한 표지.png");
  assert.deepEqual(await readFile(await file.path()),Buffer.from(png,"base64"));
  await stop(); await start(Number(new URL(base).port)); await page.reload();
  await openSidebar(page);
  await button("미디어 작업실").click();
  await page.getByRole("dialog",{name:"미디어 작업실"}).getByRole("button",{name:"기록",exact:true}).click();
  const shown = page.getByLabel("선별 상태");
  await shown.selectOption({label:"즐겨찾기"});
  await item(0).waitFor();
  assert.equal(await list.getByRole("listitem").count(),1);
  await shown.selectOption({label:"최종 채택"});
  await item(5).waitFor();
  assert.equal(await list.getByRole("listitem").count(),1);
  assert.equal(await button("두 결과 비교").count(),0);
  assert.equal((await page.request.get(base+"/api/images/"+ids[0]+"/settings",{headers})).status(),404);
  assert.deepEqual(pageErrors,[]);
});

test("같은 대화의 저장된 영상은 원본 12 MiB까지 독립 검토를 열고 초과하면 저장만 허용한다",async t=>{
  const {page,base,dir,token,stop,start,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer "+token};
  const {id:session} = await (await page.request.post(base+"/api/sessions",{headers,data:{provider:"mock",model:""}})).json();
  await page.request.post(base+"/api/sessions/"+session+"/chat",{headers,data:{message:"상영본 검토"}});
  await stop();
  await mkdir(join(dir,"videos"),{recursive:true});
  const clip = await readFile(new URL("./fixtures/indigo.mp4",import.meta.url));
  const db = new DatabaseSync(join(dir,"sessions.sqlite"));
  try {
    for (const mib of [12,13]) {
      const id = crypto.randomUUID();
      const free = Buffer.alloc(mib*1024*1024-clip.length);
      free.writeUInt32BE(free.length);
      free.write("free",4);
      await writeFile(join(dir,"videos",id+".mp4"),Buffer.concat([clip,free]));
      db.prepare("INSERT INTO video_jobs VALUES(?,?,?,?,?,?,?)").run(id,"fixture","gemini-omni-1.2-flash","영상 "+mib,mib,"completed",clip.length+free.length);
      db.prepare("INSERT INTO media_origins(kind,jobId,sessionId) VALUES('video',?,?)").run(id,session);
    }
  } finally { db.close(); }
  await start(Number(new URL(base).port)); await page.reload();
  const button = name=>page.getByRole("button",{name,exact:true});
  await button("상영본 검토").click();
  await button("미디어 작업실").click();
  await page.getByRole("tab",{name:"영상",exact:true}).click();
  for (const mib of [12,13]) {
    await page.getByRole("listitem").filter({hasText:"영상 "+mib}).getByRole("button",{name:/^결과 열기 · /}).click();
    if (mib === 12) await button("생성 정보").click();
    await page.getByText(mib === 12 ? /원본 12 MiB.*독립 검토 가능/ : /원본 13 MiB.*독립 검토 불가/).waitFor({timeout:5000});
    if (mib === 13) assert.equal(await page.getByRole("dialog",{name:"생성 정보"}).count(),0);
    assert.equal(await button("원본 독립 검토").isEnabled(),mib === 12);
    assert.ok(await button("원본 저장").isEnabled());
  }
  assert.deepEqual(pageErrors,[]);
});

test("미디어 전체화면은 필터 안에서 확대·비교하고 표시만 저장한 뒤 읽던 자리로 돌아온다", {timeout:45_000}, async t=>{
  const {page,base,token,dir,stop,start,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer "+token};
  const {id:project} = await (await page.request.post(base+"/api/projects",{headers,data:{name:"포스터"}})).json();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
  const ids = Array.from({length:32},()=>crypto.randomUUID());
  await stop();
  const db = new DatabaseSync(join(dir,"sessions.sqlite"));
  try {
    for (const [i,id] of ids.entries()) {
      db.prepare("INSERT INTO image_jobs VALUES(?,?,?,?,?,?,?)").run(id,"fixture","gpt-image-2","산책 "+i,i,i===6?"failed":"completed",i===6?null:png);
      if (i!==7) db.prepare("INSERT INTO media_origins(kind,jobId,projectId) VALUES('image',?,?)").run(id,project);
      if (i===8) db.prepare("INSERT INTO media_details(kind,jobId,settings) VALUES('image',?,?)")
        .run(id,JSON.stringify({format:"PNG 1장 · 1024 × 1536 · 품질 높음",aspectRatio:"2:3",options:{quality:"high"}}));
    }
  } finally { db.close(); }
  await start(Number(new URL(base).port)); await page.reload();
  const button = name=>page.getByRole("button",{name,exact:true});
  const viewer = page.getByRole("dialog",{name:"미디어 전체화면",exact:true});
  const control = name=>viewer.getByRole("button",{name,exact:true});
  const photo = i=>viewer.getByRole("img",{name:"산책 "+i,exact:true});
  const enter = button("전체화면 열기");
  const list = page.getByRole("list",{name:"생성 기록"});
  const filter = page.getByLabel("기록 범위");
  await button("미디어 작업실").click();
  await page.getByLabel("이미지 프롬프트").fill("아직 다 쓰지 않은 초안");
  await filter.selectOption({label:"프로젝트 · 포스터"});
  await button("결과 열기 · 산책 8").click();
  const writes = [];
  page.on("request",r=>{
    if (r.method()!=="GET" && /\/api\/(images|videos|sessions)(\/|$)/.test(r.url())) writes.push(r.method()+" "+new URL(r.url()).pathname);
  });
  const top = await list.evaluate(el=>el.scrollTop);
  assert.ok(top>0);
  await enter.focus({timeout:3000});
  await page.keyboard.press("Enter");
  await photo(8).evaluate(img=>img.decode());
  assert.match(await viewer.innerText(),/1024 × 1536 · 품질 높음/);
  const width = ()=>photo(8).evaluate(img=>img.clientWidth);
  const fit = await width();
  await control("확대").click();
  assert.ok(await width()>fit);
  const surface = photo(8).locator("..");
  const box = await surface.boundingBox();
  const center = box.y + box.height/2;
  const offset = await surface.evaluate(el=>el.scrollTop);
  assert.ok(offset>0);
  await page.mouse.move(box.x+box.width/2,center);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width/2,center+35,{steps:5});
  await page.mouse.up();
  assert.ok(await surface.evaluate(el=>el.scrollTop)<offset);
  await control("화면 맞춤").click();
  assert.equal(await width(),fit);
  await page.keyboard.press("Equal");
  assert.ok(await width()>fit);
  await page.keyboard.press("0");
  assert.equal(await width(),fit);
  await page.keyboard.press("ArrowRight");
  await photo(5).waitFor();
  await control("이전 결과").click();
  await photo(8).waitFor();
  await control("다음 결과").click();
  await photo(5).waitFor();
  await control("다음과 비교").click();
  await photo(4).waitFor();
  assert.equal(await control("A 선택").getAttribute("aria-pressed"),"true");
  await page.keyboard.press("ArrowRight");
  assert.equal(await control("B 선택").getAttribute("aria-pressed"),"true");
  await page.route(base+"/api/images/"+ids[4]+"/selection",r=>r.fulfill({status:409,json:{error:"test"}}),{times:1});
  await control("최종 채택").click();
  await viewer.getByRole("alert").filter({hasText:/표시를 저장하지 못했습니다/}).waitFor();
  assert.equal(await control("최종 채택").getAttribute("aria-pressed"),"false");
  await control("최종 채택").click();
  await viewer.getByRole("button",{name:"최종 채택",pressed:true}).waitFor();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await control("A 선택").getAttribute("aria-pressed"),"true");
  await page.keyboard.press("Escape");
  await enter.and(page.locator(":focus")).waitFor({timeout:3000});
  assert.equal(await viewer.count(),0);
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),"아직 다 쓰지 않은 초안");
  assert.equal(await filter.inputValue(),"project:"+project);
  assert.equal(await list.evaluate(el=>el.scrollTop),top);
  assert.equal(await button("결과 열기 · 산책 8").locator("..").getAttribute("aria-current"),"true");
  const attempted = "PATCH /api/images/"+ids[4]+"/selection";
  assert.deepEqual(writes,[attempted,attempted]);
  const jobs = await (await page.request.get(base+"/api/images",{headers})).json();
  assert.deepEqual(jobs.filter(j=>j.adopted).map(j=>j.id),[ids[4]]);
  await button("비교 선택").click();
  await button("비교 담기 · 산책 5").click();
  await button("비교 담기 · 산책 4").click();
  await button("두 결과 비교").click();
  await button("B 선택").click();
  await page.setViewportSize({width:320,height:700});
  await enter.click();
  await photo(4).waitFor();
  assert.equal(await control("B 선택").getAttribute("aria-pressed"),"true");
  assert.equal(await control("최종 채택").getAttribute("aria-pressed"),"true");
  await control("A 선택").click();
  assert.equal(await control("최종 채택").getAttribute("aria-pressed"),"false");
  await control("즐겨찾기").click();
  await viewer.getByRole("button",{name:"즐겨찾기",pressed:true}).waitFor();
  assert.ok(await viewer.evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight+1));
  await control("한 장 보기").click();
  await photo(5).waitFor();
  assert.equal(await viewer.getByRole("img").count(),1);
  await control("미디어 전체화면 닫기").click();
  await enter.and(page.locator(":focus")).waitFor({timeout:3000});
  assert.equal(await button("B 선택").getAttribute("aria-pressed"),"true");
  assert.equal(await button("최종 채택").getAttribute("aria-pressed"),"true");
  const studio = page.getByRole("dialog",{name:"미디어 작업실"});
  await studio.getByRole("button",{name:"기록",exact:true}).click();
  await button("비교 A 해제 · 산책 5").waitFor();
  await button("비교 B 해제 · 산책 4").waitFor();
  assert.deepEqual(writes,[attempted,attempted,"PATCH /api/images/"+ids[5]+"/selection"]);
  assert.deepEqual(pageErrors,[]);
});

test("영상 전체화면은 이동·비교·닫기 때 화면에서 사라진 재생을 멈춘다", {timeout:40_000}, async t=>{
  const {page,base,dir,stop,start,pageErrors} = await openBrowserWorkspace(t);
  const mp4 = await readFile(new URL("./fixtures/indigo.mp4",import.meta.url));
  await stop();
  await mkdir(join(dir,"videos"),{recursive:true});
  const db = new DatabaseSync(join(dir,"sessions.sqlite"));
  try {
    for (const name of ["바다","호수"]) {
      const id = crypto.randomUUID();
      await writeFile(join(dir,"videos",id+".mp4"),mp4);
      db.prepare("INSERT INTO video_jobs VALUES(?,?,?,?,?,?,?)").run(id,"fixture","gemini-omni-1.2-flash",name,1,"completed",mp4.length);
    }
  } finally { db.close(); }
  await start(Number(new URL(base).port)); await page.reload();
  const button = name=>page.getByRole("button",{name,exact:true});
  const viewer = page.getByRole("dialog",{name:"미디어 전체화면"});
  const play = async locator=>{
    const handle = await locator.elementHandle({timeout:4000});
    await handle.evaluate(v=>{v.muted=true;v.loop=true;void v.play();});
    await page.waitForFunction(v=>!v.paused && v.readyState>=2,handle,{timeout:5000});
    return handle;
  };
  await button("미디어 작업실").click();
  await page.getByRole("tab",{name:"영상",exact:true}).click();
  await button("결과 열기 · 호수").click();
  const original = await play(page.locator(".studio-result video"));
  await button("전체화면 열기").click({timeout:3000});
  await viewer.waitFor();
  assert.ok(await original.evaluate(v=>v.paused));
  assert.equal(await viewer.getByRole("button",{name:"확대"}).count(),0);
  const first = await play(viewer.locator("video"));
  await viewer.locator("video").focus();
  await page.keyboard.press("ArrowRight");
  assert.ok(await first.evaluate(v=>v.isConnected));
  await viewer.getByRole("button",{name:"다음 결과"}).click();
  const other = await play(viewer.locator('video[aria-label="바다"]'));
  assert.ok(await first.evaluate(v=>v.paused));
  await viewer.getByRole("button",{name:"이전과 비교"}).click();
  await viewer.locator("video").nth(1).waitFor();
  assert.ok(await other.evaluate(v=>v.paused));
  const playing = await play(viewer.locator("video").last());
  await page.keyboard.press("Escape");
  await button("전체화면 열기").and(page.locator(":focus")).waitFor({timeout:3000});
  assert.ok(await playing.evaluate(v=>v.paused));
  assert.ok(await original.evaluate(v=>v.paused && v.isConnected));
  assert.deepEqual(pageErrors,[]);
});

test("영상 원본 저장과 미리보기는 취소·오류·파일 누락 시 기록을 보존한다", {timeout:40_000}, async t => {
  const {page,base,dir,token,stop,start,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer "+token};
  const button = name => page.getByRole("button",{name,exact:true});
  const mp4 = await readFile(new URL("./fixtures/indigo.mp4",import.meta.url));
  const id = crypto.randomUUID();
  const source = join(dir,"videos",id+".mp4");
  const otherId = crypto.randomUUID();
  await stop();
  await mkdir(join(dir,"videos"),{recursive:true});
  await writeFile(source,mp4);
  await writeFile(join(dir,"videos",otherId+".mp4"),mp4);
  const db = new DatabaseSync(join(dir,"sessions.sqlite"));
  try {
    db.prepare("INSERT INTO video_jobs VALUES(?,?,?,?,?,?,?)").run(otherId,"fixture","gemini-omni-1.2-flash","바다",0,"completed",mp4.length);
    db.prepare("INSERT INTO video_jobs VALUES(?,?,?,?,?,?,?)").run(id,"fixture","gemini-omni-1.2-flash","호수",1,"completed",mp4.length);
  } finally { db.close(); }
  await start(Number(new URL(base).port)); await page.reload();
  await button("미디어 작업실").click();
  await page.getByRole("tab",{name:"영상",exact:true}).click();
  await button("영상 미리보기").first().waitFor();
  assert.equal(await page.locator("video").count(),0);
  await button("영상 미리보기").first().click();
  await page.waitForFunction(()=>document.querySelector(".image-jobs video")?.videoWidth===32);
  await button("비교 선택").click();
  assert.equal(await page.locator(".image-jobs video").count(),0);
  await page.getByRole("button",{name:/^비교 담기 · /}).first().click();
  await page.getByRole("button",{name:/^비교 담기 · /}).first().click();
  await button("두 결과 비교").click();
  await page.waitForFunction(()=>document.querySelectorAll("video").length === 2 &&
    Array.from(document.querySelectorAll("video")).every(el=>el.videoWidth===32));
  await page.setViewportSize({width:320,height:680});
  const result = page.getByRole("region",{name:"결과 미리보기"});
  assert.ok(await result.evaluate(el => el.scrollWidth <= el.clientWidth));
  await result.locator("video").first().evaluate(async video => {
    video.muted = true;
    video.loop = true;
    await video.play();
  });
  await page.getByRole("dialog",{name:"미디어 작업실"}).getByRole("button",{name:"기록",exact:true}).click();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("video")).every(el=>el.paused),null,{timeout:3000});
  await button("결과").click();
  await button("비교 닫기").click();
  await page.setViewportSize({width:1200,height:800});
  const downloads = [];
  page.on("download",d=>downloads.push(d));
  await button("다른 이름으로 저장").click();
  await page.getByLabel("파일 이름",{exact:true}).fill("별도 사본");
  await button("취소").click();
  assert.deepEqual(downloads,[]);
  assert.deepEqual(await readFile(source),mp4);
  const next = page.waitForEvent("download");
  await button("원본 저장").click();
  const file = await next;
  assert.ok(file.suggestedFilename().endsWith(".mp4"));
  assert.deepEqual(await readFile(await file.path()),mp4);
  await rm(source);
  await button("원본 저장").click();
  await page.getByText(/저장할 원본을 읽지 못했습니다/).waitFor();
  assert.equal(downloads.length,1);
  await button("미디어 작업실 닫기").click();
  await button("미디어 작업실").click();
  await page.getByRole("button",{name:/^결과 열기 · /}).first().click();
  await page.getByText("영상 결과를 열지 못했습니다.").waitFor();
  const jobs = await (await page.request.get(base+"/api/videos",{headers})).json();
  assert.deepEqual(jobs.map(j=>j.id),[id,otherId]);
  assert.deepEqual(pageErrors,[]);
});

test("미디어 작업실에서 이미지 생성에 확인한 발췌만 보내고 재시작 뒤에도 생성 결과를 연다", {timeout:60_000}, async t => {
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
  const {sections} = await json("GET","/api/projects");
  const sectionId = sections.find(s => s.projectId === project.id).id;
  const session = await json("POST","/api/sessions",{sectionId});
  await send("POST",`/api/sessions/${session.id}/chat`,{message:"이미지 테스트 대화"});
  const {version} = await json("POST",path+"/file",{path:file,root});
  for (const line of [1,2]) await json("POST",path+"/attach",{path:file,root,session:session.id,version,start:line,end:line});
  const button = name => page.getByRole("button",{name,exact:true});
  await page.reload();
  await button("이미지 테스트 대화").click();
  await button("미디어 작업실").click();
  await button("OpenAI 연결 설정 · 키 미등록").click();
  await page.getByLabel("API 키",{exact:true}).fill("image-fixture");
  await button("연결 저장").click();
  await button("OpenAI 연결 설정 · 키 등록됨").waitFor();
  await page.getByLabel("이미지 모델",{exact:true}).selectOption("gpt-image-2");
  const prompt = "잔잔한 호수 " + "물결 ".repeat(45) + "제목 밖의 문장";
  await page.getByLabel("이미지 프롬프트").fill(prompt);
  await page.getByRole("checkbox",{name:/1–1줄/}).check();
  await page.getByRole("checkbox",{name:/2–2줄/}).check();
  await button("미디어 작업실 닫기").click();
  const stored = await page.evaluate(() => JSON.stringify(sessionStorage));
  assert.doesNotMatch(stored,/보낼 색상|보내지 않을 문장|비공개파일명|image-fixture/);
  const refs = await json("GET",`/api/sessions/${session.id}/references`);
  assert.ok((await send("DELETE",`/api/sessions/${session.id}/references/${refs.find(r=>r.start===2).id}`)).ok());
  await button("미디어 작업실").click();
  await page.getByText(/발췌 1개를 사용할 수 없습니다/).waitFor({timeout:3500});
  assert.ok(await page.getByRole("checkbox",{name:/1–1줄/}).isChecked());
  assert.ok(await button("보낼 내용 확인").isDisabled());
  await button("변경 확인").click();
  await button("보낼 내용 확인").click();
  const preview = prompt + "\n\n보낼 색상은 파랑";
  assert.equal(await page.locator(".image-preview pre").innerText(),preview);
  assert.equal(calls.length,0);
  const posted = page.waitForRequest(req => req.url().endsWith("/api/images") && req.method() === "POST");
  await button("확인하고 이미지 생성").click();
  const request = (await posted).postDataJSON();
  await arrived.promise;
  await page.getByText(/작업실을 닫아도 계속/).waitFor();
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),"");
  assert.equal((await send("POST","/api/images",request)).status(),202);
  assert.equal((await send("POST","/api/images",{...request,id:crypto.randomUUID()})).status(),409);
  await button("미디어 작업실 닫기").click();
  await button("미디어 작업실").click();
  await page.getByText(/작업실을 닫아도 계속/).waitFor();
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),"");
  await page.getByLabel("이미지 프롬프트").fill("다음 시안");
  await page.getByLabel("이미지 품질").selectOption("medium");
  await page.getByLabel("이미지 해상도").selectOption("2048x2048");
  finish.resolve();
  await page.getByRole("button",{name:/^결과 열기 · /}).click();
  const image = page.getByRole("img",{name:"잔잔한 호수"});
  await image.evaluate(el => el.decode());
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),"다음 시안");
  const settingsPath = `/api/images/${request.id}/settings`;
  assert.equal((await page.request.get(base+settingsPath)).status(),401);
  const settings = await json("GET",settingsPath);
  assert.equal(settings.prompt,prompt);
  assert.deepEqual(settings.references,[refs.find(r=>r.start===1).id]);
  assert.doesNotMatch(JSON.stringify(settings),/보낼 색상|비공개파일명|image-fixture/);
  const selectionPath = `/api/images/${request.id}/selection`;
  assert.equal((await send("PATCH",selectionPath,{favorite:"false"})).status(),400);
  assert.equal((await send("PATCH",selectionPath,{favorite:true,adopted:true})).status(),400);
  assert.equal((await page.request.patch(base+selectionPath,{data:{favorite:true}})).status(),401);
  await button("이어 만들기").click();
  await button("설정 불러오기").click();
  await button("취소").click();
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),"다음 시안");
  assert.equal(await page.getByLabel("이미지 품질").inputValue(),"medium");
  assert.equal(await page.getByLabel("이미지 해상도").inputValue(),"2048x2048");
  await button("보낼 내용 확인").click();
  await page.getByText("다음 시안",{exact:true}).waitFor();
  // A pre-options record has no quality field. Applying it must clear the draft choice.
  const legacy = {...settings};
  delete legacy.options;
  await page.route(base+settingsPath,route=>route.fulfill({json:legacy}),{times:1});
  await button("이어 만들기").click();
  await button("설정 불러오기").click();
  await button("초안 교체").click();
  assert.equal(await page.getByLabel("이미지 품질").inputValue(),"auto");
  assert.equal(await page.getByLabel("이미지 해상도").inputValue(),"1024x1024");
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),prompt);
  assert.equal(await page.getByLabel("이미지 모델",{exact:true}).inputValue(),"gpt-image-2");
  assert.ok(await page.getByRole("checkbox",{name:/1–1줄/}).isChecked());
  assert.equal(await button("확인하고 이미지 생성").count(),0);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0],{auth:"Bearer image-fixture",body:{model:"gpt-image-2",prompt:preview,size:"1024x1024",n:1,output_format:"png"}});
  assert.equal((await send("POST","/api/images",{...request,id:crypto.randomUUID(),preview:"다른 내용"})).status(),409);
  assert.equal((await send("POST","/api/images",{...request,id:crypto.randomUUID(),revision:-1})).status(),409);
  await button("미디어 작업실 닫기").click();
  await json("PUT",`/api/sessions/${session.id}/section`,{sectionId:null,previousSectionId:sectionId,sectionRevision:session.sectionRevision});
  await page.reload();
  await button("미디어 작업실").click();
  await page.getByLabel("이미지 프롬프트").fill("실패 예제");
  await button("보낼 내용 확인").click();
  await button("확인하고 이미지 생성").click();
  await page.getByText("이미지를 받지 못했습니다.", {exact:false}).waitFor();
  assert.equal(calls.length,2);
  const jobs = await json("GET","/api/images");
  assert.deepEqual(jobs.map(j => j.status),["failed","completed"]);
  assert.deepEqual(jobs.map(j => [j.sessionId,j.projectId,j.sectionId]),[[session.id,null,null],[session.id,project.id,sectionId]]);
  assert.equal((await send("PATCH",`/api/images/${jobs[0].id}/selection`,{favorite:true})).status(),404);
  assert.doesNotMatch(JSON.stringify(jobs),/제목 밖의 문장|private upstream detail|image-fixture|보낼 색상|비공개파일명/);
  assert.equal((await page.request.get(base+`/api/images/${request.id}/result`)).status(),401);
  await stop(); await start(Number(new URL(base).port)); await page.reload();
  await button("미디어 작업실").click(); await page.getByRole("button",{name:/^결과 열기 · /}).click();
  await image.evaluate(el => el.decode());
  const filter = page.getByRole("combobox",{name:"기록 범위"});
  for (const label of ["프로젝트 · 그림","섹션 · 그림 / 일반","대화 · 이미지 테스트 대화"]) {
    await filter.selectOption({label});
    assert.equal(await page.getByRole("list",{name:"생성 기록"}).getByRole("listitem").count(),label.startsWith("대화") ? 2 : 1);
  }
  await button("미디어 작업실 닫기").click();
  await button("＋ 새 대화").click();
  await page.waitForFunction(() => document.querySelectorAll(".session-row").length === 2);
  await button("미디어 작업실").click();
  await page.getByRole("button",{name:/^결과 열기 · /}).click();
  await button("이어 만들기").click();
  await button("설정 불러오기").click();
  await page.getByText(/다른 대화의 발췌/).waitFor();
  await button("초안에 적용").click();
  assert.equal(await page.getByLabel("이미지 프롬프트").inputValue(),prompt);
  await page.getByText(/발췌 0개 포함/).waitFor();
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
  await chooseReplyAction(page,"답변 읽어주기");
  await page.getByText(/OpenAI 키를 등록하세요/).waitFor();
  assert.ok(await button("선택한 원문 보내고 재생").isDisabled());
  await button("답변 읽어주기 닫기").click();
  await button("설정").click();
  await button("음성 모델").click();
  await page.getByLabel("API 키", {exact:true}).fill("speech-fixture");
  await button("연결 저장").click();
  await page.getByText("키 등록됨",{exact:true}).waitFor();
  await page.getByLabel("목소리", {exact:true}).selectOption("cedar");
  await button("음성 설정 저장").click();
  await page.getByText("음성 설정을 저장했습니다.", {exact:true}).waitFor();
  await button("설정 닫기").click();
  await chooseReplyAction(page,"답변 읽어주기");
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

for (const width of [1280, 360]) {
  test(`임베딩 설정 복귀는 공급자와 초점·스크롤을 유지하고 저장한 모델만 요약에 표시한다 (${width}px)`, async t => {
    const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
    const headers = {authorization:"Bearer "+token};
    const button = name=>page.getByRole("button",{name,exact:true});
    const writes = [];
    page.on("request",r=>{
      const path = new URL(r.url()).pathname;
      if (r.method()!=="GET" || path.startsWith("/api/providers/")) writes.push(path);
    });
    await page.setViewportSize({width,height:560});
    await reachSidebar(page);
    await button("설정").click();
    const memory = button("기억·지식 검색");
    const summary = page.getByRole("region",{name:"의미 검색 모델"});
    const action = page.getByRole("button",{name:/^사용자 지정 API 임베딩 모델 /});
    const row = summary.getByRole("listitem").filter({has:action});
    const model = page.getByLabel("임베딩 모델 ID");
    const layout = page.getByRole("dialog",{name:"설정",exact:true}).locator(".settings-layout");
    const scroll = ()=>layout.evaluate(el=>el.scrollTop);
    await page.route("**/api/settings/embeddings",route=>route.fulfill({status:503,json:{}}),{times:1});
    await memory.click();
    await summary.getByRole("alert").waitFor({timeout:3000});
    await button("임베딩 설정 다시 읽기").click();
    await row.getByText("연결 필요",{exact:true}).waitFor();
    assert.equal(await summary.getByRole("listitem").count(),5);
    assert.equal(await model.count(),0);
    assert.equal(await page.getByLabel("임베딩 공급자").count(),0);
    await action.scrollIntoViewIfNeeded();
    const top = await scroll();
    assert.ok(top>0);
    await action.click();
    assert.equal(await button("AI 제공자").getAttribute("aria-pressed"),"true");
    assert.ok(await button("AI 제공자").evaluate(el=>el.getBoundingClientRect().left>=0));
    assert.equal(await button("임베딩 모델").getAttribute("aria-pressed"),"true");
    assert.equal(await page.getByLabel("임베딩 공급자").inputValue(),"custom");
    await model.fill("보관하지 않을 입력");
    await page.keyboard.press("Escape");
    await action.and(page.locator(":focus")).waitFor();
    assert.equal(await scroll(),top);
    assert.deepEqual(writes,[]);
    await action.click();
    await page.getByLabel("API 기본 주소").fill("http://127.0.0.1:8888/v1");
    await model.fill("vector-one");
    await button("사용자 지정 API 최근 호출 보기").click();
    await page.getByText("이 공급자의 최근 호출 기록이 없습니다.").waitFor();
    await button("사용자 지정 API 설정으로 돌아가기").click();
    assert.equal(await model.inputValue(),"vector-one");
    assert.equal(await page.getByLabel("API 기본 주소").inputValue(),"http://127.0.0.1:8888/v1");
    assert.ok(await button("임베딩 모델 저장").isDisabled());
    await button("연결 저장").click();
    await model.and(page.locator(":focus")).waitFor();
    assert.equal(await model.inputValue(),"vector-one");
    await page.route("**/api/settings/embeddings",route=>route.request().method()==="PUT"
      ? route.fulfill({status:503,json:{}}) : route.continue());
    await button("임베딩 모델 저장").click();
    await page.getByRole("alert").waitFor();
    assert.equal(await model.inputValue(),"vector-one");
    await page.unroute("**/api/settings/embeddings");
    await button("임베딩 모델 저장").click();
    await action.and(page.locator(":focus")).waitFor();
    await row.getByText("vector-one",{exact:true}).waitFor();
    assert.ok(await row.getByText("키 없이 사용",{exact:true}).isVisible());
    assert.equal(await memory.getAttribute("aria-pressed"),"true");
    assert.ok(await layout.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await action.click();
    await model.fill("vector-two");
    await button("기억·지식 검색으로 돌아가기").click();
    await action.and(page.locator(":focus")).waitFor();
    await row.getByText("vector-one",{exact:true}).waitFor();
    await action.click();
    await model.fill("vector-two");
    await button("임베딩 모델 저장").click();
    await action.and(page.locator(":focus")).waitFor();
    await row.getByText("vector-two",{exact:true}).waitFor();
    await button("설정 닫기").click();
    await reachSidebar(page);
    await button("설정").click();
    await row.getByText("vector-two",{exact:true}).waitFor();
    const data = await (await page.request.get(base+"/api/settings/embeddings",{headers})).json();
    assert.equal(data.find(r=>r.provider==="custom").model,"vector-two");
    assert.deepEqual(writes,["/api/settings/connections/custom",...Array(3).fill("/api/settings/embeddings")]);
    assert.deepEqual(pageErrors,[]);
  });
}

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
  await button("설정").click(); await page.getByLabel("대화 공급자").selectOption("openai");
  await page.getByLabel("API 키",{exact:true}).fill("fixture-shared");
  await page.getByLabel("기본 모델 ID",{exact:true}).fill("chat-registered");
  await button("연결 저장").click();
  const chatList = page.getByRole("list",{name:"모델 목록"});
  await chatList.getByRole("button",{name:"chat-registered",exact:true}).waitFor();
  assert.equal(await chatList.getByText("text-embedding-registered").count(),0);
  assert.equal(await chatList.getByText("gpt-realtime-2.1-mini").count(),0);
  await button("임베딩 모델").click();
  await page.getByText("키 등록됨",{exact:true}).waitFor();
  await page.getByText(/임베딩 모델 · 모델 선택 필요/).waitFor();
  const selector = page.getByLabel("임베딩 공급자");
  assert.equal(await selector.inputValue(),"openai");
  assert.deepEqual((await selector.locator("option").evaluateAll(options => options.map(o => o.value))).sort(),
    ["custom","gemini","openai","openrouter","voyage"]);
  await selector.selectOption("custom");
  await page.getByLabel("API 기본 주소").fill(`http://127.0.0.1:${fixture.address().port}/v1/`);
  await button("연결 저장").click();
  await page.getByLabel("임베딩 모델 ID").and(page.locator(":focus")).waitFor();
  await page.getByText("키 없이 사용",{exact:true}).waitFor();
  await page.getByText(/임베딩 모델 · 모델 선택 필요/).waitFor();
  await page.getByLabel("임베딩 모델 ID").fill("local-vector");
  await button("임베딩 모델 저장").click();
  await page.getByText("저장된 모델 · local-vector",{exact:true}).waitFor();
  await button("사용자 지정 API 연결 설정").click();
  assert.equal(await page.getByLabel("API 기본 주소").inputValue(),`http://127.0.0.1:${fixture.address().port}/v1/`);
  await button("연결 취소").click();
  await selector.selectOption("openai");
  await button("임베딩 모델 목록 불러오기").click();
  const candidates = page.getByLabel("계정에서 조회한 임베딩 모델");
  await candidates.selectOption("text-embedding-registered");
  assert.equal(await candidates.locator("option").count(),2);
  await button("임베딩 모델 저장").click();
  await page.getByText("저장된 모델 · text-embedding-registered",{exact:true}).waitFor();
  assert.equal((await read("/api/settings/connections/openai")).defaultModel,"chat-registered");
  assert.ok(auth.length >= 2 && auth.every(key => key === "Bearer fixture-shared"));
  await button("OpenAI 최근 호출 보기").click();
  await button("OpenAI 설정으로 돌아가기").click();
  assert.equal(await page.getByLabel("임베딩 모델 ID").inputValue(),"text-embedding-registered");
  for (const role of ["음성 모델","이미지 모델"]) {
    await button(role).click();
    await page.getByText("키 등록됨",{exact:true}).waitFor();
    assert.equal(await page.getByLabel("API 키",{exact:true}).count(),0);
  }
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
  let catalog = "available";
  let requests = 0;
  const fixture = createServer((req, res) => {
    requests++;
    res.setHeader("content-type", "application/json");
    if (req.url === "/openai/v1/models") {
      assert.equal(req.headers.authorization, "Bearer fixture-openai");
      if (catalog === "denied") return res.writeHead(401).end("{}");
      const data = [{ id: "chat-only" }];
      if (catalog === "available") data.push({ id: "text-embedding-fixture" });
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
    const name = provider === "openai" ? "OpenAI" : "Google Gemini";
    const shortcut = page.getByRole("button",{name:new RegExp("^"+name+" 임베딩 모델 ")});
    await shortcut.click();
    assert.equal(await page.getByLabel("임베딩 공급자").inputValue(),provider);
    const modelInput = page.getByLabel("임베딩 모델 ID");
    await modelInput.fill("draft-vector");
    assert.ok(await load.isDisabled());
    const connectionButton = page.getByRole("button", { name:name+" 연결 설정", exact:true });
    const editor = page.getByRole("dialog", { name:"설정", exact:true });
    const apiKey = editor.getByLabel("API 키", { exact:true });
    if (provider === "gemini") {
      await apiKey.fill("discard-this-fixture");
      await editor.getByRole("button", {name:"연결 취소"}).click();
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
      assert.equal(await editor.getByText("임베딩 모델 · 연결 필요",{exact:true}).count(),0);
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
    await shortcut.and(page.locator(":focus")).waitFor();
    await page.getByRole("listitem").filter({has:shortcut}).getByText(id,{exact:true}).waitFor();
    const rows = await (await page.request.get(`${base}/api/settings/embeddings`, { headers })).json();
    assert.equal(rows.find(r => r.provider === provider).model, id);
    const connection = await (await page.request.get(`${base}/api/settings/connections/${provider}`, { headers })).json();
    assert.equal(connection.defaultModel, "chat-only");
  }
  catalog = "empty";
  await page.getByRole("button",{name:"OpenAI 임베딩 모델 변경"}).click();
  await load.click();
  await page.getByText("조회된 임베딩 모델이 없습니다.", { exact: false }).waitFor();
  assert.equal(await page.getByLabel("임베딩 모델 ID").inputValue(), "text-embedding-fixture");
  catalog = "denied";
  const before = requests;
  await load.click();
  await page.getByRole("alert").filter({hasText:/공급자 키와 접근 권한/}).waitFor();
  await page.getByText("저장된 모델 · text-embedding-fixture",{exact:true}).waitFor();
  await page.keyboard.press("Escape");
  const row = page.getByRole("listitem").filter({has:page.getByRole("button",{name:"OpenAI 임베딩 모델 변경"})});
  await row.getByText("text-embedding-fixture",{exact:true}).waitFor();
  assert.ok(await row.getByText("키 등록됨",{exact:true}).isVisible());
  assert.equal(requests,before+1,"목록을 요청할 때만 공급자를 호출하고 설정 복귀 시 재시도하지 않는다");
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
    if (mode === "deny" && question) return res.writeHead(401).end();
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
  await page.getByText("키 미등록",{exact:true}).waitFor();
  await page.getByLabel("API 키", {exact:true}).fill("fixture-voyage");
  await page.getByRole("button", {name:"연결 저장"}).click();
  await page.getByText("연결 설정을 저장했습니다.").waitFor();
  assert.ok(!(await api("GET", "/api/providers")).some(p => p.id === "voyage"));
  await page.getByRole("button", {name:"기억·지식 검색"}).click();
  const shortcut = page.getByRole("button",{name:/^Voyage AI 임베딩 모델 /});
  await page.getByRole("listitem").filter({has:shortcut}).getByText("키 등록됨",{exact:true}).waitFor();
  await shortcut.click();
  await page.getByLabel("기본 제공 임베딩 모델").selectOption("voyage-4-lite");
  const id = page.getByLabel("임베딩 모델 ID");
  assert.equal(await id.inputValue(), "voyage-4-lite");
  await id.fill("voyage-fixture-manual");
  await page.getByRole("button", {name:"임베딩 모델 저장"}).click();
  await shortcut.and(page.locator(":focus")).waitFor();
  await page.getByText("voyage-fixture-manual",{exact:true}).waitFor();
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
  for (const [failure, status, pattern] of [
    ["deny",502,/질문 임베딩 실패.*접근 권한/], ["reject",502,/문서 임베딩 실패.*요청 한도/],
    ["dimension",502,/벡터 차원/], ["edit",409,/발췌 원본/],
  ]) {
    mode = failure;
    await page.setViewportSize({width:failure==="deny"?1280:360,height:740});
    const response = page.waitForResponse(r => r.url().endsWith("/search-comparison"));
    await approve.click();
    assert.equal((await response).status(), status);
    await visibleComparisonError(dialog,pattern);
    assert.equal(await dialog.locator("ol li").count(), 0);
  }
  assert.deepEqual(calls.map(c => c.input_type), ["query","document","query","query","document","query","document","query"]);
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
  await openPanelPage(page, "지식 안내도");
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
  await openPanelPage(page,"프로젝트 파일");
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
  await page.getByRole("button",{name:"사용자 지정 API 임베딩 모델 등록"}).click();
  await page.getByLabel("임베딩 모델 ID").fill("vector-a");
  await page.getByRole("button", {name:"임베딩 모델 저장"}).click();
  await page.getByText("vector-a",{exact:true}).waitFor();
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
