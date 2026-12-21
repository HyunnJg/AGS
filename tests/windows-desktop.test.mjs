import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { _electron as electron } from "playwright";
import { openProjectMaterials } from "./fixtures/browser-workspace.mjs";

async function api(page, method, path, data) {
  return page.evaluate(async ({ method, path, data }) => {
    const response = await fetch(path, { method, headers: {
      Authorization: "Bearer ags-desktop", "Content-Type": "application/json",
    }, body: JSON.stringify(data) });
    if (!response.ok) throw new Error(`${method} ${path} ${response.status}`);
    return response.status === 204 ? null : response.json();
  }, { method, path, data });
}

const message = page => page.getByRole("textbox", { name: "메시지", exact: true });
const active = page => page.evaluate(() => sessionStorage.getItem("ags-session"));

async function checkDrop(page, temp) {
  const cdp = await page.context().newCDPSession(page);
  const input = message(page);
  const folder = join(temp,"자료 폴더");
  await mkdir(folder);
  const file = join(folder,"원고.md");
  await writeFile(file,"확인할 줄\n미리보기");
  await writeFile(join(temp,"원고.md"),"범위 밖");
  const button = name => page.getByRole("button",{name,exact:true});
  const drop = async path => {
    const box = await input.boundingBox();
    const data = {items:[], files:[path], dragOperationsMask:1};
    for (const type of ["dragEnter","dragOver","drop"]) {
      await cdp.send("Input.dispatchDragEvent",{type,x:box.x+20,y:box.y+12,data});
    }
  };
  await input.fill("드롭 테스트 초안");
  assert.equal(await page.evaluate(() => window.agsDesktop.droppedPath()),"");
  await drop(folder);
  const dialog = page.getByRole("dialog",{name:"작업 폴더 연결"});
  assert.equal(await dialog.getByLabel("작업 폴더 절대 경로").inputValue(),folder);
  await button("폴더 확인").click();
  assert.equal(await dialog.getByLabel("프로젝트 이름").inputValue(),"자료 폴더");
  await page.keyboard.press("Escape");
  assert.equal(await input.inputValue(),"드롭 테스트 초안");
  await drop(folder);
  await button("폴더 확인").click();
  await button("만들고 대화 연결").click();
  const panel = page.getByRole("dialog",{name:"프로젝트 · 파일"});
  await panel.getByRole("button",{name:"원고.md",exact:true}).waitFor();
  await panel.getByRole("button",{name:/패널 닫기|대화로 돌아가기/}).click();
  await drop(join(temp,"원고.md"));
  await page.getByText(/이 경로는 열 수 없습니다/).waitFor();
  await drop(file);
  await page.getByRole("option",{name:"원고.md"}).click();
  const preview = page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부"});
  await preview.getByText("확인할 줄",{exact:true}).first().waitFor();
  await page.keyboard.press("Escape");
  const other = join(temp,"다른 자료");
  await mkdir(other);
  await drop(other);
  assert.equal(await panel.getByLabel("작업 폴더 절대 경로").inputValue(),other);
  assert.equal(await panel.getByLabel("승인형 저장 허용").isChecked(),false);
  await panel.getByRole("button",{name:/패널 닫기|대화로 돌아가기/}).click();
  assert.equal((await api(page,"GET","/api/projects")).projects.find(p=>p.name==="자료 폴더").root,folder);
  assert.equal(await input.inputValue(),"드롭 테스트 초안");
  assert.equal(await page.evaluate(() => window.agsDesktop.droppedPath()),"");
  await cdp.detach();
}

// The hosted runner owns its clipboard. Local runs must not replace a user's copied data.
async function checkClipboard(desktop, page) {
  if (process.env.GITHUB_ACTIONS !== "true") {
    await desktop.evaluate(({ clipboard }) => {
      let buffer = "";
      const write = async text => { buffer = text; };
      clipboard.writeText = write;
      clipboard.readText = async () => buffer;
      if (clipboard.writeText !== write) throw new Error("Could not isolate test clipboard");
    });
  }
  assert.equal(await page.evaluate(() => window.agsDesktop.copyText("no click")), false);
  const button = name => page.getByRole("button", { name, exact: true });
  const markdown = "복사 예시\n\n~~~js\nconst value = 42;\n~~~";
  await message(page).fill(markdown);
  await message(page).press("Enter");
  await button("답변 복사").waitFor();
  async function copy(name, expected) {
    const action = button(name).last();
    await action.click();
    const status = action.locator("xpath=following-sibling::output[1]");
    await status.filter({ hasText: /.+/ }).waitFor();
    assert.equal(await status.textContent(), "복사했습니다.");
    assert.equal(await desktop.evaluate(async ({ clipboard }, text) =>
      (await clipboard.readText()).replaceAll("\r\n", "\n") === text, expected), true);
  }
  await copy("코드 복사", "const value = 42;");
  await copy("답변 복사", `[mock] 수신한 메시지: ${markdown}`);
  const source = await readFile(resolve("examples/extensions/review-workflow.ags.json"),"utf8");
  const {id} = JSON.parse(source);
  const {digest} = await api(page,"POST","/api/settings/plugins/preview",{source});
  await api(page,"POST","/api/settings/plugins",{source,digest,reviewed:true});
  const catalog = await api(page,"PUT","/api/settings/extensions/"+id,{enabled:true,approved:true,digest});
  const path = catalog.find(row=>row.id===id).workflowPath;
  const run = await api(page,"POST",path+"/start",{approved:true,input:markdown,target:{provider:"mock",model:""}});
  await api(page,"POST",path+"/invoke",{approved:true,run:run.id,step:"review"});
  await button("작업 목록").click();
  await page.getByRole("button",{name:/최근 완료한 순차 처리/}).click();
  await page.getByRole("list",{name:"최근 완료한 순차 처리"}).getByRole("button").click();
  const result = await api(page,"GET",path+"/history/"+run.id);
  assert.equal(result.run.status,"completed");
  await copy("결과 복사",result.run.text);
  await button("작업 목록 닫기").click();
  // Exercise the real key-copy control without granting any external access.
  await page.route("**/api/sessions/*/references", route => route.fulfill({ json: [{
    id: "example", project: "시험", path: "예시.md", start: 1, end: 1, version: "01234567", text: "합성 자료",
  }] }));
  await page.route("**/api/settings/developer-keys", route => route.fulfill({ json: { secret: "fake-copy-example" } }));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await button("이 대화 설정").click();
  await button("외부 앱 공유").click();
  await page.getByLabel("외부 앱 이름").fill("복사 시험");
  await page.getByRole("checkbox", { name: /예시.md/ }).check();
  await button("선택한 발췌 읽기 승인 및 키 발급").click();
  await copy("개발자 키 복사", "fake-copy-example");
}

async function desktopFixture(t) {
  const executablePath = resolve(process.env.AGS_DESKTOP_DIR || "dist/AGS-Desktop", "AGS.exe");
  const temp = await mkdtemp(join(tmpdir(), "ags desktop "));
  const env = {
    ...process.env, APPDATA: temp, AGS_STATE_DIR: join(temp, "state"), AGS_PORT: "0",
    PATH: join(process.env.SystemRoot, "System32"),
  };
  for (const key of Object.keys(env)) {
    if (/^AGS_.*API_KEY$/i.test(key) || key === "AGS_LOCAL_TOKEN" || key === "Path") delete env[key];
  }
  let desktop;
  t.after(async () => {
    if (desktop) await desktop.evaluate(({ app }) => app.exit(1)).catch(() => {});
    await rm(temp, { recursive: true, force: true, maxRetries: 5 });
  });
  async function open(directory = env.AGS_STATE_DIR) {
    desktop = await electron.launch({ executablePath, env:{...env, AGS_STATE_DIR:directory}, timeout: 20000 });
    // A real restore/focus request must not redirect the user's typing into the test app.
    await desktop.evaluate(({ app, BrowserWindow }) => {
      app.on("browser-window-created", (_event,window) => window.setFocusable(false));
      for (const window of BrowserWindow.getAllWindows()) window.setFocusable(false);
    });
    const page = await desktop.firstWindow({ timeout: 15000 });
    page.setDefaultTimeout(10000);
    await page.waitForLoadState("domcontentloaded");
    return page;
  }
  async function close(page) {
    const base = page.url();
    const closed = desktop.waitForEvent("close", { timeout: 12000 });
    await desktop.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
    await closed;
    desktop = undefined;
    await assert.rejects(fetch(base, { signal: AbortSignal.timeout(2000) }), /fetch failed/);
  }
  return { executablePath, env, temp, open, close, get desktop() { return desktop; } };
}

test("대화 목록이 손상된 채 종료해도 다시 열면 마지막 대화와 초안이 남는다", {timeout:60_000}, async t => {
  const fixture = await desktopFixture(t);
  const page = await fixture.open();
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  await message(page).fill("다음에 이어 쓸 메모");
  const id = await active(page);
  const [session] = await api(page, "GET", "/api/sessions");
  await page.route("**/api/sessions", route => route.fulfill({json:[{...session, id:undefined}]}), {times:1});
  await page.reload();
  await page.getByRole("alert").filter({hasText:"대화 목록"}).waitFor();
  await fixture.close(page);

  const reopened = await fixture.open();
  await message(reopened).waitFor();
  assert.equal(await active(reopened), id);
  assert.equal(await message(reopened).inputValue(), "다음에 이어 쓸 메모");
  await fixture.close(reopened);
});

test("열린 대화가 일시적으로 404인 채 종료해도 재시작하면 같은 대화와 초안으로 돌아온다", {timeout:60_000}, async t => {
  const fixture = await desktopFixture(t);
  const page = await fixture.open();
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  await message(page).fill("재시작 후 이어 쓸 메모");
  const id = await active(page);
  await page.route("**/api/sessions/" + id, route =>
    route.fulfill({status:404, json:{error:"unknown_session"}}), {times:1});
  await page.reload();
  await page.getByRole("button", {name:"대화 내용 다시 불러오기"}).waitFor();
  await fixture.close(page);
  const reopened = await fixture.open();
  await message(reopened).waitFor();
  assert.equal(await active(reopened), id);
  assert.equal(await message(reopened).inputValue(), "재시작 후 이어 쓸 메모");
  await fixture.close(reopened);
});

test("마지막 대화가 통째로 빠진 목록에서 종료해도 초안 없는 선택까지 유지한다", {timeout:60_000}, async t => {
  const fixture = await desktopFixture(t);
  const page = await fixture.open();
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  await message(page).waitFor();
  const id = await active(page);
  await page.route("**/api/sessions", route => route.fulfill({json:[]}), {times:1});
  await page.reload();
  const error = page.getByRole("alert").filter({hasText:"대화 목록"});
  await error.waitFor();
  await fixture.close(page);
  const reopened = await fixture.open();
  await message(reopened).waitFor();
  assert.equal(await active(reopened), id);
  await fixture.close(reopened);
});

test("데스크톱 설정에서 백업을 확인한 뒤 종료하고 새 폴더로만 복원한다", {timeout:90_000}, async t => {
  const fixture = await desktopFixture(t);
  const {temp, open, close} = fixture;
  const file = join(temp, "전시 예제 & 교정.ags-backup");
  const parent = join(temp, "복원 위치");
  // The picker may return a short path. Exercise the same alias distinction on every runner.
  const actual = join(temp, "실제 복원 위치");
  await mkdir(actual);
  await symlink(actual,parent,"junction");
  let page = await open();
  const button = (page,name) => page.getByRole("button",{name,exact:true});
  async function controls(page) {
    await button(page,"설정").click();
    await button(page,"고급 기능").click();
    await button(page,"백업 파일 만들기").waitFor({timeout:4000});
  }
  // Only replace the OS pickers. Use the shipped executable, server and backup format.
  async function dialogs({save, source, confirm=false, replaceWith}) {
    await fixture.desktop.evaluate(({dialog}, config) => {
      globalThis.questions = [];
      globalThis.parentPicks = 0;
      globalThis.restorePath = undefined;
      dialog.showErrorBox = title => globalThis.questions.push(title);
      dialog.showSaveDialogSync = () => config.save;
      dialog.showOpenDialogSync = (_window, options) => {
        if (options.properties.includes("openDirectory")) {
          globalThis.parentPicks++;
          return [config.parent];
        }
        return config.source ? [config.source] : undefined;
      };
      dialog.showMessageBoxSync = (...args) => {
        const options = args.at(-1);
        globalThis.detail = options.detail;
        globalThis.questions.push(options.message);
        if (options.buttons.includes("새 폴더에 복원")) {
          globalThis.restorePath = options.detail.split("\n").at(-1);
          if (config.replaceWith) process.getBuiltinModule("node:fs").copyFileSync(config.replaceWith,config.source);
        }
        return config.confirm && globalThis.questions.length === 1 ? 1 : options.cancelId;
      };
    },{save,source,parent,confirm,replaceWith});
  }
  async function question(pattern) {
    const limit = Date.now()+8000;
    do {
      const questions = await fixture.desktop.evaluate(()=>globalThis.questions);
      if (questions.some(q=>pattern.test(q))) return;
      await new Promise(r=>setTimeout(r,50));
    } while (Date.now()<limit);
    assert.fail("데스크톱 확인 창 누락 "+pattern);
  }
  await button(page,"첫 대화 시작").click();
  await message(page).fill("전시 인쇄본 확정");
  await message(page).press("Enter");
  await button(page,"답변 복사").waitFor();
  const id = await active(page);
  await message(page).fill("미전송 교정 메모");
  await controls(page);
  const save = () => button(page,"백업 파일 만들기");
  await dialogs({save:file});
  await save().evaluate(el=>el.click());
  await save().click();
  await question(/종료하고 백업/);
  assert.equal(await fixture.desktop.evaluate(()=>globalThis.questions.length),1);
  await assert.rejects(readFile(file),{code:"ENOENT"});
  const occupied = join(temp,"기존.ags-backup");
  await writeFile(occupied,"기존 파일");
  await dialogs({save:occupied,confirm:true});
  await save().click();
  await question(/새 파일/);
  assert.equal(await readFile(occupied,"utf8"),"기존 파일");
  await dialogs({save:join(fixture.env.AGS_STATE_DIR,"내부.ags-backup"),confirm:true});
  await save().click();
  await question(/작업실 밖/);

  // A cancelled beforeunload must not leave an export armed for a later normal close.
  const resume = join(await fixture.desktop.evaluate(({app})=>app.getPath("userData")),"resume.bin");
  await mkdir(resume);
  page.on("dialog", () => {});
  await dialogs({save:file,confirm:true});
  await save().click();
  await question(/초안을 저장하지 못했습니다/);
  await rm(resume,{recursive:true});
  await close(page);
  await assert.rejects(readFile(file),{code:"ENOENT"});
  page = await open();
  await message(page).waitFor();
  assert.equal(await message(page).inputValue(),"미전송 교정 메모");
  await controls(page);
  await dialogs({save:file,confirm:true});
  const exited = fixture.desktop.waitForEvent("close",{timeout:15000});
  await save().click();
  await exited;
  const data = await readFile(file,"utf8");
  assert.ok(data.includes("전시 인쇄본 확정"));
  assert.ok(!data.includes("미전송 교정 메모"));
  const original = await open();
  await message(original).waitFor();
  assert.equal(await message(original).inputValue(),"미전송 교정 메모");
  await controls(original);
  const restore = button(original,"백업에서 복원");
  await dialogs({source:file});
  await restore.click();
  await question(/새 폴더에 복원/);
  const summary = await fixture.desktop.evaluate(()=>globalThis.detail);
  assert.match(summary,/프로젝트 \d+개.*대화 1개.*1턴/);
  assert.ok(summary.split("\n").includes(file));
  assert.equal(dirname(await fixture.desktop.evaluate(()=>globalThis.restorePath)),await realpath(actual));
  assert.doesNotMatch(summary,/전시 인쇄본 확정|미전송 교정 메모|[a-f0-9]{64}/);
  assert.deepEqual(await readdir(parent),[]);
  await dialogs({source:occupied,confirm:true});
  await restore.click();
  await question(/백업 파일을 확인하지 못했습니다/);
  assert.equal(await fixture.desktop.evaluate(()=>globalThis.parentPicks),0);
  assert.deepEqual(await readdir(parent),[]);
  // Replace the file at confirmation with another valid backup with the same counts.
  const alternate = join(temp,"교체할 백업.ags-backup");
  const payload = data.slice(0,data.lastIndexOf('["sha256"')).replaceAll("전시 인쇄본 확정","다른 인쇄본 확정");
  const digest = createHash("sha256").update(payload).digest("hex");
  await writeFile(alternate,payload+JSON.stringify(["sha256",digest])+"\n");
  const selected = join(temp,"선택한 백업.ags-backup");
  await copyFile(file,selected);
  await dialogs({source:selected,confirm:true,replaceWith:alternate});
  await restore.click();
  await question(/백업 파일이 바뀌었습니다/);
  assert.equal(await active(original),id);
  const recent = join(await fixture.desktop.evaluate(({app})=>app.getPath("userData")),"recent-workspaces.bin");
  await assert.rejects(readFile(recent),{code:"ENOENT"});
  assert.deepEqual(await readdir(parent),[]);
  await dialogs({source:file,confirm:true});
  await restore.click();
  await question(/복원했습니다/);
  const names = await readdir(parent);
  assert.equal(names.length,1);
  assert.equal(await active(original),id);
  const destination = join(parent,names[0]);
  assert.equal(await fixture.desktop.evaluate(()=>globalThis.restorePath),await realpath(destination));
  await close(original);
  const restored = await open(destination);
  await restored.locator(".session-link").filter({hasText:"전시 인쇄본 확정"}).click();
  await restored.getByText("[mock] 수신한 메시지: 전시 인쇄본 확정",{exact:true}).waitFor();
  assert.equal(await active(restored),id);
  assert.equal(await message(restored).inputValue(),"");
  await assert.rejects(readFile(join(await fixture.desktop.evaluate(({app})=>app.getPath("userData")),"recent-workspaces.bin")),{code:"ENOENT"});
  await close(restored);

  // The recent list must follow the same workspace even when reopened through a junction.
  const alias = join(temp,"다른 실행 경로");
  await symlink(await realpath(fixture.env.AGS_STATE_DIR),alias,"junction");
  const reopened = await open(alias);
  await controls(reopened);
  const other = button(reopened,"다른 작업실 열기");
  await other.waitFor({timeout:3000});
  // Capture native menu callbacks and launches without leaving secondary apps running on CI.
  const history = await fixture.desktop.evaluate(({app,Menu})=>{
    globalThis.menus = [];
    Menu.prototype.popup = function() { globalThis.menus.push(this.items); };
    const cp = process.getBuiltinModule("node:child_process");
    globalThis.launches = [];
    const start = cp.spawn;
    cp.spawn = (exe,args,options)=>{
      if (exe !== process.execPath) return start(exe,args,options);
      globalThis.launches.push([args,options.env.AGS_STATE_DIR,options.env.AGS_PORT,options.env.AGS_DESKTOP_REOPEN]);
      const child = new (process.getBuiltinModule("node:events").EventEmitter)();
      child.unref = ()=>{};
      if (options.stdio[3]==="ipc") queueMicrotask(()=>child.emit("message","workspace-shown"));
      return child;
    };
    return app.getPath("userData");
  });
  const recentFile = join(history,"recent-workspaces.bin");
  assert.ok(!(await readFile(recentFile)).includes(Buffer.from(destination)));
  const launches = () => fixture.desktop.evaluate(()=>globalThis.launches);
  async function menu() {
    await other.click();
    return fixture.desktop.evaluate(()=>globalThis.menus.at(-1).map(item=>item.label));
  }
  const pick = index => fixture.desktop.evaluate((_electron,i)=>globalThis.menus.at(-1)[i].click(),index);
  const forget = (label,menuIndex=-1) => fixture.desktop.evaluate((_electron,[text,i])=>{
    const menu = globalThis.menus.at(i).find(item=>item.label==="최근 목록에서 빼기");
    const selected = menu?.submenu.items.find(item=>item.label===text);
    if (!selected) throw new Error("최근 작업실 개별 제거 메뉴 누락");
    selected.click();
  },[label,menuIndex]);
  await other.evaluate(el=>el.click());
  await dialogs({});
  const firstMenu = await menu();
  assert.equal(await fixture.desktop.evaluate(()=>globalThis.menus.length),1);
  const index = firstMenu.findIndex(text=>text?.includes(names[0]));
  assert.ok(index>=0);
  await pick(index);
  await question(/작업실을 열까요/);
  assert.deepEqual(await launches(),[]);
  await dialogs({confirm:true});
  await menu();
  await pick(index);
  const originalPath = await realpath(destination);
  assert.deepEqual(await launches(),[[[],originalPath,"0","1"]]);
  assert.equal(await active(reopened),id);
  const moved = join(parent,"이전 작업실 & 검토");
  await rename(destination,moved);
  await dialogs({confirm:true});
  await menu();
  await pick(index);
  await question(/열 수 없습니다/);
  assert.deepEqual(await readdir(parent),[basename(moved)]);

  async function folder(path) {
    await dialogs({confirm:true});
    await fixture.desktop.evaluate(({dialog},p)=>{dialog.showOpenDialogSync=()=>[p];},path);
    await pick((await menu()).indexOf("폴더에서 선택…"));
  }
  await folder(parent);
  await question(/열 수 없습니다/);
  assert.deepEqual(await readdir(parent),[basename(moved)]);
  await folder(fixture.env.AGS_STATE_DIR);
  await question(/현재 작업실/);
  const invalid = join(parent,"sessions.sqlite");
  await writeFile(invalid,"사용자 문서");
  await folder(parent);
  await question(/열 수 없습니다/);
  assert.equal(await readFile(invalid,"utf8"),"사용자 문서");
  await rm(invalid);
  const unrelated = new DatabaseSync(invalid);
  unrelated.exec("CREATE TABLE example(id TEXT); PRAGMA user_version=1");
  unrelated.close();
  const before = await readFile(invalid);
  await folder(parent);
  await question(/열 수 없습니다/);
  assert.deepEqual(await readFile(invalid),before);
  const future = join(parent,"새 버전");
  await mkdir(future);
  await copyFile(join(moved,"sessions.sqlite"),join(future,"sessions.sqlite"));
  const newer = new DatabaseSync(join(future,"sessions.sqlite"));
  newer.exec("PRAGMA user_version=9999");
  newer.close();
  await folder(future);
  await question(/열 수 없습니다/);
  assert.equal((await launches()).length,1);
  await folder(moved);
  assert.equal((await launches()).length,2);
  assert.equal((await launches())[1][1],await realpath(moved));
  await folder(moved);
  assert.equal((await menu()).filter(text=>text?.includes("이전 작업실")).length,1);
  // Both the moved folder and the old, unreachable path are still listed.
  const stale = firstMenu[index];
  const snapshot = await readFile(recentFile);
  await dialogs({});
  await forget(stale);
  await question(/최근 목록에서 뺄까요/);
  assert.ok((await fixture.desktop.evaluate(()=>globalThis.detail)).includes(originalPath));
  assert.deepEqual(await readFile(recentFile),snapshot);
  const beforeRemoval = await menu();
  await dialogs({confirm:true});
  // The first menu was built before the new location was added. Keep that newer entry.
  await forget(stale,0);
  assert.deepEqual(await menu(),beforeRemoval.filter(text=>text!==stale));
  assert.ok(!(await readdir(parent)).includes(names[0]));
  assert.equal((await launches()).length,3);
  for (let i=1;i<=5;i++) {
    const next = join(parent,`예제 ${i}`);
    await mkdir(next);
    await copyFile(join(moved,"sessions.sqlite"),join(next,"sessions.sqlite"));
    await folder(next);
  }
  const updated = await menu();
  assert.deepEqual(updated.filter(text=>text?.includes(" · ")).map(text=>text.split("   ·")[0]),
    ["예제 5","예제 4","예제 3","예제 2","예제 1"]);
  await dialogs({});
  await pick(updated.indexOf("최근 목록 비우기…"));
  assert.deepEqual(await menu(),updated);
  const middle = updated.find(text=>text?.includes("예제 3"));
  const database = join(parent,"예제 3","sessions.sqlite");
  const contents = await readFile(database);
  await dialogs({confirm:true});
  await forget(middle);
  assert.deepEqual(await menu(),updated.filter(text=>text!==middle));
  assert.deepEqual(await readFile(database),contents);
  assert.ok(!(await readFile(recentFile)).includes(Buffer.from("예제 4")));
  // An old menu must not overwrite history that became unreadable after it opened.
  await writeFile(recentFile,"손상된 목록");
  await dialogs({confirm:true});
  await forget(updated.find(text=>text?.includes("예제 4")));
  await question(/최근 목록에서 빼지 못했습니다/);
  assert.equal(await readFile(recentFile,"utf8"),"손상된 목록");
  const unreadable = await menu();
  assert.ok(unreadable.includes("최근 목록을 읽을 수 없습니다"));
  assert.ok(!unreadable.includes("최근 목록에서 빼기"));
  await folder(moved);
  await question(/최근 목록에 저장하지 못했습니다/);
  assert.equal((await launches()).length,9);
  assert.equal(await readFile(recentFile,"utf8"),"손상된 목록");
  await dialogs({confirm:true});
  await pick((await menu()).indexOf("최근 목록 비우기…"));
  assert.ok((await menu()).includes("최근 작업실 없음"));
  await assert.rejects(readFile(recentFile),{code:"ENOENT"});
  assert.ok((await readdir(moved)).includes("sessions.sqlite"));
  await close(reopened);
});

test("백업 완료 후 선택한 작업실에서 초안을 이어 쓰고 DB가 교체되면 다시 열지 않는다", {timeout:60_000}, async t => {
  const fixture = await desktopFixture(t);
  const folder = join(fixture.temp,"복원한 작업실");
  const page = await fixture.open(folder);
  await page.getByRole("button",{name:"첫 대화 시작"}).click();
  await message(page).fill("저장할 교정 기록");
  await message(page).press("Enter");
  await page.getByRole("button",{name:"답변 복사"}).waitFor();
  const id = await active(page);
  const profile = await fixture.desktop.evaluate(({app})=>app.getPath("userData"));
  const error = join(fixture.temp,"안내.txt");
  async function exportAndContinue(current,file,replace=false) {
    const button = name=>current.getByRole("button",{name,exact:true});
    await button("설정").click();
    await button("고급 기능").click();
    await fixture.desktop.evaluate(({dialog},config)=>{
      const fs = process.getBuiltinModule("node:fs");
      dialog.showErrorBox = title=>fs.writeFileSync(config.error,title);
      dialog.showSaveDialogSync = ()=>config.file;
      dialog.showMessageBoxSync = (...args)=>{
        const options = args.at(-1);
        if (options.buttons.includes("종료하고 백업")) return 1;
        if (!options.buttons.includes("작업실 다시 열기")) return options.cancelId;
        globalThis.saved = options;
        if (config.replace) {
          fs.renameSync(config.db,config.db+".old");
          fs.copyFileSync(config.db+".old",config.db);
        }
        return options.buttons.indexOf("작업실 다시 열기");
      };
    },{file,error,replace,db:join(folder,"sessions.sqlite")});
    const event = fixture.desktop.waitForEvent(replace ? "close" : "window",{timeout:15000});
    const [next] = await Promise.all([event,button("백업 파일 만들기").click()]);
    return next;
  }
  const file = join(fixture.temp,"첫 저장.ags-backup");
  await message(page).fill("백업 밖의 초안");
  // Model a browser preconnection that outlives the window without sending a request.
  const idle = createConnection({host:"127.0.0.1", port:Number(new URL(page.url()).port)});
  t.after(() => idle.destroy());
  await once(idle, "connect");
  const next = await exportAndContinue(page,file);
  await message(next).waitFor({timeout:10000});
  assert.ok(page.isClosed());
  assert.equal(fixture.desktop.windows().length,1);
  assert.equal(await fixture.desktop.evaluate(({app})=>app.getPath("userData")),profile);
  const saved = await fixture.desktop.evaluate(()=>globalThis.saved);
  assert.equal(saved.buttons[saved.defaultId],"닫기");
  assert.equal(saved.cancelId,saved.defaultId);
  assert.ok(saved.detail.includes(file));
  assert.equal(await active(next),id);
  assert.equal(await message(next).inputValue(),"백업 밖의 초안");
  const data = await readFile(file,"utf8");
  assert.ok(data.includes("저장할 교정 기록") && !data.includes("백업 밖의 초안"));
  await assert.rejects(readFile(join(profile,"recent-workspaces.bin")),{code:"ENOENT"});
  await message(next).fill("다시 열고 보낸 기록");
  await message(next).press("Enter");
  await next.getByText("[mock] 수신한 메시지: 다시 열고 보낸 기록",{exact:true}).waitFor({timeout:10000});
  const second = join(fixture.temp,"두 번째 저장.ags-backup");
  await exportAndContinue(next,second,true);
  assert.match(await readFile(error,"utf8"),/작업실을 다시 열 수 없습니다/);
  assert.ok((await readFile(second,"utf8")).includes("다시 열고 보낸 기록"));
});

test("이미 열린 작업실로 이동하면 두 창의 제목과 초안을 유지하고 외부 DB 잠금은 거부한다", {timeout:60_000}, async t => {
  const source = await desktopFixture(t);
  const target = await desktopFixture(t);
  target.env.APPDATA = source.env.APPDATA;
  const name = "같은 폴더 이름";
  const a = await source.open(join(source.temp,name));
  // Windows can spell the temp directory with a short name. Exercise two paths on every runner.
  const parent = join(target.temp,"실제 폴더");
  const alias = join(target.temp,"연결 경로");
  await mkdir(parent);
  await symlink(parent,alias,"junction");
  const originalPath = join(alias,name);
  const b = await target.open(originalPath);
  const folder = await realpath(join(parent,name));
  const button = label => a.getByRole("button",{name:label,exact:true});
  await button("첫 대화 시작").click();
  await b.getByRole("button",{name:"첫 대화 시작"}).click();
  await message(a).fill("원본 초안");
  await message(b).fill("복원본 초안");
  // CDP can send keys even to a non-focusable native window. Leave neither editor active.
  await message(a).blur();
  await message(b).blur();
  assert.equal(await message(a).inputValue(),"원본 초안");
  assert.equal(await message(b).inputValue(),"복원본 초안");
  const title = ({BrowserWindow}) => BrowserWindow.getAllWindows()[0].getTitle();
  const first = await source.desktop.evaluate(title);
  const second = await target.desktop.evaluate(title);
  const stored = await target.desktop.evaluate(({app})=>app.getPath("userData"));
  assert.equal(basename(stored),createHash("sha256").update(folder.toLowerCase()).digest("hex"));
  assert.notEqual(first,second);
  for (const text of [first,second]) assert.match(text,/^AGS · 작업실 [0-9A-F]{6}$/);
  assert.equal(await b.title(),"AGS · 작업실");
  // Check the default label without ever launching the user's real workspace.
  assert.equal(await source.desktop.evaluate(({app})=>{
    const path = process.getBuiltinModule("node:path");
    const load = process.getBuiltinModule("node:module").createRequire(path.join(app.getAppPath(),"main.cjs"));
    const {workspaceLabel,workspaceIdentity} = load("./workspaces.cjs");
    return workspaceLabel(workspaceIdentity(path.join(process.getBuiltinModule("node:os").homedir(),".ags","private")));
  }),"기본 작업실");
  await target.desktop.evaluate(({app,BrowserWindow})=>{
    const window = BrowserWindow.getAllWindows()[0];
    // Observe the precondition before AGS restores the window in its own listener.
    globalThis.activations = [];
    app.prependListener("second-instance",()=>globalThis.activations.push(window.isMinimized()));
    const focus = window.focus.bind(window);
    globalThis.focusRequests = 0;
    window.focus = () => { globalThis.focusRequests++; focus(); };
  });
  // Only the picker and confirmations are simulated. Run the real single-instance handoff.
  await source.desktop.evaluate(({dialog,Menu},path)=>{
    globalThis.prompts = [];
    globalThis.popups = 0;
    Menu.prototype.popup = function(){ globalThis.popups++; globalThis.options = this.items; };
    dialog.showOpenDialogSync = ()=>[path];
    dialog.showMessageBoxSync = (_window,options)=>{
      globalThis.prompts.push(options.message);
      if (options.buttons.includes("작업실 열기")) {
        globalThis.confirmed = options.detail;
        return 1;
      }
      return options.buttons.includes("목록 비우기") || options.buttons.includes("목록에서 빼기") ? 1 : 0;
    };
  },folder);
  async function select(text,fromPalette=false) {
    if (fromPalette) await openFromPalette();
    else await button("다른 작업실 열기").click();
    await source.desktop.evaluate((_electron,label)=>{
      const selected = globalThis.options.find(item=>item.label?.includes(label));
      if (!selected) throw new Error("Missing workspace menu item");
      selected.click();
    },text);
  }
  async function until(step,check) {
    for (let i=0;i<120;i++) {
      if (await check()) return;
      await new Promise(resolve=>setTimeout(resolve,75));
    }
    assert.fail(`작업실 전환 시간 초과 · ${step}`);
  }
  const visibleAfter = count => target.desktop.evaluate(({BrowserWindow},expected)=>{
    const window = BrowserWindow.getAllWindows()[0];
    return globalThis.activations.length===expected && window.isVisible() && !window.isMinimized();
  },count);
  const label = second.slice("AGS · ".length);
  const history = join(await source.desktop.evaluate(({app})=>app.getPath("userData")),"recent-workspaces.bin");
  async function openFromPalette() {
    await button("설정 닫기").click();
    const input = message(a);
    const command = a.getByRole("combobox",{name:"명령 검색"});
    const option = a.getByRole("option",{name:/다른 작업실 열기/});
    const popupCount = ()=>source.desktop.evaluate(()=>globalThis.popups);
    const count = await popupCount();
    const saved = await readFile(history);
    const selection = ()=>input.evaluate(el=>[document.activeElement===el,el.selectionStart,el.selectionEnd,el.selectionDirection]);
    await input.evaluate(el=>{el.focus();el.setSelectionRange(1,4,"backward");});
    assert.deepEqual(await selection(),[true,1,4,"backward"]);
    await a.keyboard.press("Control+k");
    await command.fill("최근 작업실");
    await option.waitFor({timeout:2500});
    assert.ok(!(await a.getByRole("dialog",{name:"명령 팔레트"}).innerText()).includes(label));
    await command.dispatchEvent("compositionstart");
    await command.press("Enter");
    await command.dispatchEvent("compositionend");
    await command.dispatchEvent("keydown",{key:"Enter"});
    await option.evaluate(el=>el.click());
    assert.equal(await popupCount(),count);
    await command.press("Enter");
    await until("Ctrl+K에서 메뉴 열기",async()=>await popupCount()===count+1);
    await command.waitFor({state:"hidden"});
    assert.equal(await input.inputValue(),"원본 초안");
    assert.deepEqual(await selection(),[true,1,4,"backward"]);
    assert.deepEqual(await readFile(history),saved);
    // Dismiss without picking anything, then use the same menu in a narrow window.
    const size = await a.evaluate(()=>({width:innerWidth,height:innerHeight}));
    await a.setViewportSize({width:375,height:812});
    await a.keyboard.press("Control+k");
    await a.getByRole("dialog",{name:"명령 팔레트"}).getByRole("button",{name:"작업실",exact:true}).click();
    assert.ok(await option.evaluate(el=>innerWidth===375 && el.scrollWidth<=el.clientWidth &&
      el.getBoundingClientRect().height>=44));
    await option.click();
    await until("작업실 검색 결과에서 메뉴 열기",async()=>await popupCount()===count+2);
    await command.waitFor({state:"hidden"});
    assert.deepEqual(await selection(),[true,1,4,"backward"]);
    assert.deepEqual(await readFile(history),saved);
    await a.setViewportSize(size);
  }
  const holdActivation = () => source.desktop.evaluate(()=>{
    globalThis.finish = undefined;
    const cp = process.getBuiltinModule("node:child_process");
    const spawn = cp.spawn;
    cp.spawn = (exe,args,options) => {
      if (exe !== process.execPath || options.env.AGS_DESKTOP_REOPEN !== "focus-only") return spawn(exe,args,options);
      cp.spawn = spawn;
      return { on(event,callback) { if (event==="exit") globalThis.finish = callback; }, unref() {} };
    };
  });
  async function removeWhileWaiting() {
    await button("다른 작업실 열기").click();
    await source.desktop.evaluate(()=>{
      const remove = globalThis.options.find(item=>item.label==="최근 목록에서 빼기");
      remove.submenu.items[0].click();
      globalThis.finish(0);
    });
    await button("다른 작업실 열기").click();
    return source.desktop.evaluate(()=>globalThis.options.map(item=>item.label));
  }
  // The editor can be ready before loadURL finishes. A late show() undoes minimize().
  await until("대상 창 첫 표시",()=>visibleAfter(0));
  await button("설정").click();
  await button("고급 기능").click();
  for (const [index,item] of ["폴더에서 선택…",label].entries()) {
    const route = index ? "최근 목록" : "폴더 선택";
    // Only drive the setup state. The selection and the restore under test run once.
    await until(`${route} 전 최소화`,()=>target.desktop.evaluate(({BrowserWindow})=>{
      const window = BrowserWindow.getAllWindows()[0];
      if (window.isMinimized()) return true;
      window.minimize();
      return false;
    }));
    assert.equal(await message(b).inputValue(),"복원본 초안");
    await select(item,index===1);
    assert.ok((await source.desktop.evaluate(()=>globalThis.confirmed)).includes(label));
    await until(`${route} 후 기존 창 복원`,()=>visibleAfter(index+1));
    assert.ok(await target.desktop.evaluate(()=>globalThis.activations.at(-1)),`${route} 요청 전에 창이 이미 복원됨`);
    assert.deepEqual(await target.desktop.evaluate(({BrowserWindow})=>{
      const window = BrowserWindow.getAllWindows()[0];
      return [globalThis.focusRequests, window.isFocusable(), window.isFocused()];
    }),[index+1,false,false]);
    await b.keyboard.press(index ? "k" : "s");
    assert.equal(await message(b).inputValue(),"복원본 초안");
    await b.keyboard.press("Backspace");
    await until(`${route} 후 최근 목록 확인`,()=>readFile(history).then(()=>true,()=>false));
    assert.equal(target.desktop.windows().length,1);
    assert.equal(await message(b).inputValue(),"복원본 초안");
    assert.equal(await target.desktop.evaluate(title),second);
  }
  await button("설정").click();
  // A late activation result cannot bring back the last entry after it was removed.
  await holdActivation();
  await select(label);
  assert.ok((await removeWhileWaiting()).includes("최근 작업실 없음"));
  await assert.rejects(readFile(history),{code:"ENOENT"});
  await select("폴더에서 선택…");
  await until("제거한 작업실 다시 등록",()=>readFile(history).then(()=>true,()=>false));
  assert.equal(await message(b).inputValue(),"복원본 초안");
  await target.close(b);
  // The picker reopens a closed workspace by its physical path, not the launch spelling.
  const resumed = await target.open(folder);
  await message(resumed).waitFor();
  assert.equal(await target.desktop.evaluate(({app})=>app.getPath("userData")),stored);
  assert.equal(await message(resumed).inputValue(),"복원본 초안");
  assert.equal(await target.desktop.evaluate(title),second);
  await message(resumed).fill("실제 경로에서 이어 쓴 초안");
  await message(resumed).blur();
  await target.close(resumed);
  const linked = await target.open(originalPath);
  await message(linked).waitFor();
  assert.equal(await message(linked).inputValue(),"실제 경로에서 이어 쓴 초안");
  await target.close(linked);

  // A different app may hold the lock. Do not start an AGS server or create a recent entry.
  const external = join(source.temp,"외부 DB");
  await mkdir(external);
  const locked = new DatabaseSync(join(external,"sessions.sqlite"));
  const previous = await readFile(history);
  try {
    locked.exec("BEGIN EXCLUSIVE; CREATE TABLE sample(id INTEGER)");
    await source.desktop.evaluate(({dialog},path)=>{dialog.showOpenDialogSync=()=>[path];},external);
    await select("폴더에서 선택…");
    await until("외부 DB 잠금 안내",()=>source.desktop.evaluate(()=>globalThis.prompts.some(text=>text.includes("사용 중"))));
    assert.deepEqual(await readFile(history),previous);
    // Simulate a successful handoff for a different path while removing the original.
    await holdActivation();
    await select("폴더에서 선택…");
    const remaining = await removeWhileWaiting();
    assert.ok(remaining.some(text=>text?.includes("외부 DB")));
    assert.ok(!remaining.some(text=>text?.includes(label)));
    // Hold the handoff result until after the user has explicitly cleared the list.
    await holdActivation();
    await select("폴더에서 선택…");
    await select("최근 목록 비우기…");
    await source.desktop.evaluate(()=>globalThis.finish(0));
    await assert.rejects(readFile(history),{code:"ENOENT"});
  } finally { locked.close(); }
  await button("설정 닫기").click();
  assert.equal(await message(a).inputValue(),"원본 초안");
  assert.equal(await source.desktop.evaluate(title),first);
  await source.close(a);
});

test("다른 작업실에서 기본 작업실을 한 번만 표시하고 최근 목록을 건드리지 않고 돌아간다", {timeout:60_000}, async t => {
  const other = await desktopFixture(t);
  const home = await desktopFixture(t);
  const root = await mkdtemp(join(tmpdir(),"ags home "));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}));
  const user = join(await realpath(root),"테스트 홈");
  const alias = join(user,".ags","private");
  const folder = join(root,"실제 기본 폴더");
  await mkdir(dirname(alias),{recursive:true});
  // Keep Chromium's app data and temp paths under the same synthetic Windows profile.
  const local = join(user,"AppData","Local");
  const profileEnv = {USERPROFILE:user,APPDATA:join(user,"AppData","Roaming"),
    LOCALAPPDATA:local,TEMP:join(local,"Temp"),TMP:join(local,"Temp")};
  await mkdir(profileEnv.APPDATA,{recursive:true});
  await mkdir(profileEnv.TEMP,{recursive:true});
  Object.assign(other.env,profileEnv);
  Object.assign(home.env,profileEnv);
  // Let AGS save the draft in its original profile before moving the data folder.
  const original = await home.open(alias);
  await original.getByRole("button",{name:"첫 대화 시작"}).click();
  await message(original).fill("기본 초안");
  await message(original).blur();
  const legacy = await home.desktop.evaluate(({app})=>app.getPath("userData"));
  await home.close(original);
  await rename(alias,folder);
  await symlink(folder,alias,"junction");
  const a = await other.open();
  const b = await home.open(alias);
  await a.getByRole("button",{name:"첫 대화 시작"}).click();
  await message(a).fill("복원본 초안");
  await message(b).waitFor();
  assert.equal(await message(b).inputValue(),"기본 초안");
  const shortcut = "기본 작업실 열기";
  for (const [fixture,page] of [[other,a],[home,b]]) {
    // Never select a shortcut that could point to the real user's data.
    assert.ok(await fixture.desktop.evaluate((_electron,dir)=>process.getBuiltinModule("node:os").homedir()===dir,user));
    await page.getByRole("button",{name:"설정",exact:true}).click();
    await page.getByRole("button",{name:"고급 기능",exact:true}).click();
    await fixture.desktop.evaluate(({Menu})=>{
      Menu.prototype.popup = function(){ globalThis.menu = this.items; };
    });
  }
  async function labels(fixture,page) {
    await page.getByRole("button",{name:"다른 작업실 열기"}).click();
    return fixture.desktop.evaluate(()=>globalThis.menu.map(item=>item.label));
  }
  assert.ok(!(await labels(home,b)).includes(shortcut));
  assert.ok((await labels(other,a)).includes(shortcut));
  const physical = await realpath(folder);
  const history = join(await other.desktop.evaluate(({app})=>app.getPath("userData")),"recent-workspaces.bin");
  await home.desktop.evaluate(({app})=>{
    globalThis.activations = 0;
    app.on("second-instance",()=>globalThis.activations++);
  });
  await other.desktop.evaluate(({dialog},path)=>{
    globalThis.launches = [];
    dialog.showOpenDialogSync = ()=>[path];
    const cp = process.getBuiltinModule("node:child_process");
    const spawn = cp.spawn;
    cp.spawn = (exe,args,options)=>{
      if (exe !== process.execPath) return spawn(exe,args,options);
      const mode = options.env.AGS_DESKTOP_REOPEN;
      globalThis.launches.push([options.env.AGS_STATE_DIR,mode]);
      // Only run the real handoff. Don't leave an untracked window on the runner.
      if (mode !== "focus-only") {
        const child = new (process.getBuiltinModule("node:events").EventEmitter)();
        child.unref = ()=>{};
        if (options.stdio[3]==="ipc") queueMicrotask(()=>child.emit("message","workspace-shown"));
        return child;
      }
      const child = spawn(exe,args,options);
      globalThis.exit = new Promise(resolve=>child.once("exit",resolve));
      return child;
    };
  },physical);
  async function pick(label,approve=true) {
    await labels(other,a);
    return other.desktop.evaluate(async ({dialog},[text,confirmed])=>{
      const prompts = [];
      dialog.showMessageBoxSync = (_window,options)=>{
        prompts.push(options.detail);
        return confirmed && (options.buttons.includes("작업실 열기") || options.buttons.includes("목록 비우기")) ? 1 : 0;
      };
      globalThis.exit = undefined;
      globalThis.menu.find(item=>item.label===text).click();
      return {prompts, launches:globalThis.launches, code:await globalThis.exit};
    },[label,approve]);
  }
  const cancelled = await pick(shortcut,false);
  assert.ok(cancelled.prompts[0].includes("기본 작업실\n"+physical));
  assert.deepEqual(cancelled.launches,[]);
  assert.equal((await pick(shortcut)).code,0);
  assert.equal(await home.desktop.evaluate(()=>globalThis.activations),1);
  await b.getByRole("button",{name:"설정 닫기"}).click();
  assert.equal(await message(b).inputValue(),"기본 초안");
  await home.close(b);
  await assert.rejects(readFile(history),{code:"ENOENT"});
  const recentFolders = Array.from({length:5},(_,i)=>join(root,"최근 "+i));
  await other.desktop.evaluate(({safeStorage},[file,list])=>{
    process.getBuiltinModule("node:fs").writeFileSync(file,safeStorage.encryptString(JSON.stringify(list)));
  },[history,recentFolders]);
  const before = await readFile(history);
  const {launches} = await pick(shortcut);
  assert.deepEqual(launches,[[physical,"focus-only"],[physical,"default"]]);
  assert.deepEqual(await readFile(history),before);
  // Replay the menu's launch parameters in a managed window to verify draft recovery.
  home.env.AGS_DESKTOP_REOPEN = launches[1][1];
  const again = await home.open(launches[1][0]);
  await message(again).waitFor();
  assert.equal(await home.desktop.evaluate(({app})=>app.getPath("userData")),legacy);
  assert.equal(await message(again).inputValue(),"기본 초안");
  await home.close(again);
  assert.deepEqual((await pick("폴더에서 선택…")).launches.at(-1),[physical,"default"]);
  const recent = await labels(other,a);
  assert.equal(recent.filter(label=>label?.includes("기본 작업실")).length,1);
  assert.ok(!recent.includes(shortcut));
  const listed = recent.find(label=>label?.includes("기본 작업실"));
  assert.deepEqual((await pick(listed)).launches.at(-1),[physical,"default"]);
  await pick("최근 목록 비우기…");
  assert.ok((await labels(other,a)).includes(shortcut));
  await rename(alias,alias+"-old");
  assert.equal((await pick(shortcut)).launches.length,4);
  await assert.rejects(realpath(alias),{code:"ENOENT"});
  // A different valid workspace behind the same junction was never confirmed.
  await mkdir(alias);
  await copyFile(join(folder,"sessions.sqlite"),join(alias,"sessions.sqlite"));
  assert.equal((await pick(shortcut)).launches.length,4);
  await assert.rejects(readFile(history),{code:"ENOENT"});
  await a.getByRole("button",{name:"설정 닫기"}).click();
  assert.equal(await message(a).inputValue(),"복원본 초안");
  await other.close(a);
});

test("옮긴 최근 작업실은 두 경로를 확인하고 창이 표시된 뒤 목록에서 교체한다", {timeout:60_000}, async t => {
  const fixture = await desktopFixture(t);
  const root = await realpath(fixture.temp);
  const old = join(root,"이전 위치");
  const moved = join(root,"옮긴 작업실");
  const first = await fixture.open(old);
  await first.getByRole("button",{name:"첫 대화 시작"}).click();
  await fixture.close(first);
  await rename(old,moved);
  const page = await fixture.open();
  await page.getByRole("button",{name:"첫 대화 시작"}).click();
  await page.getByRole("button",{name:"설정",exact:true}).click();
  await page.getByRole("button",{name:"고급 기능"}).click();
  const others = [1,2,3,4].map(i=>join(root,"다른 위치 "+i));
  const history = await fixture.desktop.evaluate(({app,Menu,safeStorage},[previous,rest])=>{
    const file = process.getBuiltinModule("node:path").join(app.getPath("userData"),"recent-workspaces.bin");
    const list = [rest[0],previous,...rest.slice(1)];
    process.getBuiltinModule("node:fs").writeFileSync(file,safeStorage.encryptString(JSON.stringify(list)));
    Menu.prototype.popup = function(){ globalThis.menu = this.items; };
    const cp = process.getBuiltinModule("node:child_process");
    const spawn = cp.spawn;
    cp.spawn = (exe,args,options)=>{
      if (exe !== process.execPath) return spawn(exe,args,options);
      const child = new (process.getBuiltinModule("node:events").EventEmitter)();
      child.unref = ()=>{};
      globalThis.launch = [options.env.AGS_STATE_DIR,options.env.AGS_DESKTOP_REOPEN];
      child.connected = options.stdio[3]==="ipc";
      child.disconnect = ()=>{ child.connected = false; child.emit("disconnect"); };
      globalThis.connected = ()=>child.connected;
      globalThis.finish = (event,code)=>child.emit(event,code);
      return child;
    };
    return file;
  },[old,others]);
  const before = await readFile(history);
  const menu = ()=>page.getByRole("button",{name:"다른 작업실 열기"}).click();
  async function locate(folder,approve=true,label="이전 위치") {
    await menu();
    return fixture.desktop.evaluate(({dialog},[path,accept,name])=>{
      const prompts = [];
      globalThis.launch = undefined;
      dialog.showOpenDialogSync = ()=>path ? [path] : undefined;
      dialog.showMessageBoxSync = (_window,options)=>{
        prompts.push(options);
        if (options.buttons.includes("교체하고 열기") && !accept) return options.cancelId;
        return options.buttons.length===2 ? 1 : options.cancelId;
      };
      globalThis.menu.find(item=>item.label?.includes(name)).click();
      return {prompts,launch:globalThis.launch};
    },[folder,approve,label]);
  }
  const cancelled = await locate();
  assert.deepEqual(cancelled.prompts[1].buttons,["취소","폴더 다시 선택…"]);
  assert.equal(cancelled.prompts[1].defaultId,0);
  assert.equal(cancelled.launch,undefined);
  const declined = await locate(moved,false);
  const confirmation = declined.prompts.at(-1);
  assert.ok(confirmation.detail.includes(old) && confirmation.detail.includes(moved));
  assert.match(confirmation.detail,/초안/);
  assert.equal(confirmation.cancelId,0);
  assert.equal(declined.launch,undefined);
  assert.equal((await locate(root)).launch,undefined);
  assert.equal((await locate(fixture.env.AGS_STATE_DIR)).launch,undefined);
  assert.deepEqual(await readFile(history),before);
  // An old path redirected to a different folder is not a missing folder.
  await symlink(moved,old,"junction");
  const redirected = await locate(moved);
  assert.equal(redirected.prompts.length,2);
  assert.equal(redirected.launch,undefined);
  await rm(old);
  assert.deepEqual((await locate(moved)).launch,[moved,"1"]);
  await fixture.desktop.evaluate(()=>globalThis.finish("error"));
  assert.deepEqual(await readFile(history),before);
  const recent = ()=>fixture.desktop.evaluate(({safeStorage},file)=>JSON.parse(
    safeStorage.decryptString(process.getBuiltinModule("node:fs").readFileSync(file))),history);
  assert.deepEqual((await locate(moved)).launch,[moved,"1"]);
  await fixture.desktop.evaluate(()=>globalThis.finish("spawn"));
  // The server or loadURL can fail after Windows has created the process.
  assert.deepEqual(await recent(),[others[0],old,...others.slice(1)]);
  assert.ok(await fixture.desktop.evaluate(()=>globalThis.connected()));
  await fixture.desktop.evaluate(()=>{
    globalThis.finish("disconnect");
    globalThis.finish("exit",0);
    globalThis.finish("message","workspace-shown");
  });
  assert.deepEqual(await readFile(history),before);
  await locate(moved);
  await fixture.desktop.evaluate(()=>globalThis.finish("message","unrelated"));
  assert.deepEqual(await readFile(history),before);
  assert.equal(await fixture.desktop.evaluate(()=>globalThis.connected()),false);
  // A newer selection supersedes the first request even if both target the same folder.
  await locate(moved);
  await fixture.desktop.evaluate(()=>{globalThis.late = globalThis.finish;});
  await locate(moved);
  await fixture.desktop.evaluate(()=>globalThis.late("message","workspace-shown"));
  assert.deepEqual(await readFile(history),before);
  await fixture.desktop.evaluate(()=>globalThis.finish("message","workspace-shown"));
  assert.deepEqual(await recent(),[moved,...others]);
  assert.equal(await fixture.desktop.evaluate(()=>globalThis.connected()),false);
  await assert.rejects(realpath(old),{code:"ENOENT"});
  const lock = new DatabaseSync(join(moved,"sessions.sqlite"));
  try {
    lock.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
    const activation = ()=>locate(moved,true,"다른 위치 2");
    assert.deepEqual((await activation()).launch,[moved,"focus-only"]);
    assert.equal(await fixture.desktop.evaluate(()=>globalThis.connected()),false);
    await fixture.desktop.evaluate(()=>globalThis.finish("exit",1));
    assert.deepEqual(await recent(),[moved,...others]);
    await activation();
    await fixture.desktop.evaluate(()=>globalThis.finish("exit",0));
    assert.deepEqual(await recent(),[moved,others[0],others[2],others[3]]);
    // Removing the destination while waiting must not replace the missing entry on a late reply.
    await locate(moved,true,"다른 위치 3");
    await menu();
    await fixture.desktop.evaluate(()=>{
      const remove = globalThis.menu.find(item=>item.label==="최근 목록에서 빼기");
      remove.submenu.items[0].click();
      globalThis.finish("exit",0);
    });
    assert.deepEqual(await recent(),[others[0],others[2],others[3]]);
  } finally { lock.close(); }
  // A direct selection also waits for its window and cannot repopulate a cleared list.
  await menu();
  await fixture.desktop.evaluate(()=>globalThis.menu.find(item=>item.label==="폴더에서 선택…").click());
  assert.deepEqual(await recent(),[others[0],others[2],others[3]]);
  await menu();
  await fixture.desktop.evaluate(()=>{
    globalThis.menu.find(item=>item.label==="최근 목록 비우기…").click();
    globalThis.finish("message","workspace-shown");
  });
  await assert.rejects(readFile(history),{code:"ENOENT"});
  await fixture.close(page);
});

test("이전 경로에 이미 저장된 초안은 실제 경로의 초안과 합치지 않는다", {timeout:60_000}, async t => {
  const fixture = await desktopFixture(t);
  const root = await realpath(fixture.temp);
  const original = join(root,"기존 경로");
  const folder = join(root,"새 위치");
  const profile = ({app}) => app.getPath("userData");
  const first = await fixture.open(original);
  await first.getByRole("button",{name:"첫 대화 시작"}).click();
  await message(first).fill("이전 초안");
  await message(first).blur();
  const id = await active(first);
  const legacy = await fixture.desktop.evaluate(profile);
  await fixture.close(first);

  // Preserve a real encrypted profile under the old spelling, as in a pre-upgrade launch.
  await rename(original,folder);
  await symlink(folder,original,"junction");
  const current = await fixture.open(folder);
  await message(current).waitFor();
  assert.equal(await active(current),id);
  assert.notEqual(await fixture.desktop.evaluate(profile),legacy);
  assert.equal(await message(current).inputValue(),"");
  await message(current).fill("독립된 새 초안");
  await message(current).blur();
  await fixture.close(current);

  const saved = await fixture.open(original);
  await message(saved).waitFor();
  assert.equal(await fixture.desktop.evaluate(profile),legacy);
  assert.equal(await active(saved),id);
  assert.equal(await message(saved).inputValue(),"이전 초안");
  await fixture.close(saved);
  const reopened = await fixture.open(folder);
  await message(reopened).waitFor();
  assert.equal(await message(reopened).inputValue(),"독립된 새 초안");
  await fixture.close(reopened);
});

test("Windows 패키지에서 작업실 열기, 중복 실행, 초안 보호와 정상 종료", { timeout: 120_000 }, async t => {
  const fixture = await desktopFixture(t);
  const { executablePath, env, temp, open, close } = fixture;
  const page = await open();
  await page.getByRole("button", { name: "첫 대화 시작" }).click();
  const example=await api(page,"POST","/api/settings/skills/preview",{example:true});
  assert.deepEqual(example.steps.map(step=>step.title),["포스터 선택","세로 영상 초안","독립 검토","채택 기록"]);
  const input = page.getByRole("textbox", { name: "메시지", exact: true });
  await input.fill("이어서 쓸 내용");
  assert.match(page.url(), /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-token")), null);
  assert.equal((await fetch(new URL("api/sessions", page.url()))).status, 401);
  const other = spawn(executablePath, [], { env, windowsHide: true });
  t.after(() => { if (other.exitCode === null) other.kill(); });
  const [code] = await once(other, "exit", { signal: AbortSignal.timeout(10000) });
  assert.equal(code, 0);
  assert.equal(fixture.desktop.windows().length, 1);
  async function checkConflict(directory, port, expected) {
    const app = join(dirname(executablePath), "resources/app");
    const child = spawn(join(app, "node.exe"), [join(app, "dist/apps/server/src/main.js")], {
      env: { ...env, AGS_DESKTOP_IPC: "1", AGS_LOCAL_TOKEN: randomBytes(32).toString("hex"),
        AGS_STATE_DIR: directory, AGS_PORT: port },
      stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
    });
    const signal = AbortSignal.timeout(10000);
    const exit = once(child, "exit", { signal });
    try {
      const [message] = await once(child, "message", { signal });
      assert.equal(message.error, expected);
    } finally {
      if (child.connected) child.disconnect();
      await exit;
    }
  }
  await checkConflict(env.AGS_STATE_DIR, "0", "locked");
  await checkConflict(join(temp, "other"), new URL(page.url()).port, "port");
  const file = join(await fixture.desktop.evaluate(({ app }) => app.getPath("userData")), "resume.bin");
  // Block the atomic rename to exercise the failure dialog without touching real data.
  await mkdir(file);
  // Electron handles beforeunload. Prevent Playwright from accepting it a second time.
  page.on("dialog", () => {});
  const prompt = await fixture.desktop.evaluate(({ BrowserWindow, dialog }) => {
    return new Promise(resolve => {
      dialog.showMessageBoxSync = (_window, options) => {
        resolve(options.message);
        return options.cancelId;
      };
      BrowserWindow.getAllWindows()[0].close();
    });
  });
  assert.match(prompt, /초안/);
  assert.equal(await input.inputValue(), "이어서 쓸 내용");
  await rm(file, { recursive: true });
  await input.press("Enter");
  await page.getByText("[mock] 수신한 메시지: 이어서 쓸 내용", { exact: true }).waitFor();
  const first = await active(page);
  await input.press("Control+k");
  const commands = page.getByRole("combobox",{name:"명령 검색"});
  await commands.fill("작업 바로가기");
  await commands.press("Enter");
  await page.getByRole("checkbox",{name:"독립 검토",exact:true}).uncheck();
  await page.getByRole("button",{name:"현재 대화 첨부 위로"}).click();
  await page.getByRole("button",{name:"설정 닫기"}).click();
  // Windows can constrain the initial window to a runner's display. Exercise both layouts explicitly.
  async function setContentWidth(width, currentPage = page) {
    await fixture.desktop.evaluate(({ BrowserWindow }, target) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.webContents.setZoomFactor(window.getContentSize()[0] / target);
    }, width);
    await currentPage.waitForFunction(target => Math.abs(innerWidth - target) < 2, width);
  }
  const widthToggle = page.getByRole("button", { name: "대화 폭 넓게 보기" });
  const textSize = (field = input) => field.evaluate(el=>{
    const css = parseFloat(getComputedStyle(el).fontSize);
    return {css,physical:css*devicePixelRatio};
  });
  await setContentWidth(1920);
  const large = await textSize();
  await setContentWidth(1024);
  const zoomed = await textSize();
  assert.ok(zoomed.css < large.css && zoomed.physical > large.physical, "폭이 줄어도 확대하면 실제 글자가 커진다");
  assert.ok(await page.locator(".conversation:visible .composer .primary").evaluate(el=>{
    const box = el.getBoundingClientRect();
    return box.top>=0 && box.bottom<=innerHeight && box.right<=innerWidth;
  }));
  assert.equal(await widthToggle.isVisible(), false);
  await setContentWidth(1280);
  const originalWidth = (await input.boundingBox()).width;
  await widthToggle.click();
  assert.ok((await input.boundingBox()).width > originalWidth);
  await setContentWidth(1024);
  assert.equal(await widthToggle.isVisible(), false);
  assert.equal(await page.locator("main").getAttribute("data-wide-chat"), "true");
  await page.getByRole("button", { name: "설정", exact: true }).click();
  const settings = page.getByRole("dialog", {name:"설정",exact:true});
  await settings.getByRole("button", {name:"모든 대화의 기본값",exact:true}).click();
  const promptField = settings.getByLabel("모든 대화의 공용 지침");
  await promptField.fill("저장하지 않을 편집 내용");
  await setContentWidth(1920);
  const largeField = await promptField.boundingBox();
  const largeText = await promptField.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)*devicePixelRatio);
  await setContentWidth(1024);
  assert.ok((await promptField.boundingBox()).width < largeField.width);
  assert.ok(await promptField.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)*devicePixelRatio)>largeText);
  assert.equal(await promptField.inputValue(),"저장하지 않을 편집 내용");
  for (const name of ["저장","설정 닫기"]) {
    assert.ok(await settings.getByRole("button",{name,exact:true}).evaluate(el=>{
      const box=el.getBoundingClientRect();
      return box.top>=0 && box.bottom<=innerHeight && box.right<=innerWidth;
    }),name);
  }
  await page.getByRole("button", { name: "테마", exact: true }).click();
  const theme = settings.getByRole("region", { name: "테마", exact: true });
  assert.ok(await theme.isVisible());
  await theme.getByRole("radio", { name: "분홍" }).check();
  await theme.getByLabel("화면 밝기").selectOption("dark");
  await setContentWidth(1920);
  await setContentWidth(1024);
  assert.ok(await theme.getByRole("radio", { name: "분홍" }).isChecked());
  assert.ok(await theme.getByRole("button", { name: "테마 적용" }).evaluate(el=>{
    const box=el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
  }));
  await theme.getByRole("button", { name: "테마 적용" }).click();
  await page.waitForFunction(() => document.documentElement.dataset.palette === "pink");
  assert.equal(await promptField.inputValue(),"저장하지 않을 편집 내용");
  await close(page);
  const reopened = await open();
  await reopened.getByText("[mock] 수신한 메시지: 이어서 쓸 내용", { exact: true }).waitFor();
  assert.equal(await reopened.locator("html").getAttribute("data-palette"), "pink");
  assert.equal(await reopened.locator("html").getAttribute("data-theme"), "dark");
  assert.equal(await reopened.locator("main").getAttribute("data-wide-chat"), "true");
  const shortcuts = reopened.getByRole("group",{name:"작업 바로가기"});
  await shortcuts.getByRole("button",{name:"현재 대화 첨부 바로가기"}).waitFor();
  assert.equal(await shortcuts.getByRole("button").first().getAttribute("aria-label"),"현재 대화 첨부 바로가기");
  assert.equal(await shortcuts.getByRole("button",{name:"독립 검토 바로가기"}).count(),0);
  const composer = message(reopened);
  assert.equal(await composer.inputValue(), "");
  // Hold the request until the identical text has been entered as a new draft.
  const release = Promise.withResolvers();
  await reopened.route("**/chat", async route => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await composer.fill("중단 확인 ".repeat(800));
  try {
    await Promise.all([reopened.waitForRequest("**/chat"), composer.press("Enter")]);
    await composer.fill("");
    await composer.fill("중단 확인 ".repeat(800));
  } finally {
    release.resolve();
  }
  await reopened.locator(".reply").last().filter({ hasText: /중단 확인/ }).waitFor();
  await close(reopened);
  assert.equal((await readFile(file)).includes(Buffer.from("중단 확인")), false);
  const resumed = await open();
  await resumed.getByText(/중단됨$/, { exact: true }).first().waitFor();
  assert.equal(await resumed.getByRole("article").count(), 2);
  assert.equal(await resumed.getByRole("button", { name: "중단" }).count(), 0);
  assert.equal(await message(resumed).inputValue(), "중단 확인 ".repeat(800));
  await message(resumed).fill("첫 대화만의 메모");
  await resumed.getByRole("button", { name: "＋ 새 대화", exact: true }).click();
  await resumed.waitForFunction(id => sessionStorage.getItem("ags-session") !== id, first);
  const second = await active(resumed);
  await message(resumed).fill("두 번째 초안");
  await resumed.locator(".session-link").filter({ hasText: "이어서 쓸 내용" }).click();
  assert.equal(await message(resumed).inputValue(), "첫 대화만의 메모");
  await resumed.getByRole("button",{name:"미디어 작업실",exact:true}).click();
  await resumed.getByLabel("이미지 모델",{exact:true}).selectOption("gpt-image-2");
  await resumed.getByRole("radio",{name:"가로 16:9"}).check();
  await resumed.getByLabel("이미지 품질").selectOption("medium");
  await resumed.getByLabel("이미지 해상도").selectOption("3072x1728");
  await resumed.getByRole("button",{name:"직접 입력",exact:true}).click();
  await resumed.getByLabel("가로 (px)").fill("2048");
  await resumed.getByLabel("세로 (px)").fill("1152");
  await resumed.getByRole("button",{name:"크기 적용"}).click();
  const imagePrompt = resumed.getByLabel("이미지 프롬프트");
  await imagePrompt.fill("전시 포스터 초안");
  await setContentWidth(1920, resumed);
  const widePrompt = await textSize(imagePrompt);
  await setContentWidth(1024, resumed);
  const zoomedPrompt = await textSize(imagePrompt);
  assert.ok(zoomedPrompt.css < widePrompt.css && zoomedPrompt.physical > widePrompt.physical);
  assert.equal(await imagePrompt.inputValue(),"전시 포스터 초안");
  assert.ok(await resumed.getByRole("button",{name:"보낼 내용 확인",exact:true}).evaluate(el=>{
    const r=el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }));
  await fixture.desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await resumed.getByRole("tab",{name:"영상",exact:true}).click();
  await resumed.getByRole("radio",{name:"세로 9:16"}).check();
  await resumed.getByLabel("영상 길이").selectOption("12");
  await resumed.getByLabel("영상 해상도").selectOption("1080p");
  await resumed.getByLabel("영상 프롬프트").fill("세로 영상 초안");
  await resumed.getByRole("button",{name:"미디어 작업실 닫기"}).click();
  const project = await api(resumed, "POST", "/api/projects", { name: "현재 위치" });
  const materials = join(temp, "교정 자료");
  await mkdir(materials);
  await writeFile(join(materials, "교정표.md"), "교정 목록\n확정한 인쇄 일정을 확인합니다.");
  await api(resumed, "PUT", `/api/projects/${project.id}/root`, { previous:null, path:materials });
  const section = (await api(resumed, "GET", "/api/projects")).sections.find(s => s.projectId === project.id);
  await api(resumed, "PUT", `/api/sessions/${first}/section`, { sectionId: section.id });
  await close(resumed);
  const moved = await open();
  await moved.locator(".section-label").filter({ hasText: "현재 위치" }).waitFor();
  assert.equal(await active(moved), first);
  assert.equal(await message(moved).inputValue(), "첫 대화만의 메모");
  // Verify the browser handoff without opening a real site on the user's machine.
  await fixture.desktop.evaluate(({ shell }) => {
    globalThis.browserLaunch = Promise.withResolvers();
    shell.openExternal = async url => { globalThis.browserLaunch.resolve(url); };
  });
  const button = name => moved.getByRole("button", {name, exact:true});
  await button("미디어 작업실").click();
  assert.equal(await moved.getByLabel("이미지 프롬프트").inputValue(),"전시 포스터 초안");
  assert.equal(await moved.getByLabel("이미지 모델",{exact:true}).inputValue(),"gpt-image-2");
  assert.ok(await moved.getByRole("radio",{name:"가로 16:9"}).isChecked());
  assert.equal(await moved.getByLabel("이미지 품질").inputValue(),"medium");
  assert.equal(await moved.getByLabel("이미지 해상도").inputValue(),"2048x1152");
  await moved.getByRole("tab",{name:"영상",exact:true}).click();
  assert.ok(await moved.getByRole("radio",{name:"세로 9:16"}).isChecked());
  assert.equal(await moved.getByLabel("영상 길이").inputValue(),"12");
  assert.equal(await moved.getByLabel("영상 해상도").inputValue(),"1080p");
  assert.equal(await moved.getByLabel("영상 프롬프트").inputValue(),"세로 영상 초안");
  await button("미디어 작업실 닫기").click();
  await openProjectMaterials(moved);
  await button("파일").click();
  await button("교정표.md").click();
  await button("2줄 선택").click();
  const documentSize = async width => {
    await setContentWidth(width, moved);
    return moved.locator(".material-reader:visible pre").evaluate(el=>{
      const css = parseFloat(getComputedStyle(el).fontSize);
      return {css,physical:css*devicePixelRatio};
    });
  };
  const fullDocument = await documentSize(1920);
  const zoomedDocument = await documentSize(1024);
  assert.ok(zoomedDocument.css < fullDocument.css && zoomedDocument.physical > fullDocument.physical);
  assert.equal(await button("2줄 선택").getAttribute("aria-pressed"),"true");
  await button("현재 대화에 첨부").scrollIntoViewIfNeeded();
  assert.ok(await button("현재 대화에 첨부").evaluate(el=>{
    const r=el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }));
  await fixture.desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await button("웹 링크").click();
  await button("링크 추가").click();
  await moved.getByLabel("링크 이름").fill("웹 검토");
  await moved.getByLabel("HTTPS 주소").fill("https://example.org/work#review");
  await moved.getByRole("dialog",{name:"프로젝트 자료"}).getByRole("button",{name:"저장",exact:true}).click();
  const external = moved.getByRole("link", {name:/웹 검토/});
  await external.waitFor();
  await external.click();
  assert.equal(await fixture.desktop.evaluate(() => globalThis.browserLaunch.promise), "https://example.org/work#review");
  assert.equal(fixture.desktop.windows().length, 1);
  await button("프로젝트 자료 닫기").click();
  assert.equal(await message(moved).inputValue(), "첫 대화만의 메모");
  await api(moved, "PUT", `/api/sessions/${first}/archive`, { archived: true });
  await close(moved);
  const archived = await open();
  await archived.getByText(/마지막 대화가 보관/).waitFor();
  assert.equal(await message(archived).count(), 0);
  await archived.locator(".session-link").click();
  assert.equal(await active(archived), second);
  assert.equal(await message(archived).inputValue(), "두 번째 초안");
  const path = `/api/sessions/${second}`;
  const { confirmation } = await api(archived, "POST", `${path}/delete-preview`, {});
  await api(archived, "DELETE", path, { confirmation });
  await close(archived);
  const deleted = await open();
  await deleted.getByText(/더 이상 열 수 없습니다/).waitFor();
  assert.equal(await message(deleted).count(), 0);
  assert.deepEqual((await api(deleted, "GET", "/api/sessions")).map(s => s.id), [first]);
  await deleted.getByRole("button", { name: "보관함 보기" }).click();
  await deleted.locator(".session-link").click();
  assert.equal(await message(deleted).inputValue(), "첫 대화만의 메모");
  await deleted.getByRole("button", { name: "＋ 새 대화", exact: true }).click();
  await deleted.getByText("무엇부터 시작할까요?", { exact: true }).waitFor();
  await checkDrop(deleted,await realpath(temp));
  const beforeCopy = await active(deleted);
  await deleted.getByRole("button", {name:"＋ 새 대화",exact:true}).click();
  await deleted.waitForFunction(id => sessionStorage.getItem("ags-session") !== id, beforeCopy);
  await deleted.getByText("무엇부터 시작할까요?", {exact:true}).waitFor();
  await checkClipboard(fixture.desktop, deleted);
  await close(deleted);
});
