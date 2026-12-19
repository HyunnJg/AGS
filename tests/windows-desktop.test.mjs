import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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

test("Windows 패키지에서 작업실 열기, 중복 실행, 초안 보호와 정상 종료", { timeout: 120_000 }, async t => {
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
  async function open() {
    desktop = await electron.launch({ executablePath, env, timeout: 20000 });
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
  assert.equal(desktop.windows().length, 1);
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
  const file = join(await desktop.evaluate(({ app }) => app.getPath("userData")), "resume.bin");
  // Block the atomic rename to exercise the failure dialog without touching real data.
  await mkdir(file);
  // Electron handles beforeunload. Prevent Playwright from accepting it a second time.
  page.on("dialog", () => {});
  const prompt = await desktop.evaluate(({ BrowserWindow, dialog }) => {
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
    await desktop.evaluate(({ BrowserWindow }, target) => {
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
  await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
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
  await desktop.evaluate(({ shell }) => {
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
  await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await button("웹 링크").click();
  await button("링크 추가").click();
  await moved.getByLabel("링크 이름").fill("웹 검토");
  await moved.getByLabel("HTTPS 주소").fill("https://example.org/work#review");
  await moved.getByRole("dialog",{name:"프로젝트 자료"}).getByRole("button",{name:"저장",exact:true}).click();
  const external = moved.getByRole("link", {name:/웹 검토/});
  await external.waitFor();
  await external.click();
  assert.equal(await desktop.evaluate(() => globalThis.browserLaunch.promise), "https://example.org/work#review");
  assert.equal(desktop.windows().length, 1);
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
  await checkClipboard(desktop, deleted);
  await close(deleted);
});
