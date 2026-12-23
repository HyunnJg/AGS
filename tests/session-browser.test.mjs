import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile, cp, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { panelCloseName, openPanelPage, projectAction, reachSidebar, startSectionChat, openBrowserWorkspace, openSidebar, closeSidebar, openComposerSource, openProjectMaterials, checkFolderStatus, openFolderReadOptions, chooseReplyAction } from "./fixtures/browser-workspace.mjs";

async function chooseChatModel(page, provider, model) {
  await page.getByRole("button", {name:"등록 모델 선택"}).click();
  await page.locator(`[data-provider="${provider}"][data-model="${model}"]`).click();
  await page.getByRole("dialog", {name:"대화 모델 선택"}).waitFor({state:"hidden"});
}

async function manageCurrent(page) {
  await page.locator(".session-row:has([aria-current]) .manage-session").click();
}

test("모바일 대화 목록이 헤더에서 열리고 초안과 검색을 보존한다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  const drawer = page.getByRole("dialog", {name:"대화 목록", exact:true});
  const launcher = page.getByRole("button", {name:"대화 목록 열기"});
  await page.setViewportSize({width:375, height:812});
  await openSidebar(page);
  await drawer.getByRole("button", {name:"＋ 새 대화"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("목록을 확인한 뒤 이어 쓸 초안");
  const header = page.locator(".conversation:visible > header");
  assert.equal((await header.boundingBox()).y, 0);
  assert.equal(await page.getByRole("navigation", {name:"대화 목록"}).count(), 0);
  await launcher.press("Enter");
  await drawer.getByRole("searchbox").fill("새 대화");
  await drawer.getByRole("button", {name:"대화 목록 닫기"}).focus();
  await page.keyboard.press("Escape");
  await launcher.and(page.locator(":focus")).waitFor();
  await openSidebar(page);
  assert.equal(await drawer.getByRole("searchbox").inputValue(), "새 대화");
  await page.mouse.click(371, 200);
  await drawer.waitFor({state:"hidden"});
  assert.equal(await draft.inputValue(), "목록을 확인한 뒤 이어 쓸 초안");

  await page.setViewportSize({width:839, height:812});
  await openSidebar(page);
  await page.setViewportSize({width:840, height:812});
  const nav = page.locator(".sidebar-dock").getByRole("navigation", {name:"대화 목록"});
  await nav.waitFor();
  assert.equal(await launcher.count(), 0);
  assert.equal(await page.locator(".sidebar-drawer:modal").count(), 0);
  assert.equal(await page.getByRole("searchbox").inputValue(), "새 대화");
  await page.setViewportSize({width:375, height:812});
  await nav.waitFor({state:"hidden"});
  await openSidebar(page);
  await drawer.locator(".session-link[aria-current]").click();
  await drawer.waitFor({state:"hidden"});
  assert.equal(await draft.inputValue(), "목록을 확인한 뒤 이어 쓸 초안");
  assert.deepEqual(pageErrors, []);
});

test("대화 헤더에서 답변과 입력창의 폭을 바꾸고 새 대화와 새로고침에도 유지한다", async t => {
  const {page} = await openBrowserWorkspace(t);
  await page.setViewportSize({width:1600,height:900});
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const chat = page.locator(".conversation:visible");
  const toggle = chat.getByRole("button", {name:"대화 폭 넓게 보기", exact:true});
  const input = chat.getByRole("textbox", {name:"메시지", exact:true});
  await input.fill("너비 비교");
  await chat.getByRole("button", {name:"전송 ↑", exact:true}).click();
  await chat.getByRole("button", {name:"답변 복사", exact:true}).waitFor();
  const reply = chat.locator(".reply").first();
  const width = async element => (await element.boundingBox()).width;
  const initial = [await width(reply), await width(input)];
  const size = await toggle.boundingBox();
  assert.ok(size.width === size.height && size.width >= 44,"대화 폭은 정사각형 아이콘 버튼으로 표시");
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  await input.fill("쓰던 초안");
  await toggle.press("Enter");
  assert.ok(await width(reply) > initial[0] && await width(input) > initial[1]);
  assert.equal(await input.inputValue(), "쓰던 초안");
  await page.getByRole("button", {name:"＋ 새 대화", exact:true}).click();
  await chat.getByText("무엇부터 시작할까요?", {exact:true}).waitFor();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  await page.reload();
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  for (const size of [1024,841,840,839,813,812,811,768,767,375]) {
    await page.setViewportSize({width:size,height:812});
    await chat.getByRole("button",{name:"대화 목록 열기"}).waitFor({state:size < 840 ? "visible" : "hidden"});
    assert.equal(await toggle.isVisible(),size < 840 && size > 812,`${size}px에서 대화 폭 변경 가능 여부`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.setViewportSize({width:1600,height:900});
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  assert.ok(await width(input) > initial[1]);
  await toggle.click();
  assert.equal(await width(input), initial[1]);
  await input.fill("패널을 바꿔도 유지할 초안");
  await input.press("F8");
  await page.locator(".workspace-panel[open]").waitFor();
  for (const size of [1201,1200,1199,1001,1000,1200,1920]) {
    await page.setViewportSize({width:size,height:900});
    await page.locator(".workspace-panel[open]:not(:modal)").waitFor();
    const launcher = chat.getByRole("button",{name:"대화 목록 열기"});
    await launcher.waitFor({state:size < 1200 ? "visible" : "hidden"});
    assert.ok(await width(input) > 460);
    assert.equal(await toggle.isVisible(),size === 1920);
    if (size === 1000) {
      await launcher.click();
      await page.getByRole("dialog",{name:"대화 목록",exact:true}).getByRole("searchbox").fill("패널");
    }
  }
  await page.locator(".sidebar-drawer:modal").waitFor({state:"hidden"});
  assert.equal(await page.getByRole("searchbox").inputValue(),"패널");
  assert.equal(await input.inputValue(),"패널을 바꿔도 유지할 초안");
});

test("패널을 제외한 대화 공간에 맞춰 글자와 줄 길이, 입력창 여백을 함께 조절한다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button",{name:"첫 대화 시작"}).click();
  const chat = page.locator(".conversation:visible");
  const draft = chat.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("승인 결정과 근거를 비교해 줘. " + "긴파일명".repeat(35));
  await draft.press("Enter");
  await chat.getByRole("button",{name:"답변 복사",exact:true}).waitFor();
  await draft.fill("패널을 닫고 이어 쓸 초안");
  const toggle = chat.getByRole("button",{name:"대화 폭 넓게 보기"});
  async function measure(width) {
    await page.setViewportSize({width,height:800});
    return chat.evaluate(el=>{
      const reply = el.querySelector(".reply");
      const form = el.querySelector(".composer form");
      const input = form.querySelector("textarea");
      const send = form.querySelector(".primary").getBoundingClientRect();
      const font = node => parseFloat(getComputedStyle(node).fontSize);
      return {
        available:el.clientWidth, text:font(reply), line:parseFloat(getComputedStyle(reply).lineHeight),
        question:font(el.querySelector(".user-message")), input:font(input),
        column:reply.getBoundingClientRect().width, composer:form.getBoundingClientRect().width,
        padding:parseFloat(getComputedStyle(form).paddingLeft), height:form.getBoundingClientRect().height,
        fits:[document.documentElement,el,el.querySelector(".messages"),form].every(node=>node.scrollWidth<=node.clientWidth+1)
          && send.right<=innerWidth && send.bottom<=innerHeight && send.top>0,
      };
    });
  }
  const laptop = await measure(1366);
  const desktop = await measure(1920);
  const large = await measure(2560);
  const ultra = await measure(3840);
  for (const key of ["text","line","question","input","column","composer","padding"]) {
    assert.ok(laptop[key] < desktop[key] && desktop[key] < large[key], key+" should grow");
    assert.ok(ultra[key] <= large[key]*1.02, key+" should level off");
  }
  for (const view of [laptop,desktop,large,ultra]) {
    assert.ok(view.fits && view.text>=16 && view.text<=20);
    assert.ok(view.column/view.text<=52, "기본 폭에서 한 줄의 글자 수 제한");
    assert.ok(Math.abs(view.column-view.composer)<1);
  }
  await toggle.click();
  const wide = await measure(2560);
  assert.ok(wide.fits && wide.column>large.column && wide.composer>large.composer);
  assert.ok(wide.column/wide.text<=70);
  await toggle.click();
  await draft.press("F8");
  await page.locator(".workspace-panel[open]:not(:modal)").waitFor();
  const panel = await measure(1920);
  assert.ok(panel.fits && panel.available < desktop.available);
  assert.equal(panel.height,desktop.height,"패널을 열어도 입력창의 기본 높이가 유지된다");
  assert.ok(panel.text < desktop.text && panel.column < desktop.column && panel.input < desktop.input);
  // With the panel docked, this leaves about the same room as the smaller laptop.
  assert.ok(Math.abs(panel.text-laptop.text)<0.5 && Math.abs(panel.column-laptop.column)<24);
  await page.getByRole("button",{name:panelCloseName}).click();
  for (const width of [320,375]) {
    const phone = await measure(width);
    assert.ok(phone.fits && phone.text>=18 && phone.input>=16);
  }
  assert.equal(await draft.inputValue(),"패널을 닫고 이어 쓸 초안");
  assert.deepEqual(pageErrors,[]);
});

test("설정 본문과 지침 편집칸은 남는 공간을 쓰고 설정 메뉴와 대화는 크기를 유지한다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const size = width => page.setViewportSize({width,height:950});
  await size(1366);
  await page.getByRole("button",{name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("설정을 보고 이어 쓸 글");
  const originalWidth = (await draft.boundingBox()).width;
  await page.getByRole("button",{name:"설정",exact:true}).click();
  const settings = page.getByRole("dialog",{name:"설정",exact:true});
  await settings.getByRole("button",{name:"모든 대화의 기본값",exact:true}).click();
  const prompt = settings.getByLabel("모든 대화의 공용 지침");
  await prompt.fill("출처는 파일명과 줄 번호로 표시해 주세요.");
  async function measure(width) {
    await size(width);
    return settings.evaluate(el=>{
      const box = selector=>el.querySelector(selector).getBoundingClientRect();
      const style = selector=>getComputedStyle(el.querySelector(selector));
      const font = selector=>parseFloat(style(selector).fontSize);
      return {
        rail:[box(".settings-rail").width,font(".settings-rail button"),box("header button").height],
        heading:font(".settings-detail h3"), body:font(".settings-detail"), note:font("form small"),
        editor:font("textarea"), line:parseFloat(style("textarea").lineHeight),
        padding:parseFloat(style("textarea").paddingInlineStart), width:box("textarea").width,
      };
    });
  }
  const laptop = await measure(1366);
  const desktop = await measure(1920);
  const large = await measure(2560);
  const ultra = await measure(3840);
  for (const key of ["heading","body","note","editor","line","padding","width"]) {
    assert.ok(laptop[key]<desktop[key] && desktop[key]<large[key], key+" should grow");
    assert.ok(ultra[key]<=large[key]*1.02, key+" should level off");
  }
  for (const view of [laptop,desktop,large,ultra]) {
    assert.deepEqual(view.rail,laptop.rail);
    assert.ok(view.editor>=16 && view.editor<=20 && view.width/view.editor<=68);
  }
  await size(1366);
  assert.equal(await prompt.inputValue(),"출처는 파일명과 줄 번호로 표시해 주세요.");
  await settings.getByRole("button",{name:"설정 닫기"}).click();
  assert.equal((await draft.boundingBox()).width,originalWidth);
  assert.equal(await draft.inputValue(),"설정을 보고 이어 쓸 글");
  assert.deepEqual(pageErrors,[]);
});

test("좁은 설정 화면에서 지침 편집 중 저장과 대화 복귀가 가려지지 않는다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const settings = page.getByRole("dialog",{name:"설정",exact:true});
  const button = name=>settings.getByRole("button",{name,exact:true});
  await page.getByRole("button",{name:"설정",exact:true}).click();
  await button("모든 대화의 기본값").click();
  const prompt = settings.getByLabel("모든 대화의 공용 지침");
  const text = "검토한 근거와 결정 내용을 구분해 주세요.";
  await prompt.fill(text);
  const visible = control=>control.evaluate(el=>{
    const r = el.getBoundingClientRect();
    return r.top>=0 && r.bottom<=innerHeight && r.left>=0 && r.right<=innerWidth &&
      el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  });
  for (const [width,height] of [[375,740],[320,640],[680,540],[681,540],[1024,600]]) {
    await page.setViewportSize({width,height});
    assert.ok(await visible(button("설정 닫기")));
    assert.ok(await visible(button("저장")), `${width}px에서 저장 버튼 확인`);
    assert.ok(await settings.locator(".settings-layout").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  await page.setViewportSize({width:320,height:640});
  await button("현재 입력 위로").click();
  const [saved] = await Promise.all([
    page.waitForResponse(r=>r.url().endsWith("/settings/prompt") && r.request().method()==="PUT"),
    button("저장").click(),
  ]);
  assert.ok(saved.ok());
  await button("응답 언어").click();
  await button("공용 지침").click();
  await page.waitForFunction(text=>document.querySelector(".settings-detail textarea")?.value===text,text);
  await button("설정 닫기").click();
  assert.deepEqual(pageErrors,[]);
});

test("테마 미리보기에서 밝기와 팔레트를 따로 적용하고 취소·재접속·다른 탭에서도 선택을 유지한다", async t => {
  const { page, base, context, pageErrors } = await openBrowserWorkspace(t);
  const root = page.locator("html");
  const canvas = el => getComputedStyle(el).backgroundColor;
  await page.emulateMedia({ colorScheme: "light" });
  const light = await root.evaluate(canvas);
  await page.emulateMedia({ colorScheme: "dark" });
  assert.notEqual(await root.evaluate(canvas), light);
  // A returning #199 browser can have only the brightness key.
  await page.evaluate(() => localStorage.setItem("ags-theme", "light"));
  await page.reload();
  await page.getByRole("button", { name: "첫 대화 시작" }).click();
  async function openSettings() {
    await page.getByRole("button", { name: "설정", exact: true }).click();
  }
  await openSettings();
  const opener = page.getByRole("button", { name: "테마", exact: true });
  const settings = page.getByRole("dialog", { name: "설정", exact: true });
  const editor = settings.getByRole("region", { name: "테마", exact: true });
  const mode = editor.getByLabel("화면 밝기");
  const apply = editor.getByRole("button", { name: "테마 적용" });
  const pick = name => editor.getByRole("radio", { name, exact: true }).check();
  await page.getByRole("button", { name: "모든 대화의 기본값", exact: true }).click();
  await page.getByRole("button", { name: "답변 표시 규칙", exact: true }).click();
  await page.getByText(/정규식 규칙은 모든 대화에 적용/).waitFor();
  const sample = page.getByLabel("테스트 문장");
  await sample.fill("편집 중인 설정");
  await page.setViewportSize({width:1024,height:330});
  const layout = settings.locator(".settings-layout");
  const offset = await layout.evaluate(el=>{ el.scrollTop=32; return el.scrollTop; });
  assert.ok(offset>0);
  await opener.click();
  assert.ok(await opener.isVisible());
  assert.equal(await opener.getAttribute("aria-pressed"), "true");
  assert.ok(await editor.isVisible());
  assert.equal(await page.locator("dialog:modal").count(), 1);
  assert.ok(!await sample.isVisible());
  assert.equal(await mode.inputValue(), "light");
  assert.ok(await editor.getByRole("radio", { name: "백", exact: true }).isChecked());
  assert.equal(await editor.getByRole("radio").count(), 6);
  assert.ok(await apply.isDisabled());
  const preview = editor.locator(".palette-chat");
  await pick("분홍");
  assert.notEqual(await preview.evaluate(canvas), await root.evaluate(canvas));
  await mode.selectOption("dark");
  await page.keyboard.press("Escape");
  await opener.and(page.locator(":focus")).waitFor();
  assert.equal(await root.getAttribute("data-theme"), "light");
  assert.equal(await root.getAttribute("data-palette"), "white");
  assert.equal(await sample.inputValue(), "편집 중인 설정");
  assert.equal(await layout.evaluate(el=>el.scrollTop),offset);
  await opener.click();
  await pick("자주");
  await settings.getByRole("button", {name:"모든 대화의 기본값",exact:true}).click();
  assert.equal(await sample.inputValue(), "편집 중인 설정");
  assert.equal(await root.getAttribute("data-palette"), "white");

  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: "dark" });
  await other.goto(base);
  await other.getByLabel("로컬 인증 토큰").waitFor();
  await opener.click();
  assert.ok(await editor.getByRole("radio",{name:"백",exact:true}).isChecked());
  await pick("하늘");
  const skyLight = await preview.evaluate(canvas);
  await apply.click();
  await opener.and(page.locator(":focus")).waitFor();
  assert.equal(await sample.inputValue(), "편집 중인 설정");
  await other.locator("html[data-palette=sky][data-theme=light]").waitFor();
  assert.equal(await root.evaluate(canvas), skyLight);
  await page.reload();
  await openSettings();
  await opener.click();
  assert.ok(await editor.getByRole("radio", { name: "하늘" }).isChecked());
  await mode.selectOption("system");
  await apply.click();
  await other.locator("html[data-theme=system][data-palette=sky]").waitFor();
  const skyDark = await root.evaluate(canvas);
  assert.notEqual(skyDark, skyLight);
  await page.emulateMedia({ colorScheme: "light" });
  assert.equal(await root.evaluate(canvas), skyLight);
  assert.equal(await other.locator("html").evaluate(canvas), skyDark);

  for (const [width, height] of [[1440, 900], [375, 812]]) {
    await page.setViewportSize({ width, height });
    await opener.click();
    const controls = await editor.locator(".palette-controls").boundingBox();
    const chat = await preview.boundingBox();
    const files = editor.getByRole("region", { name: "사용자 테마 JSON" });
    const bounds = await files.boundingBox();
    const footer = await apply.boundingBox();
    const menu = await opener.boundingBox();
    assert.ok(footer.y + footer.height <= height);
    assert.ok(await editor.locator(".palette-content").evaluate(el => el.scrollWidth <= el.clientWidth));
    if (width === 1440) {
      assert.ok(menu.x + menu.width <= controls.x);
      assert.ok(chat.x >= controls.x + controls.width && chat.width >= 1.8 * controls.width);
      assert.ok(chat.height >= 400 && chat.y + chat.height <= footer.y);
    } else {
      assert.ok(menu.y + menu.height <= controls.y);
      assert.ok(controls.y + controls.height <= chat.y && chat.y + chat.height <= bounds.y);
      assert.ok(chat.width >= width * .85 && chat.y + chat.height <= footer.y);
      assert.ok(await editor.locator(".palette-option").first().evaluate(el => el.clientHeight >= 44));
      await files.scrollIntoViewIfNeeded();
      assert.deepEqual(await apply.boundingBox(), footer);
      assert.deepEqual(await opener.boundingBox(), menu);
    }
    for (const brightness of ["light", "dark"]) {
      await mode.selectOption(brightness);
      const colors = new Set();
      for (const name of ["백", "흑", "분홍", "하늘", "연두", "자주"]) {
        await pick(name);
        colors.add(await preview.locator(".palette-composer b").evaluate(canvas));
        assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth));
      }
      assert.equal(colors.size, 6);
    }
    await mode.focus();
    await page.keyboard.press("Tab");
    assert.ok(await editor.locator(".palette-option:has(:focus-visible)").evaluate(el => getComputedStyle(el).outlineStyle !== "none"));
    await editor.getByRole("button", { name: "취소",exact:true }).click();
    await opener.and(page.locator(":focus")).waitFor();
  }
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "등록 모델 선택" }).click();
  const dialog = page.getByRole("dialog", { name: "대화 모델 선택" });
  const lightDialog = await dialog.evaluate(canvas);
  await page.emulateMedia({ colorScheme: "dark" });
  assert.notEqual(await dialog.evaluate(canvas), lightDialog);
  assert.deepEqual(pageErrors, []);
});

test("Ctrl+K 테마에서 적용·취소하면 초안의 선택 위치로 돌아가고 좁은 창에서도 설정을 옮길 수 있다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  const settings = page.getByRole("dialog",{name:"설정",exact:true});
  const editor = settings.getByRole("region",{name:"테마",exact:true});
  const menu = settings.getByRole("button",{name:"테마",pressed:true,exact:true});
  const apply = editor.getByRole("button",{name:"테마 적용"});
  const visible = locator=>locator.evaluate(el=>{
    const box=el.getBoundingClientRect();
    return box.top>=0 && box.bottom<=innerHeight && box.left>=0 && box.right<=innerWidth &&
      el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
  });
  await page.getByRole("button",{name:"첫 대화 시작"}).click();
  await draft.fill("테마를 고르고 이어 쓰기");
  await draft.evaluate(el=>el.setSelectionRange(2,6));
  for (const [width,height,action] of [[1366,768,"취소"],[320,480,"Escape"],[375,812,"테마 적용"]]) {
    await page.setViewportSize({width,height});
    await draft.press("Control+k");
    const search = page.getByRole("combobox",{name:"명령 검색"});
    await search.fill("테마");
    await search.press("Enter");
    await page.getByRole("radio",{name:"자주",exact:true}).check();
    assert.ok(await editor.isVisible());
    assert.equal(await page.locator("html").getAttribute("data-palette"),"white");
    await editor.getByRole("region",{name:"사용자 테마 JSON"}).scrollIntoViewIfNeeded();
    assert.ok(await visible(menu) && await visible(apply));
    assert.ok(await settings.evaluate(el=>el.scrollWidth<=el.clientWidth));
    if (action==="Escape") await page.keyboard.press(action);
    else await editor.getByRole("button",{name:action,exact:true}).click();
    await draft.and(page.locator(":focus")).waitFor();
    assert.deepEqual(await draft.evaluate(el=>[el.selectionStart,el.selectionEnd]),[2,6]);
    assert.equal(await draft.inputValue(),"테마를 고르고 이어 쓰기");
    assert.equal(await page.locator("html").getAttribute("data-palette"),action==="테마 적용"?"plum":"white");
  }
  assert.deepEqual(pageErrors,[]);
});

test("사용자 테마 JSON을 미리보고 적용·내보내기·다시 가져오기·기본 복원한다", async t => {
  const { page, base, context, pageErrors } = await openBrowserWorkspace(t);
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("button", { name: "첫 대화 시작" }).click();
  async function openSettings() {
    await page.getByRole("button", { name: "설정", exact: true }).click();
  }
  await openSettings();
  const open = page.getByRole("button", { name: "테마", exact: true });
  const editor = page.getByRole("dialog", {name:"설정",exact:true}).getByRole("region", {name:"테마",exact:true});
  const upload = editor.getByRole("button",{name:"테마 JSON 가져오기"});
  const preview = editor.locator(".palette-chat");
  const canvas = el => getComputedStyle(el).backgroundColor;
  const root = page.locator("html");
  const original = await root.evaluate(canvas);
  async function exportFile() {
    const done = page.waitForEvent("download");
    await editor.getByRole("button", { name: "미리본 테마 내보내기" }).click();
    const file = await done;
    assert.equal(file.suggestedFilename(), "AGS-theme.json");
    return JSON.parse(await readFile(await file.path(), "utf8"));
  }
  async function importFile(data) {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), upload.click()]);
    await chooser.setFiles({
      name: "palette.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
    });
  }
  await open.click();
  await page.setViewportSize({width:1024,height:650});
  const files = editor.getByRole("region",{name:"사용자 테마 JSON"});
  assert.ok(await files.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.ok(await upload.isVisible());
  await editor.getByRole("radio", { name: "하늘", exact: true }).check();
  const builtin = await exportFile();
  assert.equal(builtin.base, "sky");
  assert.deepEqual(builtin.tokens["--canvas"], { light: "#f6fbff", dark: "#111c25" });
  assert.equal(Object.keys(builtin.tokens).length, 17);
  const theme = { version: 1, name: "바다 유리", base: "sky", tokens: {
    "--canvas": { light: "#edfafa", dark: "#142b2b" }, "--radius-control": 18,
  } };
  await importFile(theme);
  const custom = editor.getByRole("radio", { name: "바다 유리 (사용자)", exact: true });
  await custom.waitFor();
  assert.ok(await custom.isChecked());
  assert.equal(await preview.evaluate(canvas), "rgb(237, 250, 250)");
  assert.equal(await root.evaluate(canvas), original);
  await importFile({ ...theme, tokens: { "--radius-control": "bad" } });
  await editor.getByRole("alert").waitFor();
  assert.equal(await preview.evaluate(canvas), "rgb(237, 250, 250)");
  await page.keyboard.press("Escape");
  await open.click();
  assert.equal(await custom.count(), 0);

  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: "dark" });
  await other.goto(base);
  await other.getByLabel("로컬 인증 토큰").waitFor();
  await importFile(theme);
  await custom.waitFor();
  const file = await exportFile();
  assert.deepEqual(file, theme);
  await editor.getByRole("button", { name: "테마 적용" }).click();
  await other.waitForFunction(() => getComputedStyle(document.documentElement).backgroundColor === "rgb(20, 43, 43)");
  await page.reload();
  await openSettings();
  assert.equal(await root.evaluate(canvas), "rgb(237, 250, 250)");
  assert.equal(await open.evaluate(el => getComputedStyle(el).borderTopLeftRadius), "18px");
  await open.click();
  await editor.getByRole("button", { name: "기본 테마로 복원" }).click();
  await editor.getByRole("button", { name: "테마 적용" }).click();
  assert.equal(await root.evaluate(canvas), original);
  await open.click();
  assert.ok(await custom.isVisible());
  await importFile(file);
  await custom.and(page.locator(":checked")).waitFor();
  assert.equal(await preview.evaluate(canvas), "rgb(237, 250, 250)");
  await editor.getByLabel("화면 밝기").selectOption("dark");
  assert.equal(await preview.evaluate(canvas), "rgb(20, 43, 43)");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(pageErrors, []);
});

test("실패한 턴에서 해당 호출의 본문을 열고 작성하던 대화로 돌아온다", async t => {
  let calls = 0;
  const fixture = createServer((req, res) => {
    assert.equal(req.url, "/openai/v1/chat/completions");
    res.writeHead(429, {"content-type":"application/json"}).end(JSON.stringify({error:`fixture failure ${++calls}`}));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => new Promise(resolve => fixture.close(resolve)));
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t, fixture.address().port, "", true);
  const headers = {authorization: `Bearer ${token}`};
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByLabel("메시지", {exact:true});
  const button = {name:"실패한 호출 보기", exact:true};
  for (const question of ["첫 질문", "둘째 질문"]) {
    await draft.fill(question);
    await page.getByRole("button", {name:"전송 ↑"}).click();
    await page.getByRole("article").filter({hasText:question}).getByRole("button", button).waitFor();
  }
  await page.reload();
  await draft.fill("이어 쓸 질문");
  const first = page.getByRole("article").filter({hasText:"첫 질문"}).getByRole("button", button);
  await first.click();
  const log = page.getByRole("dialog", {name:"실패한 호출", exact:true});
  await log.getByText("실패 · HTTP 429", {exact:true}).waitFor();
  await log.locator("pre").filter({hasText:"fixture failure 1"}).waitFor();
  await page.keyboard.press("Escape");
  await first.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "이어 쓸 질문");
  assert.equal(calls, 2);

  await page.route(base+"/api/call-logs/*",async route=>{
    const row = await (await route.fetch()).json();
    await route.fulfill({json:{...row,failedTurnId:crypto.randomUUID(),body:"PRIVATE_OTHER_TURN"}});
  },{times:1});
  await first.click();
  const retry = log.getByRole("button",{name:"호출 상세 다시 불러오기"});
  await retry.waitFor();
  assert.doesNotMatch(await log.textContent(),/PRIVATE_OTHER_TURN/);
  await retry.click();
  await log.locator("pre").filter({hasText:"fixture failure 1"}).waitFor();
  await page.keyboard.press("Escape");
  await first.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "이어 쓸 질문");
  assert.equal(calls, 2);

  assert.ok((await page.request.delete(`${base}/api/call-logs`, {headers})).ok());
  await first.click();
  await log.getByText("이 호출 로그는 더 이상 보관되어 있지 않습니다.").waitFor();
  assert.equal(await retry.count(),0);
  await log.getByRole("button", {name:"실패한 호출 닫기"}).click();
  await page.reload();
  await page.getByRole("article").filter({hasText:"첫 질문"}).waitFor();
  assert.equal(await page.getByRole("button", button).count(), 0);
  assert.deepEqual(pageErrors, []);
});

test("설정 복원은 마지막 분류와 하위 항목만 기억하고 명령과 미저장 양식을 구분한다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const button = name=>page.getByRole("button",{name,exact:true});
  const selected = async name=>assert.equal(await button(name).getAttribute("aria-pressed",{timeout:3000}),"true",name);
  await button("첫 대화 시작").click();
  await button("설정").click();
  await button("모든 대화의 기본값").click();
  const prompt = page.getByLabel("모든 대화의 공용 지침");
  await prompt.fill("저장하지 않은 문구");
  await page.keyboard.press("Escape");
  await button("설정").click();
  await selected("모든 대화의 기본값");
  assert.equal(await prompt.inputValue(),"");
  await button("응답 언어").click();
  await button("설정 닫기").click();
  await page.getByLabel("메시지",{exact:true}).press("Control+k");
  const search = page.getByRole("combobox",{name:"명령 검색"});
  await search.fill("AI 제공자");
  await search.press("Enter");
  await selected("AI 제공자");
  await button("설정 닫기").click();
  await button("설정").click();
  await selected("응답 언어");
  await button("기능·확장").click();
  await button("개발자 API").click();
  await button("설정 닫기").click();
  await page.setViewportSize({width:320,height:540});
  await reachSidebar(page);
  await button("설정").click();
  await selected("개발자 API");
  assert.ok(await button("기능·확장").evaluate(el=> {
    const r=el.getBoundingClientRect();
    return el===document.activeElement && r.left>=0 && r.right<=innerWidth;
  }));
  await button("AI 제공자").click();
  await button("영상 모델").click();
  await button("설정 닫기").click();
  await reachSidebar(page);
  await button("설정").click();
  await selected("영상 모델");
  await page.reload();
  await reachSidebar(page);
  await button("설정").click();
  await selected("대화 모델");
  assert.deepEqual(pageErrors,[]);
});

test("설정 복원으로 연결된 대화 모델 목록을 자동 조회하지 않는다", async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t,1,"",true);
  const headers = {authorization:"Bearer "+token};
  const response = await page.request.post(base+"/api/sessions",{headers,data:{provider:"openai",model:"fixture-a"}});
  assert.ok(response.ok());
  const {id} = await response.json();
  await page.evaluate(id=>sessionStorage.setItem("ags-session",id),id);
  let queries = 0;
  await page.route("**/api/providers/openai/models*",route=>{
    queries++;
    return route.fulfill({json:[{id:"fixture-a",name:"모의 목록"}]});
  });
  await page.reload();
  const button = name=>page.getByRole("button",{name,exact:true});
  await page.getByLabel("메시지",{exact:true}).waitFor();
  await button("설정").click();
  await page.getByRole("list",{name:"모델 목록"}).waitFor({timeout:3000});
  await button("설정 닫기").click();
  const before = queries;
  await button("설정").click();
  await button("모델 목록 불러오기").waitFor({timeout:3000});
  assert.equal(queries,before);
  await button("모델 목록 불러오기").click();
  await page.getByRole("list",{name:"모델 목록"}).waitFor();
  assert.equal(queries,before+1);
  assert.deepEqual(pageErrors,[]);
});

async function projectPair(t, folder) {
  const {page,pageErrors,base,token} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer "+token};
  const path = base+"/api/projects";
  const add = async name => (await (await page.request.post(path,{headers,data:{name}})).json()).id;
  const first = await add("기획");
  const second = await add("교정");
  if (folder) assert.ok((await page.request.put(path+"/"+second+"/root",{headers,data:{previous:null,path:folder}})).ok());
  const catalog = await (await page.request.get(path,{headers})).json();
  const sectionId = catalog.sections.find(s=>s.projectId===second).id;
  const chat = await (await page.request.post(base+"/api/sessions",{headers,data:{sectionId,provider:"mock",model:""}})).json();
  await page.evaluate(id=>sessionStorage.setItem("ags-session",id),chat.id);
  await page.reload();
  const draft = page.getByLabel("메시지",{exact:true});
  await draft.fill("읽던 대화의 초안");
  const button = name => page.getByRole("button",{name,exact:true});
  return {page,pageErrors,button,draft,first,second,catalog,path,sectionId};
}

async function excerptFolder(t) {
  const folder = await mkdtemp(join(tmpdir(),"ags-excerpt-picker-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  await writeFile(join(folder,"근거.md"),"제목\n결정\n근거\n제외");
  return folder;
}

async function projectCatalogFixture(t) {
  const pair = await projectPair(t,await excerptFolder(t));
  const {page,button,path,catalog,sectionId} = pair;
  await button("교정 / 일반 섹션 관리").waitFor();
  const missingSection = {...catalog,sections:catalog.sections.map(s=>s.id===sectionId ? {...s,id:crypto.randomUUID()} : s)};
  const requests = [];
  page.on("request",req=>{
    if (req.url().startsWith(path) || /\/(chat|workspace-read)$/.test(req.url())) requests.push(req);
  });
  return {...pair,requests,missingSection};
}

async function materialsFixture(t) {
  const pair = await projectCatalogFixture(t);
  const dialog = pair.page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  const retry = dialog.getByRole("button",{name:"프로젝트 목록 다시 불러오기",disabled:false});
  const tab = name => dialog.getByRole("button",{name,exact:true});
  return {...pair,dialog,retry,tab};
}

test("프로젝트 자료는 중복된 목록과 통신 오류를 거른 뒤 올바른 폴더만 연다", async t => {
  const {page,pageErrors,draft,path,second,catalog,dialog,requests,retry,tab} = await materialsFixture(t);
  await page.setViewportSize({width:320,height:568});
  const duplicate = {...catalog.projects.find(p=>p.id===second),root:"PRIVATE"};
  const replies = [{json:{...catalog,projects:[duplicate,...catalog.projects]}},{status:503,body:"PRIVATE"},{json:catalog}];
  await page.route(path,route=>route.fulfill(replies.shift()));
  await openProjectMaterials(page);
  for (let i=0;i<2;i++) {
    await retry.waitFor({timeout:4000});
    await tab("링크 추가").waitFor();
    assert.doesNotMatch(await dialog.innerText(),/PRIVATE|근거.md|연결 폴더 변경/);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    const box = await retry.boundingBox();
    assert.ok(box && box.x>=0 && box.x+box.width<=320 && box.y+box.height<=568);
    assert.ok(requests.every(r=>r.method()==="GET" && (r.url()===path || r.url().endsWith("/web-links"))));
    await retry.press("Enter");
  }
  await dialog.getByLabel("검색 문구").and(page.locator(":focus")).waitFor({timeout:4000});
  await tab("근거.md").waitFor();
  assert.equal(requests.filter(r=>r.url()===path).length,3);
  assert.equal(requests.filter(r=>r.url().endsWith("/web-links")).length,1);
  assert.deepEqual(requests.filter(r=>r.url().endsWith("/materials")).map(r=>r.url()),[path+"/"+second+"/materials"]);
  await page.keyboard.press("Escape");
  assert.equal(await draft.inputValue(),"읽던 대화의 초안");
  assert.deepEqual(pageErrors,[]);
});

test("프로젝트 자료는 프로젝트와 섹션이 돌아온 뒤 목록 위치만 복원한다", async t => {
  const {page,pageErrors,path,first,second,catalog,dialog,requests,missingSection,retry,tab} = await materialsFixture(t);
  await openProjectMaterials(page);
  await tab("파일").click();
  const file = tab("근거.md");
  await file.click();
  await tab("2줄 선택").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  requests.length = 0;
  const other = {projects:catalog.projects.filter(p=>p.id===first),sections:catalog.sections.filter(s=>s.projectId===first)};
  const replies = [other,missingSection,catalog];
  await page.route(path,route=>route.fulfill({json:replies.shift()}));
  await openProjectMaterials(page);
  for (const name of ["프로젝트","섹션"]) {
    await retry.waitFor({timeout:4000});
    await dialog.getByRole("alert").filter({hasText:name}).waitFor();
    assert.ok(requests.every(r=>r.url()===path || r.url().endsWith("/web-links")));
    await retry.press("Enter");
  }
  await file.and(page.locator(":focus")).waitFor({timeout:4000});
  assert.equal(await tab("파일").getAttribute("aria-pressed"),"true");
  assert.equal(await file.getAttribute("aria-current"),"true");
  assert.deepEqual(requests.filter(r=>r.url()!==path && !r.url().endsWith("/web-links"))
    .map(r=>[r.method(),r.url()]),[["POST",path+"/"+second+"/materials"]]);
  assert.deepEqual(pageErrors,[]);
});

test("프로젝트 자료는 목록 실패 중 편집한 링크를 복구 후에도 그대로 둔다", async t => {
  const {page,pageErrors,path,dialog,requests,retry,tab,draft} = await materialsFixture(t);
  await page.route(path,route=>route.abort(),{times:1});
  await openProjectMaterials(page);
  await retry.waitFor({timeout:4000});
  await tab("링크 추가").click();
  const name = dialog.getByLabel("링크 이름");
  await name.fill("교정 기준");
  await retry.press("Enter");
  await tab("연결 폴더 변경").waitFor({timeout:4000});
  assert.equal(await tab("웹 링크").getAttribute("aria-pressed"),"true");
  assert.ok(await dialog.evaluate(el=>el.contains(document.activeElement)));
  assert.ok(await name.isVisible());
  assert.equal(await name.inputValue(),"교정 기준");
  assert.ok(requests.every(r=>r.method()==="GET" && (r.url()===path || r.url().endsWith("/web-links"))));
  assert.equal(requests.filter(r=>r.url().endsWith("/web-links")).length,1);
  assert.equal(await draft.inputValue(),"읽던 대화의 초안");
  assert.deepEqual(pageErrors,[]);
});

test("프로젝트 자료는 지연된 목록을 재시도하거나 닫을 때 이전 조회를 취소한다", {timeout:30_000}, async t => {
  const {page,pageErrors,path,dialog,requests,retry,tab,draft} = await materialsFixture(t);
  await page.clock.install();
  const held = [Promise.withResolvers(),Promise.withResolvers()];
  let count = 0;
  await page.route(path,route=>held[count++].resolve(route),{times:2});
  await openProjectMaterials(page);
  for (const [i,request] of held.entries()) {
    const route = await request.promise;
    const cancelled = page.waitForEvent("requestfailed",req=>req===route.request());
    if (!i) {
      await tab("파일").click();
      await page.clock.fastForward(10_000);
      await retry.click({timeout:4000});
    } else {
      assert.equal(await tab("파일").getAttribute("aria-pressed"),"true");
      assert.equal(await retry.count(),0);
      await page.keyboard.press("Escape");
    }
    await cancelled;
  }
  await dialog.waitFor({state:"hidden"});
  assert.equal(requests.filter(r=>r.url()===path).length,2);
  assert.equal(await draft.inputValue(),"읽던 대화의 초안");
  assert.deepEqual(pageErrors,[]);
});

async function excerptFixture(t) {
  const pair = await projectCatalogFixture(t);
  const picker = pair.page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부",exact:true});
  const select = picker.getByRole("combobox",{name:"프로젝트 선택"});
  const retry = picker.getByRole("button",{name:"프로젝트 목록 다시 불러오기",disabled:false});
  return {...pair,picker,select,retry};
}

test("발췌 첨부는 누락된 섹션과 잘못된 목록을 다시 확인한 뒤 직접 고른 줄만 첨부한다", async t => {
  const {page,pageErrors,draft,path,second,catalog,picker,select,retry,requests,missingSection} = await excerptFixture(t);
  await page.setViewportSize({width:320,height:568});
  const replies = [{json:missingSection},{json:{...catalog,sections:[...catalog.sections,catalog.sections[0]]}},
    {body:"PRIVATE_ERROR",status:503},{json:catalog}];
  await page.route(path,route=>route.fulfill(replies.shift()));
  await openComposerSource(page,"파일 줄 첨부");
  for (let i=0;i<3;i++) {
    await retry.waitFor({timeout:4000});
    if (i===0) await picker.getByRole("alert").filter({hasText:"섹션"}).waitFor();
    else assert.equal(await select.count(),0);
    assert.doesNotMatch(await picker.innerText(),/PRIVATE|근거.md|새 프로젝트/);
    assert.deepEqual(requests.map(r=>[r.method(),r.url()]),Array(i+1).fill(["GET",path]));
    assert.ok(await picker.evaluate(el=>el.scrollWidth<=el.clientWidth));
    const box = await retry.boundingBox();
    assert.ok(box && box.y + box.height <= 568);
    await retry.press("Enter");
  }
  await picker.getByRole("button",{name:"근거.md",exact:true}).waitFor();
  assert.equal(await select.inputValue(),second);
  assert.ok(await select.evaluate(el=>el.matches(":focus")));
  await picker.getByRole("button",{name:"근거.md",exact:true}).click();
  await picker.getByRole("button",{name:"2줄 선택",exact:true}).click();
  await picker.getByRole("button",{name:"3줄 선택",exact:true}).click({modifiers:["Shift"]});
  await picker.getByRole("button",{name:"현재 대화에 첨부"}).click();
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"읽던 대화의 초안");
  const sent = requests.filter(r=>/\/(attach|chat|workspace-read)$/.test(r.url()));
  assert.deepEqual(sent.map(r=>r.url()),[path+"/"+second+"/attach"]);
  const {start,end} = sent[0].postDataJSON();
  assert.deepEqual([start,end],[2,3]);
  assert.deepEqual(pageErrors,[]);
});

test("발췌 첨부는 프로젝트가 사라져도 자동으로 다른 폴더를 열지 않고 직접 선택을 허용한다", async t => {
  const {page,pageErrors,button,draft,first,catalog,path,picker,select,retry,requests} = await excerptFixture(t);
  const missing = {...catalog,projects:catalog.projects.filter(p=>p.id===first),sections:catalog.sections.filter(s=>s.projectId===first)};
  await page.route(path,route=>route.fulfill({json:missing}),{times:1});
  await openComposerSource(page,"파일 줄 첨부");
  await retry.waitFor({timeout:4000});
  assert.equal(await select.inputValue(),"");
  assert.equal(await picker.getByLabel("작업 폴더 절대 경로").count(),0);
  await select.selectOption(first);
  await picker.getByLabel("작업 폴더 절대 경로").waitFor();
  assert.equal(await retry.count(),0);
  assert.deepEqual(requests.map(r=>r.url()),[path]);
  await page.keyboard.press("Escape");
  await button("자료 추가").and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"읽던 대화의 초안");
  assert.deepEqual(pageErrors,[]);
});

test("발췌 첨부는 @ 파일 재조회 때 폴더가 바뀌면 원문을 열지 않고 입력을 보존한다", async t => {
  const {page,pageErrors,draft,second,catalog,path,picker,retry,requests,missingSection} = await excerptFixture(t);
  const changed = {...catalog,projects:catalog.projects.map(p=>p.id===second ? {...p,rootKey:"0".repeat(64)} : p)};
  const replies = [missingSection,changed];
  await page.route(path,route=>route.fulfill({json:replies.shift()}));
  await draft.fill("정리할 자료 @근거");
  await page.getByRole("option",{name:"근거.md"}).click();
  await retry.waitFor({timeout:4000});
  await retry.press("Enter");
  await picker.getByRole("alert").filter({hasText:"연결 폴더가 바뀌었습니다"}).waitFor();
  assert.equal(await picker.getByRole("combobox").count(),0);
  assert.equal(requests.filter(r=>/\/(file|entries|attach|chat|workspace-read)$/.test(r.url())).length,0);
  await page.keyboard.press("Escape");
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"정리할 자료 @근거");
  assert.deepEqual(pageErrors,[]);
});

test("발췌 첨부는 @ 파일의 섹션이 복구되면 창 안에 초점을 두고 첨부 후에만 멘션을 지운다", async t => {
  const {page,pageErrors,draft,path,picker,retry,requests,missingSection} = await excerptFixture(t);
  await page.route(path,route=>route.fulfill({json:missingSection}),{times:1});
  await draft.fill("정리할 자료 @근거");
  await page.getByRole("option",{name:"근거.md"}).click();
  await retry.press("Enter");
  const line = picker.getByRole("button",{name:"2줄 선택",exact:true});
  await line.waitFor();
  assert.ok(await picker.evaluate(el=>el.contains(document.activeElement)));
  assert.equal(await draft.inputValue(),"정리할 자료 @근거");
  await line.click();
  await picker.getByRole("button",{name:"현재 대화에 첨부"}).click();
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"정리할 자료 ");
  assert.deepEqual(requests.map(r=>r.url().split("/").at(-1)).filter(name=>["file","attach","chat"].includes(name)),["file","attach"]);
  assert.deepEqual(pageErrors,[]);
});

test("발췌 첨부는 지연된 목록을 재조회하고 창을 닫으면 남은 요청을 취소한다", {timeout:30_000}, async t => {
  const {page,pageErrors,button,draft,path,retry,requests} = await excerptFixture(t);
  await page.clock.install();
  const held = [Promise.withResolvers(),Promise.withResolvers()];
  let count = 0;
  await page.route(path,route=>held[count++].resolve(route),{times:2});
  await openComposerSource(page,"파일 줄 첨부");
  for (const [i,request] of held.entries()) {
    const route = await request.promise;
    const cancelled = page.waitForEvent("requestfailed",req=>req===route.request());
    if (i===0) {
      await page.clock.fastForward(10_000);
      await retry.click({timeout:4000});
    } else await page.keyboard.press("Escape");
    await cancelled;
  }
  await button("자료 추가").and(page.locator(":focus")).waitFor();
  assert.deepEqual(requests.map(r=>r.url()),[path,path]);
  assert.equal(await draft.inputValue(),"읽던 대화의 초안");
  assert.deepEqual(pageErrors,[]);
});

test("발췌 첨부는 프로젝트 생성과 폴더 연결 후 목록만 실패하면 쓰기를 반복하지 않는다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const folder = await excerptFolder(t);
  await page.getByRole("button",{name:"첫 대화 시작"}).click();
  const picker = page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부"});
  const retry = picker.getByRole("button",{name:"프로젝트 목록 다시 불러오기",disabled:false});
  await openComposerSource(page,"파일 줄 첨부");
  await picker.getByLabel("프로젝트 이름").fill("새 교정");
  const methods = [];
  let failNext = false;
  await page.route(/\/api\/projects(?:\/[^/]+\/root)?$/,route=>{
    const method = route.request().method();
    methods.push(method);
    if (failNext) {
      failNext = false;
      return route.fulfill({status:503});
    }
    failNext = method !== "GET";
    return route.continue();
  });
  await picker.getByRole("button",{name:"프로젝트 만들기"}).click();
  await retry.waitFor({timeout:4000});
  assert.equal(await picker.getByLabel("프로젝트 이름").count(),0);
  await retry.click();
  await picker.getByLabel("작업 폴더 절대 경로").fill(folder);
  const project = await picker.getByRole("combobox").inputValue();
  await picker.getByRole("button",{name:"읽기 전용 연결"}).click();
  await retry.waitFor({timeout:4000});
  assert.equal(await picker.getByLabel("작업 폴더 절대 경로").count(),0);
  await retry.click();
  await picker.getByRole("button",{name:"근거.md",exact:true}).waitFor();
  assert.equal(await picker.getByRole("combobox").inputValue(),project);
  assert.deepEqual(methods,["POST","GET","GET","PUT","GET","GET"]);
  assert.deepEqual(pageErrors,[]);
});

test("파일 패널은 대화의 프로젝트·섹션이 없으면 다른 연결 양식을 열지 않고 목록만 다시 읽는다", async t => {
  const {page,pageErrors,draft,first,second,catalog,path,sectionId} = await projectPair(t);
  const other = {...catalog.sections.find(s=>s.id===sectionId), id:crypto.randomUUID(), name:"다른 섹션"};
  const replies = [
    {...catalog,projects:catalog.projects.filter(p=>p.id===first),sections:catalog.sections.filter(s=>s.projectId===first)},
    {...catalog,sections:[...catalog.sections.filter(s=>s.id!==sectionId),other]},
    catalog,
  ];
  const reads = [];
  page.on("request",req=>{ if (req.url().startsWith(path)) reads.push([req.method(),req.url()]); });
  await page.route(path,route=>route.fulfill({json:replies.shift()}));
  await openPanelPage(page,"프로젝트 파일");
  const panel = page.getByRole("dialog",{name:"프로젝트 · 파일"});
  const retry = panel.getByRole("button",{name:"프로젝트 목록 다시 불러오기",disabled:false});
  await page.setViewportSize({width:320,height:568});
  for (const missing of ["프로젝트를","섹션을"]) {
    await panel.getByRole("alert").filter({hasText:"선택한 "+missing+" 찾을 수 없습니다"}).waitFor({timeout:4000});
    assert.equal(await panel.locator(".project-breadcrumb, .project-content").count(),0);
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth));
    const box = await retry.boundingBox();
    assert.ok(box && box.y + box.height <= 568);
    await retry.press("Enter");
  }
  const crumb = panel.locator(".project-breadcrumb");
  await crumb.waitFor();
  assert.equal(await crumb.getAttribute("data-project"),second);
  assert.equal(await crumb.getAttribute("data-section"),sectionId);
  await panel.getByLabel("작업 폴더 절대 경로").waitFor();
  assert.ok(await panel.locator("header h2").evaluate(el=>el.matches(":focus")));
  assert.deepEqual(reads,Array(3).fill(["GET",path]));
  await panel.getByRole("button",{name:panelCloseName}).click();
  assert.equal(await draft.inputValue(),"읽던 대화의 초안");
  assert.deepEqual(pageErrors,[]);
});

test("파일 패널은 지식 안내도에서 중복·잘못된 목록과 조회 실패를 빈 연결로 표시하지 않는다", async t => {
  const {page,pageErrors,button,catalog,path} = await projectPair(t);
  const duplicate = {...catalog.sections[0], name:"PRIVATE"};
  const replies = [
    {json:{...catalog,sections:[...catalog.sections,duplicate]}},
    {json:{...catalog,projects:[...catalog.projects,catalog.projects[0]]}},
    {body:"PRIVATE_ERROR",status:503}, {json:catalog},
  ];
  await page.route(path,route=>route.fulfill(replies.shift()));
  await openPanelPage(page,"지식 안내도");
  const guide = page.getByRole("dialog",{name:"지식 안내도",exact:true});
  const retry = guide.getByRole("button",{name:"프로젝트 목록 다시 불러오기",disabled:false});
  for (let i=0;i<3;i++) {
    await retry.waitFor({timeout:4000});
    assert.doesNotMatch(await guide.innerText(),/PRIVATE|연결하면|프로젝트를 만들고/);
    assert.equal(await page.locator("aside").getByText("PRIVATE").count(),0);
    await retry.press("Enter");
  }
  await guide.getByText("교정 / 일반",{exact:true}).waitFor();
  assert.ok(await button("교정 / 일반 섹션 관리").isVisible());
  assert.equal(await guide.getByRole("alert").count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("파일 패널은 지연된 목록을 재조회하거나 패널을 닫으면 이전 요청을 취소한다", {timeout:30_000}, async t => {
  const {page,pageErrors,path} = await projectPair(t);
  await page.clock.install();
  const held = [Promise.withResolvers(),Promise.withResolvers()];
  let count = 0;
  await page.route(path,route=>held[count++].resolve(route),{times:2});
  await openPanelPage(page,"프로젝트 파일");
  const panel = page.getByRole("dialog",{name:"프로젝트 · 파일"});
  const retry = panel.getByRole("button",{name:"프로젝트 목록 다시 불러오기"});
  for (const [i,request] of held.entries()) {
    const route = await request.promise;
    const cancelled = page.waitForEvent("requestfailed",req=>req===route.request());
    if (i===0) {
      await page.clock.fastForward(10_000);
      await retry.click({timeout:4000});
    } else await panel.getByRole("button",{name:panelCloseName}).click();
    await cancelled;
  }
  await openPanelPage(page,"프로젝트 파일");
  await panel.locator(".project-breadcrumb").filter({hasText:"교정"}).waitFor();
  assert.deepEqual(pageErrors,[]);
});

test("파일 패널은 프로젝트 생성 후 목록 응답만 실패하면 생성을 반복하지 않고 새 프로젝트를 복구한다", async t => {
  const {page,pageErrors,base} = await openBrowserWorkspace(t);
  const path = base+"/api/projects";
  const requests = [];
  await openPanelPage(page,"프로젝트 파일");
  const panel = page.getByRole("dialog",{name:"프로젝트 · 파일"});
  await panel.getByLabel("프로젝트 이름").fill("새 교정");
  await page.route(path,route=>{
    requests.push(route.request().method());
    return requests.length===2 ? route.fulfill({status:503}) : route.continue();
  });
  await panel.getByRole("button",{name:"프로젝트 만들기"}).click();
  const retry = panel.getByRole("button",{name:"프로젝트 목록 다시 불러오기"});
  await retry.waitFor({timeout:4000});
  assert.equal(await panel.getByRole("button",{name:"프로젝트 만들기"}).count(),0);
  await retry.click();
  await panel.locator(".project-breadcrumb").filter({hasText:"새 교정"}).waitFor();
  assert.deepEqual(requests,["POST","GET","GET"]);
  assert.deepEqual(pageErrors,[]);
});

async function activityFixture(t) {
  const {page,pageErrors,button,draft,first,second,catalog,path} = await projectPair(t);
  await button("기록").click();
  const records = page.getByRole("dialog",{name:"기록",exact:true});
  const picker = records.getByRole("combobox",{name:"프로젝트 선택"});
  const history = records.getByRole("region",{name:"프로젝트 활동 기록"});
  const requests = [];
  page.on("request",req=>{
    if (req.url()===path || req.url().endsWith("/activity")) requests.push(req.method()+" "+req.url());
  });
  return {page,pageErrors,button,draft,first,second,catalog,path,records,picker,history,requests};
}

test("프로젝트 활동은 지정한 프로젝트가 없거나 중복되면 다른 프로젝트의 기록을 열지 않는다", async t => {
  const {page,pageErrors,button,draft,first,second,catalog,path,records,picker,history,requests} = await activityFixture(t);
  await page.setViewportSize({width:320,height:568});
  const other = catalog.projects.find(p=>p.id===first);
  const responses = [
    {...catalog,projects:[other]}, {...catalog,projects:[other,...catalog.projects]}, catalog,
  ];
  await page.route(path,route=>route.fulfill({json:responses.shift()}));
  await button("프로젝트 활동").click();
  const retry = records.getByRole("button",{name:"프로젝트 목록 다시 불러오기",disabled:false});
  await retry.waitFor({timeout:4000});
  assert.equal(await picker.inputValue(),"");
  assert.equal(await history.count(),0);
  assert.deepEqual(requests,["GET "+path]);
  await retry.press("Enter");
  await retry.waitFor();
  assert.equal(await picker.count(),0);
  assert.deepEqual(requests,Array(2).fill("GET "+path));
  await retry.press("Enter");
  await history.getByText("아직 파일 활동이 없습니다.").waitFor();
  assert.equal(await picker.inputValue(),second);
  assert.ok(await picker.evaluate(el=>el.matches(":focus")));
  assert.deepEqual(requests,[...Array(3).fill("GET "+path),`GET ${path}/${second}/activity`]);
  await button("기록 닫기").click();
  assert.equal(await draft.inputValue(),"읽던 대화의 초안");
  assert.deepEqual(pageErrors,[]);
});

test("프로젝트 활동 갱신은 다른 프로젝트·잘못된 기록을 숨기고 해당 활동만 다시 읽는다", async t => {
  const {page,pageErrors,button,first,second,path,picker,history,requests} = await activityFixture(t);
  await page.setViewportSize({width:320,height:568});
  const row = {id:3,projectId:second,action:"file",path:"검토.md",start:1,end:3,time:Date.now(),error:null,backup:null};
  const other = {...row,id:2,path:"PRIVATE.md",projectId:first};
  const responses = [
    {json:[row]}, {json:[row,other]}, {json:[{...row,time:1e20}]}, {body:"PRIVATE_ERROR"},
    {json:[{...row,id:4,path:"새 기록.md"}]},
  ];
  const url = `${path}/${second}/activity`;
  await page.route(url,route=>route.fulfill(responses.shift()));
  await button("프로젝트 활동").click();
  const previous = history.getByText("검토.md · 1–3줄",{exact:true});
  await previous.waitFor();
  requests.length = 0;
  await button("기록 새로고침").click();
  const retry = history.getByRole("button",{name:"활동 기록 다시 불러오기",disabled:false});
  for (let i=0;i<3;i++) {
    await retry.waitFor({timeout:4000});
    assert.ok(await previous.isVisible());
    assert.match(await history.textContent(),/이전 기록/);
    assert.doesNotMatch(await history.textContent(),/PRIVATE|아직 파일 활동이 없습니다/);
    assert.ok(await page.locator(".settings-detail").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await retry.press("Enter");
  }
  await history.getByText("새 기록.md · 1–3줄").waitFor();
  assert.equal(await previous.count(),0);
  assert.equal(await picker.inputValue(),second);
  assert.ok(await button("기록 새로고침").evaluate(el=>el.matches(":focus")));
  assert.deepEqual(requests,Array(4).fill("GET "+url));
  assert.deepEqual(pageErrors,[]);
});

test("프로젝트 활동에서 지연된 요청은 재시도·프로젝트 전환·창 닫기 때 취소한다", {timeout:30_000}, async t => {
  const {page,pageErrors,button,first,second,path,picker,history} = await activityFixture(t);
  await page.clock.install();
  function hold(url) {
    const pending = Promise.withResolvers();
    return page.route(url,route=>pending.resolve(route),{times:1}).then(()=>pending.promise);
  }
  async function cancel(pending,change) {
    const route = await pending;
    const aborted = page.waitForEvent("requestfailed",req=>req===route.request());
    await change();
    await aborted;
  }
  const catalog = hold(path);
  await button("프로젝트 활동").click();
  await catalog;
  await page.clock.fastForward(10_000);
  const project = hold(`${path}/${second}/activity`);
  await cancel(catalog,()=>button("프로젝트 목록 다시 불러오기").click({timeout:4000}));
  await project;
  await page.clock.fastForward(10_000);
  const retry = hold(`${path}/${second}/activity`);
  await cancel(project,()=>button("활동 기록 다시 불러오기").click());
  await cancel(retry,()=>picker.selectOption(first));
  await history.getByText("아직 파일 활동이 없습니다.").waitFor();
  const refresh = hold(`${path}/${first}/activity`);
  await button("기록 새로고침").click();
  await refresh;
  assert.equal(await history.getByText("아직 파일 활동이 없습니다.").count(),0);
  await cancel(refresh,()=>button("기록 닫기").click());
  assert.deepEqual(pageErrors,[]);
});

async function callHistoryFixture(t) {
  const {page,token,base,pageErrors} = await openBrowserWorkspace(t);
  const list = base+"/api/sessions";
  const headers = {authorization:"Bearer "+token};
  const chat = await (await page.request.post(list,{headers,data:{provider:"mock",model:""}})).json();
  assert.ok(chat.id);
  const session = {...chat,title:"전시 교정"};
  const rows = [null,session.id,session.id].map((id,index)=>({
    id:crypto.randomUUID(),session:id,model:"fixture-a",provider:"openai",kind:"chat",
    status:"completed",started:Date.now(),durationMs:1,httpStatus:200,usage:{inputTokens:10+index},
  }));
  await page.route(base+"/api/call-logs?usage=1",route=>route.fulfill({json:rows}));
  await page.route(base+"/api/call-logs/*",route=>{
    const row = rows.find(item=>route.request().url().endsWith(item.id));
    return route.fulfill({json:{...row,headers:{},body:"",bodyLimited:false,answer:"교정 완료",answerLimited:false}});
  });
  const requests = [];
  page.on("request",request=>{
    const path = new URL(request.url()).pathname;
    if (/^\/api\/(sessions$|call-logs|settings\/call-logs|usage\/monthly)/.test(path)) requests.push(request.method()+" "+path);
  });
  const button = name=>page.getByRole("button",{name,exact:true});
  const filter = page.getByRole("group",{name:"호출 필터"}).getByLabel("대화",{exact:true});
  return {page,pageErrors,list,session,rows,requests,button,filter};
}

test("호출 상세는 선택한 기록과 다른 응답을 숨기고 같은 상세만 다시 읽는다", async t => {
  const {page,pageErrors,button,filter,session,rows,requests} = await callHistoryFixture(t);
  await page.setViewportSize({width:320,height:568});
  await reachSidebar(page);
  await button("기록").click();
  await filter.selectOption(session.id);
  const picker = page.getByLabel("호출 선택");
  const detail = page.getByRole("region",{name:"호출 상세"});
  await detail.getByText(new RegExp(rows[1].id)).waitFor();
  const row = rows[2];
  const path = "/api/call-logs/"+row.id;
  const other = {...row,headers:{},body:"PRIVATE_BODY",answer:"PRIVATE_ANSWER",bodyLimited:false,answerLimited:false};
  const responses = [
    {json:{...other,id:rows[1].id}},
    {json:{...other,session:crypto.randomUUID()}},
    {json:{...other,model:"other-model"}},
    {json:{...other,request:{}}},
    {json:{...other,workspaceReads:[{tool:"search_workspace",path:"",query:"전시",hits:[{}]}]}},
    {body:"{PRIVATE_JSON"},
    {status:503,body:"PRIVATE_ERROR"},
  ];
  const attempts = responses.length;
  await page.route("**"+path,route=>route.fulfill(responses.shift()),{times:attempts});
  requests.length = 0;
  await picker.selectOption(row.id);
  const retry = page.getByRole("button",{name:"호출 상세 다시 불러오기",disabled:false});
  for (let i=0;i<attempts;i++) {
    await retry.waitFor();
    assert.equal(await detail.count(),0);
    assert.equal(await button("이 호출 JSON 다운로드").count(),0);
    assert.doesNotMatch(await page.locator(".call-logs").textContent(),/PRIVATE_/);
    assert.equal(await picker.inputValue(),row.id);
    assert.ok(await page.locator(".settings-detail").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await retry.press("Enter");
  }
  await detail.getByText(new RegExp(row.id)).waitFor();
  assert.ok(await detail.evaluate(el=>el.matches(":focus")));
  assert.equal(await filter.inputValue(),session.id);
  assert.deepEqual(requests,Array(attempts+1).fill("GET "+path));
  const downloaded = page.waitForEvent("download");
  await button("이 호출 JSON 다운로드").click();
  const saved = JSON.parse(await readFile(await (await downloaded).path(),"utf8"));
  assert.equal(saved.id,row.id);
  assert.equal(saved.answer,"교정 완료");
  assert.deepEqual(pageErrors,[]);
});

test("지연된 호출 상세는 재시도와 선택 변경 시 취소하고 다른 호출에 섞지 않는다", {timeout:30_000}, async t => {
  const {page,pageErrors,button,rows,requests} = await callHistoryFixture(t);
  await page.clock.install();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const path = "/api/call-logs/"+rows[0].id;
  await page.route("**"+path,route=>second.resolve(route),{times:1});
  await page.route("**"+path,route=>first.resolve(route),{times:1});
  await button("기록").click();
  const previous = await first.promise;
  await page.clock.fastForward(10_000);
  const retry = button("호출 상세 다시 불러오기");
  await retry.waitFor();
  assert.equal(requests.filter(r=>r==="GET "+path).length,1);
  const aborted = page.waitForEvent("requestfailed",request=>request===previous.request());
  await retry.click();
  await aborted;
  const pending = await second.promise;
  const cancelled = page.waitForEvent("requestfailed",request=>request===pending.request());
  await page.getByLabel("호출 선택").selectOption(rows[1].id);
  await cancelled;
  const detail = page.getByRole("region",{name:"호출 상세"});
  await detail.getByText(new RegExp(rows[1].id)).waitFor();
  assert.equal(requests.filter(r=>r==="GET "+path).length,2);
  assert.equal(await retry.count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("호출 로그 내보내기는 전체·필터 목록과 다른 파일을 막고 선택과 펼친 답변을 유지한다", async t => {
  const {page,pageErrors,button,filter,session,rows,requests} = await callHistoryFixture(t);
  await page.setViewportSize({width:320,height:568});
  await reachSidebar(page);
  await button("기록").click();
  await filter.selectOption(session.id);
  const picker = page.getByLabel("호출 선택");
  await picker.selectOption(rows[2].id);
  const detail = page.getByRole("region",{name:"호출 상세"});
  await detail.getByText(new RegExp(rows[2].id)).waitFor();
  await detail.getByText("최종 답변").click();
  const logs = rows.map(row=>({...row,body:"",answer:"교정 완료",headers:{},bodyLimited:false,answerLimited:false}));
  const filtered = logs.slice(1);
  const rejected = [
    {json:[logs[0],logs[2]]}, {json:[logs[1]]}, {json:[logs[1],logs[1]]}, {json:filtered.toReversed()},
    {json:[logs[1],{...logs[2],usage:{inputTokens:99}}]},
    {json:[logs[1],{...logs[2],headers:{id:3}}]},
    {status:409,json:{error:"call_selection_changed"}},
    {body:"PRIVATE_RESPONSE"},
  ];
  const newer = {...logs[0],id:crypto.randomUUID()};
  const cases = [...rejected,{json:filtered},{json:[newer,...logs]},{json:logs}];
  const selections = [];
  await page.route("**/api/call-logs/export",route=>{
    selections.push(route.request().postDataJSON());
    return route.fulfill(cases.shift());
  });
  const files = [];
  page.on("download",file=>files.push(file));
  const partial = button("필터 결과 JSON 다운로드");
  const all = button("전체 JSON 다운로드");
  requests.length = 0;
  for (const invalid of rejected) {
    const response = page.waitForResponse("**/api/call-logs/export");
    await partial.click();
    await (await response).finished();
    await partial.waitFor();
    const notice = page.locator(".call-logs").getByRole("alert");
    await notice.waitFor({timeout:4000});
    assert.doesNotMatch(await page.locator(".call-logs").textContent(),/PRIVATE_RESPONSE/);
    if (invalid.status===409) assert.match(await notice.textContent(),/보관 한도/);
    else if (invalid.json) assert.match(await notice.textContent(),/목록을 새로고침/);
    assert.ok(await page.locator(".settings-detail").evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.equal(files.length,0);
  }
  assert.equal(await filter.inputValue(),session.id);
  assert.equal(await picker.inputValue(),rows[2].id);
  assert.ok(await detail.getByText("교정 완료").isVisible());
  const file = page.waitForEvent("download");
  await partial.click();
  assert.deepEqual(JSON.parse(await readFile(await (await file).path(),"utf8")),filtered);
  await all.click();
  await page.locator(".call-logs").getByRole("alert").waitFor();
  assert.equal(files.length,1);
  const full = page.waitForEvent("download");
  await all.click();
  assert.deepEqual(JSON.parse(await readFile(await (await full).path(),"utf8")),logs);
  const posts = rejected.length + 1;
  assert.deepEqual(selections,[...Array(posts).fill({ids:filtered.map(row=>row.id)}),null,null]);
  assert.deepEqual(requests,[...Array(posts).fill("POST /api/call-logs/export"),...Array(2).fill("GET /api/call-logs/export")]);
  assert.deepEqual(pageErrors,[]);
});

test("호출 로그 내보내기는 취소·필터 변경·화면 이동·창 닫기 뒤 파일을 저장하지 않는다", {timeout:30_000}, async t => {
  const {page,pageErrors,button,filter,session,requests} = await callHistoryFixture(t);
  await button("기록").click();
  await filter.selectOption(session.id);
  const files = [];
  page.on("download",file=>files.push(file));
  async function cancel(filtered,leave) {
    const pending = Promise.withResolvers();
    await page.route("**/api/call-logs/export",route=>pending.resolve(route),{times:1});
    await button(filtered ? "필터 결과 JSON 다운로드" : "전체 JSON 다운로드").click();
    const held = await pending.promise;
    const stop = button(filtered ? "필터 결과 다운로드 취소" : "전체 다운로드 취소");
    await stop.waitFor({timeout:3000});
    assert.ok(await button("로그 전체 비우기").isDisabled());
    assert.ok(await button("목록 새로고침").isDisabled());
    const aborted = page.waitForEvent("requestfailed",req=>req===held.request());
    await leave(stop);
    await aborted;
  }
  await cancel(true,stop=>stop.click());
  await cancel(true,()=>button("필터 초기화").click());
  await cancel(false,()=>button("API 사용량").click());
  await button("호출 로그").click();
  await cancel(false,()=>button("프로젝트 활동").click());
  await button("호출 로그").click();
  await cancel(false,()=>button("기록 닫기").click());
  assert.equal(requests.filter(r=>r.endsWith("/export")).length,5);
  assert.deepEqual(files,[]);
  assert.deepEqual(pageErrors,[]);
});

test("로그 전체 비우기는 필터 밖의 건수도 알리고 목록이 바뀌면 다시 읽은 뒤에만 새로 확인한다", async t => {
  const {page,pageErrors,button,filter,session,rows,requests} = await callHistoryFixture(t);
  await page.setViewportSize({width:320,height:568});
  await reachSidebar(page);
  const first = `"${"a".repeat(64)}"`;
  const next = `"${"b".repeat(64)}"`;
  let tag = first;
  let current = rows;
  const sent = [];
  await page.route("**/api/call-logs?usage=1",route=>{
    if (route.request().method()==="GET") return route.fulfill({json:current,headers:{etag:tag}});
    sent.push(route.request().headers()["if-match"]);
    if (sent.length===1) {
      tag = next;
      current = rows.slice(1);
      return route.fulfill({status:412,json:{error:"call_selection_changed"}});
    }
    current = [];
    return route.fulfill({json:{deleted:2}});
  });
  await button("기록").click();
  await filter.selectOption(session.id);
  await page.getByText("3건 중 2건",{exact:true}).waitFor();
  const clear = button("로그 전체 비우기");
  const prompts = [];
  page.on("dialog",dialog=>{
    prompts.push(dialog.message());
    return prompts.length===1 ? dialog.dismiss() : dialog.accept();
  });
  await clear.click();
  assert.match(prompts[0],/전체 3건.*모든 월.*사용량/);
  assert.deepEqual(sent,[]);
  await clear.click();
  const check = button("호출 목록 다시 확인");
  await check.waitFor({timeout:4000});
  assert.deepEqual(sent,[first]);
  assert.ok(await clear.isDisabled());
  assert.ok(await button("전체 JSON 다운로드").isDisabled());
  assert.ok(await page.locator(".settings-detail").evaluate(el=>el.scrollWidth<=el.clientWidth));
  requests.length = 0;
  await check.press("Enter");
  await page.getByText("2건 중 2건",{exact:true}).waitFor();
  assert.equal(await filter.inputValue(),session.id);
  assert.ok(await filter.evaluate(el=>el.matches(":focus")));
  assert.deepEqual(requests.filter(r=>!r.startsWith("GET /api/call-logs/")),["GET /api/call-logs"]);
  await clear.click();
  await page.getByText("아직 기록된 호출이 없습니다.").waitFor();
  assert.match(prompts[2],/전체 2건/);
  assert.deepEqual(sent,[first,next]);
  assert.deepEqual(pageErrors,[]);
});

test("로그 전체 비우기 응답이 불확실하면 이전 상세를 숨기고 삭제 없이 다시 확인한다", {timeout:30_000}, async t => {
  const {page,pageErrors,button,rows} = await callHistoryFixture(t);
  await page.clock.install();
  const pending = Promise.withResolvers();
  let deletes = 0;
  let missing = true;
  await page.route("**/api/call-logs?usage=1",route=>{
    if (route.request().method()==="GET")
      return route.fulfill({json:deletes===3 ? [] : rows,headers:missing ? {} : {etag:`"${"c".repeat(64)}"`}});
    deletes++;
    if (deletes===1) return route.fulfill({json:{deleted:2}});
    if (deletes===2) return route.fulfill({status:503,body:"PRIVATE_ERROR"});
    return pending.resolve(route);
  });
  await button("기록").click();
  const clear = button("로그 전체 비우기");
  const detail = page.getByRole("region",{name:"호출 상세"});
  await detail.waitFor();
  assert.ok(await clear.isDisabled());
  missing = false;
  await button("목록 새로고침").click();
  page.on("dialog",dialog=>dialog.accept());
  const check = button("호출 목록 다시 확인");
  for (let i=1;i<=3;i++) {
    await page.getByRole("button",{name:"로그 전체 비우기",disabled:false}).click();
    if (i===3) {
      const delayed = await pending.promise;
      const aborted = page.waitForEvent("requestfailed",req=>req===delayed.request());
      await page.clock.fastForward(10_000);
      await aborted;
    }
    await check.waitFor();
    assert.ok(await clear.isDisabled());
    assert.equal(await detail.count(),0);
    assert.doesNotMatch(await page.locator(".call-logs").textContent(),/PRIVATE_ERROR|아직 기록된 호출이 없습니다/);
    if (i===1) {
      await page.route("**/api/call-logs?usage=1",route=>route.fulfill({status:503}),{times:1});
      await check.press("Enter");
      await page.getByText("호출 목록을 읽지 못했습니다.").waitFor();
      assert.ok(await clear.isDisabled());
      assert.equal(deletes,1);
      assert.ok(await check.evaluate(el=>el.matches(":focus"),undefined,{timeout:3000}));
    }
    await check.click();
    if (i<3) await detail.waitFor();
    else await page.getByText("아직 기록된 호출이 없습니다.").waitFor();
    assert.equal(deletes,i);
  }
  assert.deepEqual(pageErrors,[]);
});

test("호출 로그는 대화 이름 조회가 실패하거나 중복돼도 선택한 호출과 상세를 유지한다", async t => {
  const {page,pageErrors,list,session,rows,requests,button,filter} = await callHistoryFixture(t);
  await page.setViewportSize({width:320,height:568});
  const responses = [
    {status:503,body:"PRIVATE_ERROR"},
    {json:[session,{...session,title:"PRIVATE_DUPLICATE"}]},
    {json:{items:[session]}},
    {json:[session]},
  ];
  await page.route(list,route=>route.fulfill(responses.shift()));
  await reachSidebar(page);
  await button("기록").click();
  await filter.selectOption(session.id);
  assert.ok(await page.locator(".settings-detail").evaluate(el=>el.scrollWidth<=el.clientWidth));
  const selected = page.getByLabel("호출 선택");
  await selected.selectOption(rows[2].id);
  const detail = page.getByRole("region",{name:"호출 상세"});
  await detail.getByText(new RegExp(rows[2].id)).waitFor();
  await detail.getByText("최종 답변").click();
  const retry = page.getByRole("button",{name:"대화 이름 다시 불러오기",disabled:false});
  requests.length = 0;
  for (let i=0;i<3;i++) {
    await retry.waitFor();
    assert.equal(await filter.locator("option:checked").textContent(),session.id);
    assert.ok(await detail.getByText("교정 완료").isVisible());
    assert.doesNotMatch(await page.locator(".call-logs").textContent(),/PRIVATE_|전시 교정/);
    await retry.press("Enter");
  }
  await detail.getByText(new RegExp(session.title)).waitFor();
  assert.equal(await filter.inputValue(),session.id);
  assert.ok(await filter.evaluate(el=>el.matches(":focus")));
  assert.equal(await selected.inputValue(),rows[2].id);
  assert.ok(await detail.getByText("교정 완료").isVisible());
  assert.deepEqual(requests,Array(3).fill("GET /api/sessions"));
  assert.deepEqual(pageErrors,[]);
});

test("최근 사용량은 대화 이름보다 먼저 열리고 이름만 다시 읽어도 조회 월과 필터가 남는다", {timeout:30_000}, async t => {
  const {page,pageErrors,list,session,requests,button,filter} = await callHistoryFixture(t);
  await page.clock.install();
  const held = Promise.withResolvers();
  await page.route(list,route=>route.fulfill({json:[session]}));
  await page.route(list,route=>held.resolve(route),{times:1});
  await button("기록").click();
  const pending = await held.promise;
  await button("API 사용량").click();
  const month = page.getByLabel("조회 월 (UTC)");
  const changed = page.waitForResponse("**/api/usage/monthly?month=2024-04");
  await month.fill("2024-04");
  assert.ok((await changed).ok());
  await page.getByText("최근 100건의 필터별 토큰 사용량",{exact:true}).click();
  await filter.selectOption(session.id);
  const table = page.getByRole("table",{name:"필터 결과 토큰 사용량"});
  await table.getByText("23",{exact:true}).waitFor();
  await page.clock.fastForward(10_000);
  const retry = button("대화 이름 다시 불러오기");
  await retry.waitFor();
  assert.equal(requests.filter(r=>r==="GET /api/sessions").length,1);
  requests.length = 0;
  const aborted = page.waitForEvent("requestfailed",request=>request===pending.request());
  await retry.click();
  await aborted;
  await filter.getByRole("option",{name:session.title}).waitFor({state:"attached"});
  assert.equal(await filter.inputValue(),session.id);
  assert.equal(await month.inputValue(),"2024-04");
  assert.ok(await table.getByText("23",{exact:true}).isVisible());
  assert.deepEqual(requests,["GET /api/sessions"]);
  assert.deepEqual(pageErrors,[]);
});

test("공급자 최근 호출을 새로고침할 때 이전 이름을 걷어내고 설정에 복귀하면 대기 중인 조회를 취소한다", {timeout:30_000}, async t => {
  const {page,pageErrors,list,session,button,filter} = await callHistoryFixture(t);
  const held = Promise.withResolvers();
  await page.route(list,route=>held.resolve(route));
  await page.route(list,route=>route.fulfill({body:"{broken"}),{times:1});
  await page.route(list,route=>route.fulfill({json:[session]}),{times:1});
  await button("설정").click();
  await page.getByLabel("대화 공급자").selectOption("openai");
  const shortcut = button("OpenAI 최근 호출 보기");
  await shortcut.click();
  await filter.selectOption({label:session.title});
  const detail = page.getByRole("region",{name:"호출 상세"});
  await detail.getByText(new RegExp(session.title)).waitFor();
  await button("목록 새로고침").click();
  const retry = page.getByRole("button",{name:"대화 이름 다시 불러오기",disabled:false});
  await retry.waitFor();
  assert.equal(await filter.locator("option:checked").textContent(),session.id);
  assert.doesNotMatch(await detail.innerText(),/전시 교정/);
  await retry.click();
  const pending = await held.promise;
  const aborted = page.waitForEvent("requestfailed",request=>request===pending.request());
  await button("OpenAI 설정으로 돌아가기").click();
  await aborted;
  await shortcut.waitFor();
  assert.deepEqual(pageErrors,[]);
});

test("새 호출 기록 설정을 읽지 못해도 상세와 최근 사용량을 유지하고 설정만 다시 읽는다", async t => {
  const {page,pageErrors,button,filter,session,requests} = await callHistoryFixture(t);
  const setting = "**/api/settings/call-logs";
  const responses = [
    {status:503,body:"PRIVATE_SETTINGS"},
    {json:{enabled:"false"}},
    {json:{enabled:false}},
  ];
  await page.route(setting,route=>route.fulfill(responses.shift()));
  await page.setViewportSize({width:320,height:568});
  await reachSidebar(page);
  await button("기록").click();
  await filter.selectOption(session.id);
  await button("API 사용량").click();
  await page.getByText("최근 100건의 필터별 토큰 사용량",{exact:true}).click();
  await page.getByRole("table",{name:"필터 결과 토큰 사용량"}).getByText("23",{exact:true}).waitFor();
  await button("호출 로그").click();
  const detail = page.getByRole("region",{name:"호출 상세"});
  await detail.getByText("최종 답변").click();
  const retry = page.getByRole("button",{name:"기록 설정 다시 확인",disabled:false});
  const checkbox = page.getByRole("checkbox",{name:"새 호출 기록"});
  requests.length = 0;
  for (let i=0;i<2;i++) {
    await retry.waitFor();
    assert.equal(await checkbox.count(),0);
    assert.doesNotMatch(await page.locator(".call-logs").textContent(),/PRIVATE_|호출 목록을 읽지 못했습니다/);
    assert.ok(await page.locator(".settings-detail").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await retry.press("Enter");
  }
  await checkbox.waitFor();
  assert.ok(!await checkbox.isChecked());
  assert.ok(await checkbox.evaluate(el=>el.matches(":focus")));
  assert.equal(await filter.inputValue(),session.id);
  assert.ok(await detail.getByText("교정 완료").isVisible());
  assert.deepEqual(requests,Array(2).fill("GET /api/settings/call-logs"));
  assert.deepEqual(pageErrors,[]);
});

test("새 호출 기록 변경 응답이 불확실하면 다시 쓰지 않고 실제 저장 상태부터 확인한다", async t => {
  const {page,pageErrors,button,requests} = await callHistoryFixture(t);
  const setting = "**/api/settings/call-logs";
  await button("기록").click();
  const checkbox = page.getByRole("checkbox",{name:"새 호출 기록"});
  await page.getByRole("checkbox",{name:"새 호출 기록",disabled:false,checked:true}).waitFor();
  await page.getByRole("region",{name:"호출 상세"}).waitFor();
  requests.length = 0;
  await page.route(setting,async route=>{
    const result = await route.fetch();
    assert.deepEqual(await result.json(),{enabled:false});
    await route.fulfill({json:{enabled:true}});
  },{times:1});
  await checkbox.click();
  const retry = button("기록 설정 다시 확인");
  await retry.waitFor();
  assert.ok(await retry.evaluate(el=>el.matches(":focus")));
  assert.equal(await checkbox.count(),0);
  assert.deepEqual(requests,["PUT /api/settings/call-logs"]);
  await retry.click();
  await page.getByRole("checkbox",{name:"새 호출 기록",checked:false}).waitFor();
  assert.deepEqual(requests,["PUT /api/settings/call-logs","GET /api/settings/call-logs"]);
  await checkbox.click();
  await page.getByRole("checkbox",{name:"새 호출 기록",checked:true}).waitFor();
  assert.deepEqual(requests,["PUT /api/settings/call-logs","GET /api/settings/call-logs","PUT /api/settings/call-logs"]);
  assert.deepEqual(pageErrors,[]);
});

test("새 호출 기록 변경이 지연되면 중복 저장 없이 상태를 다시 확인하고 읽던 답변을 지킨다", {timeout:30_000}, async t => {
  const {page,pageErrors,button,requests} = await callHistoryFixture(t);
  await page.clock.install();
  await button("기록").click();
  const checkbox = page.getByRole("checkbox",{name:"새 호출 기록",checked:true});
  await checkbox.waitFor();
  const detail = page.getByRole("region",{name:"호출 상세"});
  const answer = detail.getByText("최종 답변");
  await answer.waitFor();
  const held = Promise.withResolvers();
  await page.route("**/api/settings/call-logs",route=>held.resolve(route),{times:1});
  requests.length = 0;
  await checkbox.click();
  const pending = await held.promise;
  const aborted = page.waitForEvent("requestfailed",request=>request===pending.request());
  assert.ok(await checkbox.isDisabled());
  await page.keyboard.press("Space");
  await answer.click();
  await page.clock.fastForward(10_000);
  await aborted;
  const retry = button("기록 설정 다시 확인");
  await retry.waitFor();
  assert.ok(await answer.evaluate(el=>el.matches(":focus")));
  assert.deepEqual(requests,["PUT /api/settings/call-logs"]);
  await retry.click();
  await checkbox.waitFor();
  assert.ok(await detail.getByText("교정 완료").isVisible());
  assert.deepEqual(requests,["PUT /api/settings/call-logs","GET /api/settings/call-logs"]);
  assert.deepEqual(pageErrors,[]);
});

test("공급자 최근 호출은 기록 설정이 지연돼도 먼저 열리고 재시도 뒤에는 확인한 상태만 표시한다", {timeout:30_000}, async t => {
  const {page,pageErrors,button,requests} = await callHistoryFixture(t);
  await page.clock.install();
  const setting = "**/api/settings/call-logs";
  const held = Promise.withResolvers();
  await page.route(setting,route=>route.fulfill({json:{enabled:true}}));
  await page.route(setting,route=>held.resolve(route),{times:1});
  await page.route(setting,route=>route.fulfill({json:{enabled:false}}),{times:1});
  await button("설정").click();
  await page.getByLabel("대화 공급자").selectOption("openai");
  await button("OpenAI 최근 호출 보기").click();
  const off = page.getByText(/새 호출 기록이 꺼져 있습니다/);
  await off.waitFor();
  const detail = page.getByRole("region",{name:"호출 상세"});
  await detail.getByText("최종 답변").click();
  await button("목록 새로고침").click();
  const pending = await held.promise;
  await page.clock.fastForward(10_000);
  const retry = button("기록 설정 다시 확인");
  await retry.waitFor();
  assert.equal(await off.count(),0);
  await page.getByRole("button",{name:"목록 새로고침",disabled:false}).waitFor();
  assert.ok(await detail.getByText("교정 완료").isVisible());
  assert.equal(requests.filter(r=>r==="GET /api/settings/call-logs").length,2);
  const aborted = page.waitForEvent("requestfailed",request=>request===pending.request());
  await retry.click();
  await aborted;
  await retry.waitFor({state:"hidden"});
  assert.equal(await off.count(),0);
  assert.equal(await page.getByRole("checkbox",{name:"새 호출 기록"}).count(),0);
  assert.equal(requests.filter(r=>r==="GET /api/settings/call-logs").length,3);
  assert.deepEqual(pageErrors,[]);
});

test("호출 목록이 잘못돼도 선택한 호출과 펼친 답변을 유지하고 목록만 다시 읽는다", async t => {
  const {page,pageErrors,button,filter,session,rows,requests} = await callHistoryFixture(t);
  await page.setViewportSize({width:320,height:568});
  await reachSidebar(page);
  await button("기록").click();
  await filter.selectOption(session.id);
  const selected = page.getByLabel("호출 선택");
  await selected.selectOption(rows[2].id);
  const detail = page.getByRole("region",{name:"호출 상세"});
  await detail.getByText(new RegExp(rows[2].id)).waitFor();
  await detail.getByText("최종 답변").click();
  const responses = [
    {json:[rows[0],{...rows[0],model:"PRIVATE_DUPLICATE"}]},
    {json:{items:rows}},
    {body:"{PRIVATE_BROKEN"},
    {json:[rows[0],rows[2]]},
  ];
  await page.route("**/api/call-logs?usage=1",route=>route.fulfill(responses.shift()));
  await button("목록 새로고침").click();
  const retry = page.getByRole("button",{name:"호출 목록만 다시 불러오기",disabled:false});
  await retry.waitFor();
  assert.equal(await button("목록 새로고침").count(),0);
  await page.getByRole("checkbox",{name:"새 호출 기록"}).waitFor();
  requests.length = 0;
  for (let i=0;i<3;i++) {
    await retry.waitFor();
    await page.getByText(/이전 목록을 표시합니다/).waitFor();
    assert.doesNotMatch(await page.locator(".call-logs").textContent(),/PRIVATE_/);
    assert.equal(await selected.inputValue(),rows[2].id);
    assert.ok(await detail.getByText("교정 완료").isVisible());
    assert.ok(await button("필터 결과 JSON 다운로드").isDisabled());
    assert.ok(await button("로그 전체 비우기").isDisabled());
    assert.ok(await page.locator(".settings-detail").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await retry.press("Enter");
  }
  await page.getByText("2건 중 1건",{exact:true}).waitFor();
  assert.equal(await selected.inputValue(),rows[2].id);
  assert.ok(await detail.getByText("교정 완료").isVisible());
  assert.equal(await filter.inputValue(),session.id);
  assert.ok(await filter.evaluate(el=>el.matches(":focus")));
  assert.ok(await button("필터 결과 JSON 다운로드").isEnabled());
  assert.deepEqual(requests,Array(3).fill("GET /api/call-logs"));
  assert.deepEqual(pageErrors,[]);
});

test("최근 호출 목록만 재시도하면 조회 월과 필터를 복원하고 잘못된 토큰 합계를 표시하지 않는다", async t => {
  const {page,pageErrors,button,filter,session,rows,requests} = await callHistoryFixture(t);
  await button("기록").click();
  await button("API 사용량").click();
  const month = page.getByLabel("조회 월 (UTC)");
  await month.fill("2024-04");
  await page.getByText("최근 100건의 필터별 토큰 사용량",{exact:true}).click();
  await filter.selectOption(session.id);
  await button("기록 닫기").click();
  const responses = [
    {status:503,body:"PRIVATE_ERROR"},
    {json:[rows[1],{...rows[2],usage:{inputTokens:1.5}}]},
    {json:rows},
  ];
  await page.route("**/api/call-logs?usage=1",route=>route.fulfill(responses.shift()));
  const monthly = page.waitForResponse("**/api/usage/monthly?month=2024-04");
  await button("기록").click();
  assert.ok((await monthly).ok());
  const retry = page.getByRole("button",{name:"호출 목록만 다시 불러오기",disabled:false});
  await retry.waitFor();
  const table = page.getByRole("table",{name:"필터 결과 토큰 사용량"});
  requests.length = 0;
  for (let i=0;i<2;i++) {
    await retry.waitFor();
    assert.equal(await month.inputValue(),"2024-04");
    assert.equal(await table.count(),0);
    assert.equal(await page.getByText(/PRIVATE_ERROR|이전 목록을 표시합니다/).count(),0);
    await retry.click();
  }
  await table.getByText("23",{exact:true}).waitFor();
  assert.equal(await filter.inputValue(),session.id);
  assert.equal(await month.inputValue(),"2024-04");
  assert.deepEqual(requests,Array(2).fill("GET /api/call-logs"));
  assert.deepEqual(pageErrors,[]);
});

test("공급자 호출 목록이 지연되면 재시도와 설정 복귀에서 대기 요청을 각각 취소한다", {timeout:30_000}, async t => {
  const {page,pageErrors,button,requests} = await callHistoryFixture(t);
  await page.clock.install();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const path = "**/api/call-logs?usage=1";
  await page.route(path,route=>second.resolve(route),{times:1});
  await page.route(path,route=>first.resolve(route),{times:1});
  await button("설정").click();
  await page.getByLabel("대화 공급자").selectOption("openai");
  const shortcut = button("OpenAI 최근 호출 보기");
  await shortcut.click();
  const previous = await first.promise;
  await page.clock.fastForward(10_000);
  const retry = button("호출 목록만 다시 불러오기");
  await retry.waitFor();
  assert.equal(requests.filter(r=>r==="GET /api/call-logs").length,1);
  const aborted = page.waitForEvent("requestfailed",request=>request===previous.request());
  await retry.click();
  await aborted;
  const pending = await second.promise;
  const closed = page.waitForEvent("requestfailed",request=>request===pending.request());
  await button("OpenAI 설정으로 돌아가기").click();
  await closed;
  assert.equal(requests.filter(r=>r==="GET /api/call-logs").length,2);
  await shortcut.click();
  await page.getByRole("region",{name:"호출 상세"}).waitFor();
  assert.equal(await retry.count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("월간 사용량만 다시 읽으면 조회 월과 비교 항목·최근 필터를 유지하고 잘못된 집계를 숨긴다", async t => {
  const {page,pageErrors,button,filter,session,requests} = await callHistoryFixture(t);
  await page.setViewportSize({width:320,height:568});
  await reachSidebar(page);
  const row = {projectId:"a",projectName:"전시",provider:"openai",model:"교정",kind:"chat",calls:2,
    tokens:{inputTokens:{total:"9007199254740993",reports:2}}};
  await page.route("**/api/usage/monthly?month=2024-03",route=>route.fulfill({json:[row]}));
  const bad = {...row,model:"PRIVATE_MODEL"};
  const responses = [
    {status:503,body:"PRIVATE_ERROR"},
    {json:[row,bad,bad]},
    {json:[row,{...bad,tokens:{cachedInputTokens:{total:"1.5",reports:1}}}]},
    {json:[row,{...bad,tokens:{inputTokens:{total:"PRIVATE_TOTAL",reports:1}}}]},
    {json:[{...row,model:"교정 2"}]},
  ];
  await page.route("**/api/usage/monthly?month=2024-04",route=>route.fulfill(responses.shift()));
  await button("기록").click();
  await button("API 사용량").click();
  const monthly = page.getByRole("region",{name:"월간 API 사용량"});
  const month = monthly.getByLabel("조회 월 (UTC)");
  await month.fill("2024-03");
  await button("모델별").click();
  await monthly.getByRole("button",{name:/입력 토큰/}).click();
  const chart = monthly.getByRole("list",{name:"모델별 입력 토큰"});
  await chart.getByText("교정 · OpenAI").waitFor();
  await page.getByText("최근 100건의 필터별 토큰 사용량",{exact:true}).click();
  await filter.selectOption(session.id);
  const recent = page.getByRole("table",{name:"필터 결과 토큰 사용량"});
  await recent.getByText("23",{exact:true}).waitFor();
  requests.length = 0;
  await month.fill("2024-04");
  const retry = monthly.getByRole("button",{name:"월간 사용량만 다시 불러오기",disabled:false});
  for (let i=0;i<4;i++) {
    await retry.waitFor({timeout:5000});
    assert.equal(await month.inputValue(),"2024-04");
    assert.equal(await monthly.getByRole("list").count(),0);
    assert.doesNotMatch(await monthly.textContent(),/PRIVATE_|집계된 모델 API 호출이 없습니다|월간 상세 내역/);
    assert.ok(await page.locator(".settings-detail").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await retry.press("Enter");
  }
  await chart.getByText("교정 2 · OpenAI").waitFor();
  assert.equal(await chart.locator("strong").textContent(),await page.evaluate(()=>9007199254740993n.toLocaleString()));
  assert.ok(await month.evaluate(el=>el.matches(":focus")));
  assert.equal(await filter.inputValue(),session.id);
  assert.ok(await recent.getByText("23",{exact:true}).isVisible());
  assert.deepEqual(requests,Array(5).fill("GET /api/usage/monthly"));
  assert.deepEqual(pageErrors,[]);
});

test("월간 사용량 조회가 늦어지면 재시도와 조회 월 전환 시 이전 요청을 취소한다", {timeout:30_000}, async t => {
  const {page,pageErrors,button,requests} = await callHistoryFixture(t);
  await page.clock.install();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const path = "**/api/usage/monthly?month=2024-04";
  await page.route(path,route=>second.resolve(route),{times:1});
  await page.route(path,route=>first.resolve(route),{times:1});
  await button("기록").click();
  await button("API 사용량").click();
  const monthly = page.getByRole("region",{name:"월간 API 사용량"});
  const month = monthly.getByLabel("조회 월 (UTC)");
  await monthly.getByText(/집계된 모델 API 호출이 없습니다/).waitFor();
  requests.length = 0;
  await month.fill("2024-04");
  const pending = await first.promise;
  await page.clock.fastForward(10_000);
  const retry = button("월간 사용량만 다시 불러오기");
  await retry.waitFor({timeout:5000});
  assert.equal(requests.length,1);
  const aborted = page.waitForEvent("requestfailed",request=>request===pending.request());
  await retry.click();
  await aborted;
  const next = await second.promise;
  assert.ok(await retry.isDisabled());
  const cancelled = page.waitForEvent("requestfailed",request=>request===next.request());
  await month.fill("2024-05");
  await cancelled;
  await monthly.getByText(/집계된 모델 API 호출이 없습니다/).waitFor();
  assert.equal(await retry.count(),0);
  await month.fill("");
  await monthly.getByText("조회할 월을 선택하세요.").waitFor();
  assert.deepEqual(requests,Array(3).fill("GET /api/usage/monthly"));
  assert.deepEqual(pageErrors,[]);
});

test("사용량 복원은 월·비교 기준·최근 필터를 구분하고 공급자 바로가기와 사라진 항목을 처리한다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const rows = [{id:crypto.randomUUID(),session:null,model:"fixture-a",provider:"openai",kind:"chat",
    status:"completed",started:Date.now(),durationMs:1,httpStatus:200,usage:{inputTokens:10}}];
  await page.route("**/api/call-logs?usage=1",route=>route.fulfill({json:rows}));
  await page.route("**/api/usage/monthly?*",route=>route.fulfill({json:[
    {projectId:"a",projectName:"전시",provider:"openai",model:"fixture-a",kind:"chat",calls:1,tokens:{inputTokens:{total:"10",reports:1}}},
  ]}));
  const button = name=>page.getByRole("button",{name,exact:true});
  const monthly = page.getByRole("region",{name:"월간 API 사용량"});
  const month = monthly.getByLabel("조회 월 (UTC)");
  const field = name=>page.getByRole("group",{name:"호출 필터"}).getByLabel(name,{exact:true});
  const picks = {"대화":"unassigned","공급자":"openai","모델 ID":"fixture-a","호출 종류":"chat","종료 상태":"completed"};
  await button("기록").click();
  await button("API 사용량").click();
  await month.fill("2024-04");
  await button("모델별").click();
  await monthly.getByRole("button",{name:/입력 토큰/}).click();
  await page.getByText("최근 100건의 필터별 토큰 사용량",{exact:true}).click();
  for (const [name,value] of Object.entries(picks)) await field(name).selectOption(value);
  await button("호출 로그").click();
  await button("API 사용량").click();
  assert.equal(await month.inputValue(),"2024-04");
  await button("기록 닫기").click();
  await button("설정").click();
  await page.getByLabel("대화 공급자").selectOption("gemini");
  await button("Google Gemini 최근 호출 보기").click();
  await page.getByText("이 공급자의 최근 호출 기록이 없습니다.").waitFor();
  assert.ok(!await monthly.isVisible());
  await button("Google Gemini 설정으로 돌아가기").click();
  await button("설정 닫기").click();
  await page.setViewportSize({width:360,height:620});
  await reachSidebar(page);
  await button("기록").click();
  assert.equal(await month.inputValue({timeout:3000}),"2024-04");
  await monthly.getByRole("list",{name:"모델별 입력 토큰"}).waitFor({timeout:3000});
  for (const [name,value] of Object.entries(picks)) assert.equal(await field(name).inputValue({timeout:3000}),value);
  await page.keyboard.press("Escape");
  rows.length=0;
  await reachSidebar(page);
  await button("기록").click();
  assert.equal(await field("모델 ID").inputValue(),"");
  assert.equal(await field("대화").inputValue(),"");
  assert.equal(await field("공급자").inputValue(),"openai");
  await button("필터 초기화").click();
  await month.fill("");
  await button("기록 닫기").click();
  await reachSidebar(page);
  await button("기록").click();
  assert.equal(await month.inputValue(),new Date().toISOString().slice(0,7));
  assert.equal(await button("필터 초기화").count(),0);
  await page.reload();
  await reachSidebar(page);
  await button("기록").click();
  assert.equal(await button("호출 로그").getAttribute("aria-pressed"),"true");
  assert.deepEqual(pageErrors,[]);
});

test("사용량 복원은 같은 프로젝트의 다른 대화에서 이어지고 프로젝트를 바꾸면 초기화된다", async t => {
  const {page,token,base,pageErrors} = await openBrowserWorkspace(t);
  const headers = {authorization:"Bearer "+token};
  async function post(path,data) {
    const result = await page.request.post(base+"/api/"+path,{headers,data});
    assert.ok(result.ok(),path);
    return result.json();
  }
  const one = await post("projects",{name:"교정"});
  const two = await post("projects",{name:"편집"});
  const catalog = await (await page.request.get(base+"/api/projects",{headers})).json();
  for (const [project,title] of [[one,"첫 시안"],[one,"둘째 시안"],[two,"편집본"]]) {
    const sectionId = catalog.sections.find(s=>s.projectId===project.id).id;
    const chat = await post("sessions",{sectionId,provider:"mock",model:""});
    const result = await page.request.put(base+"/api/sessions/"+chat.id+"/title",
      {headers,data:{previous:chat.title,title}});
    assert.ok(result.ok());
  }
  await page.reload();
  const button = name=>page.getByRole("button",{name,exact:true});
  const month = page.getByLabel("조회 월 (UTC)");
  await button("첫 시안").click();
  await button("기록").click();
  await button("API 사용량").click();
  await month.fill("2023-10");
  await button("기록 닫기").click();
  await button("둘째 시안").click();
  await button("기록").click();
  assert.equal(await month.inputValue({timeout:3000}),"2023-10");
  await button("기록 닫기").click();
  for (const title of ["편집본","첫 시안"]) {
    await button(title).click();
    await button("기록").click();
    assert.equal(await button("호출 로그").getAttribute("aria-pressed"),"true");
    await button("API 사용량").click();
    assert.equal(await month.inputValue(),new Date().toISOString().slice(0,7));
    await button("기록 닫기").click();
  }
  assert.deepEqual(pageErrors,[]);
});

test("API 사용량에서 월간 보고 범위와 비교 막대가 상세 표에 맞고 최근 필터·빈 달과 구분된다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  const model = "long-model-".repeat(16);
  const rows = [
    {projectId:"a",projectName:"전시",provider:"openai",model,kind:"chat",calls:4,
      tokens:{inputTokens:{total:"800",reports:4},outputTokens:{total:"0",reports:1},
        totalTokens:{total:"600",reports:3},cachedInputTokens:{total:"120",reports:2}}},
    {projectId:"a",projectName:"전시",provider:"gemini",model,kind:"review",calls:1,
      tokens:{inputTokens:{total:"200",reports:1},totalTokens:{total:"300",reports:1}}},
    {projectId:"",projectName:null,provider:"custom",model:"local",kind:"chat",calls:2,tokens:{}},
  ];
  await page.route("**/api/usage/monthly?*",route=>{
    const month = new URL(route.request().url()).searchParams.get("month");
    if (month === "2000-01") return route.fulfill({json:[]});
    if (month === "2000-02") return route.fulfill({status:503,json:{}});
    if (month === "2000-03") return route.fulfill({json:rows.slice(2)});
    return route.fulfill({json:rows});
  });
  const button = name=>page.getByRole("button",{name,exact:true});
  await button("기록").click();
  await button("API 사용량").click();
  const monthly = page.getByRole("region",{name:"월간 API 사용량"});
  const month = monthly.getByLabel("조회 월 (UTC)");
  await month.waitFor();
  const metric = name=>monthly.getByRole("button",{name:new RegExp(name)});
  const chart = monthly.getByRole("list");
  const items = chart.getByRole("listitem");
  await metric("전체 토큰").waitFor({timeout:4000});
  assert.match(await metric("전체 토큰").innerText(),/900.*4 \/ 7건/s);
  assert.match(await metric("입력 토큰").innerText(),/1,000.*5 \/ 7건/s);
  assert.match(await metric("출력 토큰").innerText(),/\b0\b.*1 \/ 7건/s);
  assert.match(await items.nth(2).innerText(),/미보고/);
  const widths = await chart.locator(".usage-fill").evaluateAll(bars=>bars.map(bar=>bar.getBoundingClientRect().width));
  assert.equal(widths.length,2);
  assert.ok(widths[0]>0 && Math.abs(widths[0]-2*widths[1])<1);
  await button("프로젝트별").click();
  assert.equal(await items.count(),2);
  assert.match(await items.first().innerText(),/전시.*900.*4 \/ 5건/s);
  await metric("호출 수").click();
  assert.match(await items.first().innerText(),/전시.*5건/s);
  await button("모델별").click();
  assert.equal(await items.count(),3);
  await page.emulateMedia({colorScheme:"dark"});
  await page.setViewportSize({width:320,height:640});
  await monthly.getByText(/월간 상세 내역/).click();
  await monthly.locator("summary").filter({hasText:"OpenAI"}).click();
  await monthly.getByRole("row",{name:/^합계 600 3 \/ 4건/}).waitFor();
  await monthly.getByRole("row",{name:/^출력 0 1 \/ 4건/}).waitFor();
  await page.getByText("최근 100건의 필터별 토큰 사용량",{exact:true}).click();
  await page.getByRole("group",{name:"호출 필터"}).getByLabel("공급자").selectOption("gemini");
  assert.equal(await items.count(),3);
  assert.ok(await page.locator(".records-center .settings-layout").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await month.fill("2000-01");
  await monthly.getByText(/집계된 모델 API 호출이 없습니다/).waitFor();
  assert.equal(await items.count(),0);
  await month.fill("2000-03");
  await items.first().waitFor();
  assert.equal(await button("모델별").getAttribute("aria-pressed"),"true");
  assert.equal(await items.count(),1);
  assert.match(await items.first().innerText(),/local.*2건/s);
  await metric("전체 토큰").click();
  assert.match(await items.first().innerText(),/미보고/);
  assert.equal(await chart.locator(".usage-fill").count(),0);
  await month.fill("2000-02");
  await monthly.getByRole("alert").waitFor();
  assert.equal(await metric("전체 토큰").count(),0);
  await page.unroute("**/api/usage/monthly?*");
  await button("사용량 새로고침").click();
  await monthly.getByText(/집계된 모델 API 호출이 없습니다/).waitFor();
  assert.equal(await month.inputValue(),"2000-02");
  assert.deepEqual(pageErrors,[]);
});

test("AI 제공자는 역할에 맞는 공급자와 연결 상태를 표시하고 전환·취소·기록 복귀로 저장하거나 생성하지 않는다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const writes = [];
  page.on("request",r=>{
    if (r.method()!=="GET") writes.push([r.method(),new URL(r.url()).pathname]);
  });
  const button = name=>page.getByRole("button",{name,exact:true});
  const chat = page.getByRole("combobox",{name:"대화 공급자"});
  const settings = page.getByRole("dialog",{name:"설정",exact:true});
  const values = picker=>picker.locator("option").evaluateAll(rows=>rows.map(o=>o.value).sort());
  await button("설정").click();
  assert.ok(await chat.isVisible());
  assert.deepEqual(await values(chat),["anthropic","custom","gemini","mock","openai","openrouter"]);
  assert.equal(await button("로컬 mock 연결 설정").count(),0);
  await chat.selectOption("openai");
  const key = page.getByLabel("API 키",{exact:true});
  await key.fill("unsaved-fixture");
  await button("연결 취소").click();
  const edit = button("OpenAI 연결 설정");
  await edit.and(page.locator(":focus")).waitFor();
  await edit.click();
  assert.equal(await key.inputValue(),"");
  await key.fill("draft-for-openai");
  await chat.selectOption("custom");
  await page.getByLabel("API 기본 주소").waitFor();
  assert.equal(await key.inputValue(),"");
  await settings.getByText("주소 미등록",{exact:true}).waitFor();
  await page.route("**/api/settings/connections/gemini",async route=>{
    const response = await route.fetch();
    await route.fulfill({response,json:{...await response.json(),needsKey:true}});
  },{times:1});
  await chat.selectOption("gemini");
  await settings.getByText("키 재입력 필요",{exact:true}).waitFor();
  await page.route("**/api/settings/connections/openai",route=>route.fulfill({status:503,json:{}}),{times:1});
  await chat.selectOption("openai");
  await button("연결 설정 다시 읽기").waitFor();
  assert.equal(await settings.getByText("키 미등록",{exact:true}).count(),0);
  await button("연결 설정 다시 읽기").click();
  await settings.getByText("키 미등록",{exact:true}).waitFor();
  await page.route("**/api/settings/speech",route=>route.fulfill({status:503,json:{}}),{times:1});
  await button("음성 모델").click();
  await settings.getByText(/음성 설정을 읽지 못했습니다/).waitFor();
  await button("OpenAI 최근 호출 보기").click();
  await button("OpenAI 설정으로 돌아가기").click();
  await button("다시 읽기").click();
  await settings.getByLabel("목소리").waitFor();
  await page.setViewportSize({width:320,height:560});
  for (const [role, name] of [["대화","OpenAI"],["임베딩","Voyage AI"],["음성","OpenAI"],["이미지","OpenAI"],["영상","Google Gemini"]]) {
    await button(role+" 모델").click();
    if (role==="임베딩") {
      const picker = settings.getByRole("combobox",{name:"임베딩 공급자"});
      await picker.selectOption("voyage");
      assert.deepEqual(await values(picker),["custom","gemini","openai","openrouter","voyage"]);
    } else if (role!=="대화") {
      await settings.getByText(name,{exact:true}).waitFor();
      assert.equal(await settings.getByRole("combobox",{name:/공급자/}).count(),0);
    }
    await settings.getByText("키 미등록",{exact:true}).waitFor();
    const recent = button(name+" 최근 호출 보기");
    assert.ok(await button(name+" 연결 설정").isVisible());
    assert.ok(await settings.locator(".settings-layout").evaluate(el=>el.scrollWidth<=el.clientWidth+1),role);
    await recent.click();
    await button(name+" 설정으로 돌아가기").click();
    await recent.and(page.locator(":focus")).waitFor();
    assert.equal(await button(role+" 모델").getAttribute("aria-pressed"),"true");
  }
  await button("설정 닫기").click();
  assert.deepEqual(writes,[]);
  assert.deepEqual(pageErrors,[]);
});

test("공급자 최근 호출에서 실패 원문을 확인하고 편집 중인 설정과 대화로 돌아온다", async t => {
  let requests = 0;
  const fixture = createServer((req, res) => {
    assert.equal(req.url, "/openai/v1/models");
    requests++;
    res.writeHead(401, {"content-type":"application/json"}).end(JSON.stringify({error:{message:"fixture permission denied"}}));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => new Promise(resolve => fixture.close(resolve)));
  const {base, token, page, pageErrors} = await openBrowserWorkspace(t, fixture.address().port);
  const headers = {authorization:`Bearer ${token}`};
  const connection = `${base}/api/settings/connections/openai`;
  const view = await (await page.request.get(connection, {headers})).json();
  assert.ok((await page.request.put(connection, {headers, data:{...view, key:"fixture-original"}})).ok());
  assert.ok((await page.request.put(`${base}/api/settings/call-logs`, {headers, data:{enabled:true}})).ok());
  await page.reload();
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const message = page.getByLabel("메시지", {exact:true});
  await message.fill("돌아와서 이어 쓸 초안");
  await page.getByRole("button", {name:"설정", exact:true}).click();
  await page.getByLabel("대화 공급자").selectOption("openai");
  await page.getByText("공급자 키와 접근 권한을 확인하세요.", {exact:false}).first().waitFor();
  await page.getByText("연결 설정", {exact:true}).click();
  const keyInput = page.getByLabel("API 키", {exact:true});
  await keyInput.fill("fixture-draft");
  const shortcut = page.getByRole("button", {name:"OpenAI 최근 호출 보기"});
  assert.equal(await shortcut.innerText(), "최근 호출 보기");
  await shortcut.scrollIntoViewIfNeeded();
  const settingsLayout = page.getByRole("dialog", {name:"설정", exact:true}).locator(".settings-layout");
  const scrollBefore = await settingsLayout.evaluate(el => el.scrollTop);
  await shortcut.click();
  await page.getByRole("dialog", {name:"기록", exact:true}).waitFor();
  const picker = page.getByLabel("호출 선택");
  await picker.waitFor();
  const detail = page.getByRole("region", {name:"호출 상세"});
  await detail.getByText(/실패 · HTTP 401/).waitFor();
  await detail.getByText("응답 본문", {exact:true}).click();
  await detail.locator("pre").filter({hasText:"fixture permission denied"}).waitFor();
  await page.getByLabel("종료 상태").selectOption("failed");
  await page.getByRole("button", {name:"필터 초기화"}).click();
  assert.equal(await page.getByRole("button", {name:"로그 전체 비우기"}).count(), 0);
  await page.getByRole("button", {name:"OpenAI 설정으로 돌아가기"}).click();
  assert.equal(await keyInput.inputValue(), "fixture-draft");
  assert.ok(await shortcut.evaluate(el => el === document.activeElement));
  assert.equal(await settingsLayout.evaluate(el => el.scrollTop), scrollBefore);
  assert.equal(requests, 1);
  await page.getByLabel("대화 공급자").selectOption("gemini");
  await page.getByRole("button", {name:"Google Gemini 최근 호출 보기"}).click();
  await page.getByText("이 공급자의 최근 호출 기록이 없습니다.").waitFor();
  assert.equal(await detail.count(), 0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", {name:"Google Gemini 최근 호출 보기"}).click();
  await page.getByRole("button", {name:"호출 로그", exact:true}).click();
  await detail.getByText(/실패 · HTTP 401/).waitFor();
  assert.equal(await page.getByRole("dialog", {name:"기록", exact:true}).getByLabel("공급자", {exact:true}).inputValue(), "");
  await page.getByRole("button", {name:"Google Gemini 설정으로 돌아가기"}).click();
  await page.getByRole("button", {name:"설정 닫기"}).click();
  assert.equal(await message.inputValue(), "돌아와서 이어 쓸 초안");
  const records = page.getByRole("button", {name:"기록", exact:true});
  await records.click();
  await detail.getByText(/실패 · HTTP 401/).waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await records.evaluate(el => el === document.activeElement));
  assert.equal(await message.inputValue(), "돌아와서 이어 쓸 초안");
  assert.deepEqual(pageErrors, []);
});

test("요약 요청 중단 후 직접 작성하거나 한 번만 재요청하고 재시작 뒤 초안을 복원한다", {timeout:60_000}, async t => {
  const started = Promise.withResolvers();
  const calls = [];
  const text = "[1] 승인 결정 · 일요일 개막\n근거 · 일정.md 7줄\n남은 일 · 공지";
  const fixture = createServer(async (req,res) => {
    if (req.url.endsWith("/models")) return res.writeHead(200,{"content-type":"application/json"}).end('{"data":[{"id":"fixture-a"}]}');
    let body = "";
    req.setEncoding("utf8");
    for await (const part of req) body += part;
    calls.push(JSON.parse(body).messages);
    res.writeHead(200,{"content-type":"text/event-stream"});
    const frame = value => "data: "+JSON.stringify({choices:[{delta:{content:value}}]})+"\n\n";
    if (calls.length === 1) {
      res.write(frame("미완성 조각"));
      started.resolve();
    } else res.end(frame(text)+"data: [DONE]\n\n");
  });
  fixture.listen(0,"127.0.0.1");
  await once(fixture,"listening");
  t.after(()=>{fixture.closeAllConnections();fixture.close();});
  const {page,base,token,start,stop,pageErrors} = await openBrowserWorkspace(t,fixture.address().port,"",true);
  const folder = await mkdtemp(join(tmpdir(),"ags-retry-checkpoint-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const headers = {authorization:"Bearer "+token};
  async function api(method,path,data) {
    const response = await page.request.fetch(base+"/api/"+path,{headers,method,data});
    assert.ok(response.ok(),path+" "+response.status());
    return response.json();
  }
  const project = await api("POST","projects",{name:"일정 검토"});
  await api("PUT","projects/"+project.id+"/root",{previous:null,path:folder,writable:true});
  const sectionId = (await api("GET","projects")).sections.find(s=>s.projectId===project.id).id;
  const chat = await api("POST","sessions",{sectionId,provider:"mock",model:""});
  const path = "sessions/"+chat.id;
  const sent = await page.request.post(base+"/api/"+path+"/chat",{headers,data:{message:"일요일로 결정했습니다."}});
  assert.match(await sent.text(),/event: done/);
  await api("PATCH",path,{provider:"openai",model:"fixture-a"});
  const open = async () => {
    await page.evaluate(id=>sessionStorage.setItem("ags-session",id),chat.id);
    await page.reload();
    await openPanelPage(page,"구간 요약");
  };
  const panel = page.locator(".checkpoint-editor:visible");
  const button = name => panel.getByRole("button",{name,exact:true});
  const editor = panel.getByLabel("구간 요약 초안");
  await open();
  await panel.getByRole("button",{name:/요약 초안 만들기/}).click();
  await started.promise;
  await button("요약 요청 중단").click();
  await panel.getByText(/이미 과금됐을 수 있습니다/).waitFor();
  await page.setViewportSize({width:360,height:740});
  await button("호출 없이 직접 작성").click();
  assert.equal(await editor.inputValue(),"");
  await panel.getByText("요약에 사용한 대화").click();
  await panel.getByText("일요일로 결정했습니다.",{exact:true}).waitFor();
  await button("초안 닫기").click();
  await button("요약 다시 요청…").click();
  await panel.getByText(/추가 비용이 발생할 수 있습니다/).waitFor();
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await button("재요청 취소").click();
  assert.equal(calls.length,1);
  await button("요약 다시 요청…").click();
  await button("확인하고 다시 요청").click();
  assert.equal(await editor.inputValue(),text);
  assert.deepEqual(calls,[calls[0],calls[0]]);
  await stop();
  await start(new URL(base).port);
  await page.setViewportSize({width:1280,height:850});
  await open();
  await button("보관한 초안 열기").click();
  assert.equal(await editor.inputValue(),text);
  assert.equal((await api("GET",path+"/checkpoint")).pending,1);
  await button("승인하고 요약 저장").click();
  await panel.getByText("요약할 완료 턴이 없습니다.").waitFor();
  assert.equal(calls.length,2);
  const fresh = await api("POST","sessions",{sectionId});
  const preview = await api("POST","sessions/"+fresh.id+"/context-preview",{message:"이어서 작업"});
  assert.ok(preview.messages.some(m=>m.content.includes(text)));
  assert.doesNotMatch(JSON.stringify(preview),/미완성 조각/);
  assert.deepEqual(pageErrors,[]);
});

test("폴더 조회 답변을 보호하고 승인한 Markdown 요약을 새 대화와 원본 창에서 읽는다", {timeout:60_000}, async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(),"ags-summary-reader-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  await writeFile(join(folder,"내부용.md"),"합성 원문");
  const headers = {authorization:"Bearer "+token};
  async function api(method,path,data) {
    const response = await page.request.fetch(base+"/api/"+path,{headers,method,data});
    assert.ok(response.ok(),path+" "+response.status());
    return response.json();
  }
  const project = await api("POST","projects",{name:"전시"});
  const rootPath = "projects/"+project.id+"/root";
  const {root} = await api("PUT",rootPath,{previous:null,path:folder,writable:true});
  const sectionId = (await api("GET","projects")).sections.find(s=>s.projectId===project.id).id;
  const chat = await api("POST","sessions",{sectionId});
  const path = "sessions/"+chat.id;
  const {scope} = await api("GET",path+"/workspace-read");
  const sent = await page.request.post(base+"/api/"+path+"/chat",{headers,data:{message:"폴더 목록",workspaceScope:scope}});
  assert.match(await sent.text(),/event: done/);
  const open = async id => {
    await page.evaluate(value=>sessionStorage.setItem("ags-session",value),id);
    await page.reload();
  };
  await page.setViewportSize({width:360,height:740});
  await open(chat.id);
  await openPanelPage(page,"구간 요약");
  const panel = page.locator(".checkpoint-editor:visible");
  await panel.getByRole("button",{name:/요약 초안 만들기/}).click();
  await panel.getByLabel("구간 요약 초안").waitFor();
  const notice = panel.getByText(/폴더 조회 답변 1건/);
  await notice.waitFor();
  await panel.getByText("요약에 사용한 대화").click();
  await panel.getByText(/로컬 작업 폴더 조회 결과/).waitFor();
  assert.doesNotMatch(await panel.innerText(),/내부용\.md/);
  await api("PUT",rootPath,{previous:root,path:folder,writable:true});
  await open(chat.id);
  await openPanelPage(page,"구간 요약");
  await panel.getByText(/이전 초안을 사용할 수 없습니다/).waitFor();
  assert.doesNotMatch(await panel.innerText(),/과금/);
  await panel.getByRole("button",{name:"호출 없이 직접 작성"}).click();
  await notice.waitFor();
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const prefix = "### 개막 결정\n\n" + "검토 ".repeat(74);
  const record = prefix+"**일요일 개막으로 확정**\n\n- 근거 `일정.md`\n- "+ "가".repeat(80)
    +'\n\n<img src="/never"> [위험](javascript:alert) ![그림](/never)';
  assert.ok(prefix.length<240 && prefix.length+"**일요일 개막으로 확정**".length>240);
  await panel.getByLabel("구간 요약 초안").fill(record);
  await panel.getByRole("button",{name:"승인하고 요약 저장"}).click();
  await panel.getByText(/구간 요약을 저장했습니다/).waitFor();
  const fresh = await api("POST","sessions",{sectionId});
  await open(fresh.id);
  const welcome = page.getByRole("region",{name:"이전 작업 이어가기"});
  async function checkSummary(container) {
    const summary = container.locator(".markdown-reply");
    await summary.getByRole("heading",{name:"개막 결정"}).waitFor();
    assert.equal(await summary.locator("strong").textContent(),"일요일 개막으로 확정");
    assert.equal(await summary.locator("code").textContent(),"일정.md");
    assert.equal(await summary.locator("img,script,a").count(),0);
    assert.ok(await summary.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  await checkSummary(welcome);
  const summaryBox = welcome.locator(".approved-summary");
  assert.ok(await summaryBox.evaluate(el=>el.scrollHeight>el.clientHeight));
  await welcome.getByRole("button",{name:"요약 전체 보기"}).click();
  assert.ok(await summaryBox.evaluate(el=>el.scrollHeight<=el.clientHeight+1));
  await checkSummary(welcome);
  await welcome.getByRole("button",{name:"요약 접기"}).click();
  await welcome.getByRole("button",{name:"요약의 원본 대화 열기"}).click();
  const reader = page.getByRole("dialog",{name:"요약의 원본 대화"});
  await checkSummary(reader);
  assert.equal(await reader.locator(".reader-question pre").textContent(),"폴더 목록");
  assert.match(await reader.locator(".reader-answer pre").textContent(),/내부용\.md/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const preview = await api("POST","sessions/"+fresh.id+"/context-preview",{message:"다음"});
  assert.ok(preview.messages.some(m=>m.content.includes(record)));
  assert.deepEqual(pageErrors,[]);
});

test("반복 로그를 접고 재시작한 뒤 새 대화에서 예산 밖 승인 요약과 원문을 다시 연다", {timeout:60_000}, async t => {
  const {page, base, token, stop, start, pageErrors} = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(), "ags-log-fold-"));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const headers = {authorization:"Bearer "+token};
  async function api(method, path, data) {
    const response = await page.request.fetch(base+"/api/"+path, {headers, method, data});
    assert.ok(response.ok(), path+" "+response.status());
    return response.json();
  }
  const project = await api("POST", "projects", {name:"개막일"});
  await api("PUT", "projects/"+project.id+"/root", {previous:null, path:folder, writable:true});
  const sectionId = (await api("GET", "projects")).sections.find(s=>s.projectId===project.id).id;
  const chat = await api("POST", "sessions", {sectionId});
  const path = "sessions/"+chat.id;
  const record = "초안 · 토요일(미채택)\n승인 결정 · 일요일 개막\n근거 · 일정.md 7–8줄\n남은 일 · 공지 확인";
  const original = "개막일 검토\n"+"[INFO] 확인 대기 중\n".repeat(12)+record;
  for (const message of [original, "공지 문구 초안"]) {
    const sent = await page.request.post(base+"/api/"+path+"/chat", {headers, data:{message}});
    assert.match(await sent.text(), /event: done/);
  }
  const checkpoint = await api("POST",path+"/checkpoint",{action:"draft", provider:"mock", model:""});
  await api("POST",path+"/checkpoint",{...checkpoint, action:"save", approved:true, summary:record});
  const open = async id => {
    await page.evaluate(value => sessionStorage.setItem("ags-session",value), id);
    await page.reload();
    await page.getByRole("button",{name:"이 대화 설정", exact:true}).click();
  };
  await open(chat.id);
  const options = page.getByRole("dialog",{name:"이 대화 설정",exact:true});
  const setting = options.getByLabel("반복 로그 자동 정리");
  await setting.selectOption("1");
  await options.getByRole("button",{name:"전송 미리보기"}).click();
  await options.getByText(/반복 로그 정리 · 약/).waitFor();
  assert.equal((await api("GET",path+"/context")).logKeepTurns,undefined);
  const saved = page.waitForResponse(r=>r.url().endsWith("/context") && r.request().method()==="PUT" && r.ok());
  await options.getByRole("button",{name:"저장",exact:true}).click();
  await saved;
  await page.keyboard.press("Escape");
  await page.setViewportSize({width:360,height:740});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  await draft.fill("쓰던 공지");
  const trigger = page.getByRole("button",{name:/^이번 전송 구성.*반복 로그 20줄 접음/});
  await trigger.click();
  const dialog = page.getByRole("dialog",{name:"이번 전송 구성"});
  await dialog.getByText(/반복 로그 정리 · 약/).click();
  const read = dialog.getByRole("button",{name:"반복 로그 · 1턴 원문 열기"});
  await read.click();
  const source = page.getByRole("dialog",{name:"이전 대화 원문"});
  assert.equal(await source.locator("pre").first().textContent(),original);
  await page.keyboard.press("Escape");
  await read.and(page.locator(":focus")).waitFor();
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.keyboard.press("Escape");
  assert.equal(await draft.inputValue(),"쓰던 공지");
  await stop();
  await start(new URL(base).port);
  assert.equal((await api("GET",path+"/context")).logKeepTurns,1);
  const fresh = await api("POST","sessions",{sectionId});
  const freshPath = "sessions/"+fresh.id;
  assert.equal((await api("GET",freshPath+"/context")).logKeepTurns,undefined);
  const normal = await api("POST",freshPath+"/context-preview",{message:"다음"});
  assert.ok(normal.messages.some(m=>m.content.includes(record)));
  const omitted = await api("POST",freshPath+"/context-preview",{
    message:"다음",limits:{turns:12,inputBudget:normal.estimatedInput-1,outputBudget:null},
  });
  assert.ok(omitted.fits);
  assert.deepEqual(omitted.omittedCheckpoints,[{version:normal.checkpointSources[0].version,recentRank:1}]);
  assert.doesNotMatch(JSON.stringify(omitted),/미채택|승인 결정|일정\.md|공지 확인/);
  await open(fresh.id);
  await options.getByLabel("입력 예산 (추정 토큰)").fill("1");
  await options.getByRole("button",{name:"전송 미리보기"}).click();
  await options.getByText("예산으로 빠진 승인 요약 1건").click();
  const restore = options.getByRole("button",{name:"최근 1번째 요약과 원문 열기"});
  await restore.click();
  const reader = page.getByRole("dialog",{name:"요약의 원본 대화"});
  await reader.getByRole("heading",{name:"승인한 구간 요약"}).waitFor();
  assert.equal(await reader.locator(".markdown-reply").textContent(),record);
  assert.equal(await reader.locator(".reader-question pre").first().textContent(),original);
  await page.keyboard.press("Escape");
  await restore.and(page.locator(":focus")).waitFor();
  assert.deepEqual((await api("POST",freshPath+"/context-preview",{message:"다음"})).messages,normal.messages);
  assert.deepEqual(pageErrors,[]);
});

test("두 구간을 승인한 뒤 재시작하면 같은 섹션의 새 대화만 결정과 근거를 복원한다", { timeout: 60_000 }, async t => {
  const { page, token, base, stop, start } = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(), "ags-long-checkpoint-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const headers = { Authorization: `Bearer ${token}` };
  const post = (path, data) => page.request.post(base + path, { headers, data });
  const { id: project } = await (await post("/api/projects", { name: "장시간 작업" })).json();
  const catalog = await (await page.request.get(`${base}/api/projects`, { headers })).json();
  const sectionId = catalog.sections.find(section => section.projectId === project).id;
  assert.ok((await page.request.put(`${base}/api/projects/${project}/root`, {
    headers, data: { path: folder, previous: null, writable: true },
  })).ok());
  const { id } = await (await post("/api/sessions", { sectionId })).json();
  const proposal = "검토 중인 안: 전시를 토요일에 연다.";
  const decision = "결정: 개막은 일요일로 확정한다.";
  const followup = "미해결: 자료/일정.md에서 개막 시각을 확인한다.";
  for (let i = 1; i <= 9; i++) {
    let message = `작업 메모 ${i}`;
    if (i === 1) message = proposal;
    if (i === 9) message = `${decision}\n${followup}`;
    const response = await post(`/api/sessions/${id}/chat`, { message });
    assert.match(await response.text(), /event: done/);
  }
  await page.reload();
  const checkpoint = page.locator(".checkpoint-editor:visible");
  await page.setViewportSize({width:1440,height:900});
  const launcher = page.getByRole("button", {name:"작업 패널 구간 요약",exact:true});
  const messages = page.locator(".conversation:visible .messages");
  const before = await messages.boundingBox();
  await openPanelPage(page, "구간 요약");
  for (const [pending, batch] of [[9, 8], [1, 1]]) {
    await checkpoint.getByText(`미기록 완료 턴 ${pending}개 · 이번 초안에 오래된 순서로 ${batch}개 포함`, { exact: false }).waitFor();
    await checkpoint.getByRole("button", { name: /요약 초안 만들기/ }).click();
    await checkpoint.getByText(new RegExp(`완료 턴 ${batch}개 · AGS-기억`)).waitFor();
    assert.equal((await messages.boundingBox()).height, before.height);
    await checkpoint.getByRole("button", { name: "승인하고 요약 저장" }).click();
  }
  await checkpoint.getByText(/요약할 완료 턴이 없습니다/).waitFor();
  await page.setViewportSize({width:390,height:844});
  await page.getByRole("dialog",{name:"구간 요약",exact:true}).and(page.locator(":modal")).waitFor();
  await page.keyboard.press("Escape");
  await launcher.and(page.locator(":focus")).waitFor();
  await stop();
  await start(new URL(base).port);
  const other = await (await post(`/api/projects/${project}/sections`, { name: "별도 작업" })).json();
  for (const target of [sectionId, other.id]) {
    const fresh = await (await post("/api/sessions", { sectionId: target })).json();
    const response = await post(`/api/sessions/${fresh.id}/context-preview`, {
      message: "개막 일정과 다음 확인 사항은?", limits: { turns: 0, inputBudget: null, outputBudget: null },
    });
    assert.equal(response.status(), 200);
    const preview = await response.json();
    assert.equal(preview.includedTurns, 0);
    assert.equal(preview.memoryUse.summaries, target === sectionId ? 2 : 0);
    const messages = preview.messages.map(m => m.content);
    if (target === sectionId) {
      const memory = messages.filter((_, i) => preview.blocks[i] === "memory");
      assert.equal(memory.length, 2);
      assert.ok(memory[0].includes(proposal) && !memory[0].includes(decision));
      assert.ok(memory[1].includes(decision) && memory[1].includes(followup) && !memory[1].includes(proposal));
      await page.evaluate(session => sessionStorage.setItem("ags-session", session), fresh.id);
      await page.reload();
      await page.getByRole("button", { name: "이 대화 설정", exact: true }).click();
      await page.getByRole("button", { name: "전송 미리보기" }).click();
      await page.getByText("섹션 기억 · 최근 1번째 구간 요약", {exact: true}).click();
      const openOriginal = page.getByRole("button", {name: "원본 대화 구간 열기"});
      await openOriginal.click();
      const source = page.getByRole("dialog", { name: "요약의 원본 대화" });
      await source.getByRole("heading", {name: "대화 1", exact: true}).waitFor();
      assert.equal(await source.locator("pre").first().textContent(), `${decision}\n${followup}`);
      assert.equal(await source.getByRole("heading", {name: /^대화 \d+$/}).count(), 1);
      await page.keyboard.press("Escape");
      await source.waitFor({state: "hidden"});
      await openOriginal.and(page.locator(":focus")).waitFor();
      await page.getByRole("button", { name: "이 대화 설정 닫기", exact: true }).click();
    } else {
      assert.deepEqual(preview.checkpointSources, []);
      for (const text of [proposal, decision, followup]) assert.ok(!messages.some(m => m.includes(text)));
    }
  }
});

test("승인 요약 없이 지정한 PR 근거를 재시작 뒤 같은 섹션에서 읽고 바뀐 원문은 구분한다", async t => {
  const { page, base, token, start, stop } = await openBrowserWorkspace(t);
  const headers = {authorization:`Bearer ${token}`};
  async function post(path, data) {
    const response = await page.request.post(base + path, {headers, data});
    assert.ok(response.ok());
    return response.json();
  }
  const folder = await mkdtemp(join(tmpdir(), "ags-pr-section-"));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const file = "PR-7.md", url = "https://github.com/example/repo/pull/7#issuecomment-9";
  await writeFile(join(folder,file), `# 병합 근거\n\n[검토 댓글](${url}) · 리뷰와 CI 일치`);
  const project = await post("/api/projects", {name:"PR 검토"});
  const registered = await page.request.put(`${base}/api/projects/${project.id}/root`, {headers,data:{previous:null,path:folder,writable:false}});
  assert.ok(registered.ok());
  const section = await post(`/api/projects/${project.id}/sections`, {name:"병합 기록"});
  const other = await post(`/api/projects/${project.id}/sections`, {name:"다른 작업"});
  const chat = await post("/api/sessions", {sectionId:section.id});
  const open = async id => {
    await page.evaluate(id => sessionStorage.setItem("ags-session",id), id);
    await page.reload();
  };
  await open(chat.id);
  await openPanelPage(page,"프로젝트 파일");
  const panel = page.getByRole("dialog", {name:"프로젝트 · 파일"});
  await panel.getByRole("button", {name:file,exact:true}).click();
  await panel.getByText("섹션 현재 상태", {exact:true}).click();
  await panel.getByRole("button", {name:"현재 파일을 상태로 지정"}).click();
  await panel.getByText("섹션 현재 상태 · " + file, {exact:true}).waitFor();
  await stop(); await start(new URL(base).port);
  const next = await post("/api/sessions", {sectionId:section.id});
  await open(next.id);
  const card = page.getByRole("region", {name:"섹션 현재 상태"});
  assert.equal(await card.getByRole("link", {name:"검토 댓글"}).getAttribute("href"), url);
  await page.setViewportSize({width:1366,height:900});
  const recordFont = () => card.getByRole("link").evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
  const laptopFont = await recordFont();
  const laptopWidth = (await card.boundingBox()).width;
  await page.setViewportSize({width:2560,height:900});
  const defaultRecordWidth = (await card.boundingBox()).width;
  assert.ok(defaultRecordWidth>laptopWidth && await recordFont()>laptopFont);
  await page.getByRole("button", {name:"대화 폭 넓게 보기", exact:true}).click();
  assert.ok((await card.boundingBox()).width > defaultRecordWidth);
  assert.equal(await card.getByRole("link", {name:"검토 댓글"}).getAttribute("href"), url);
  const resume = id => page.request.get(`${base}/api/sessions/${id}/resume?include=state`, {headers});
  const elsewhere = await post("/api/sessions", {sectionId:other.id});
  assert.equal(await (await resume(elsewhere.id)).json(), null);
  assert.equal(await (await page.request.get(`${base}/api/sessions/${next.id}/resume`, {headers})).json(), null);
  await writeFile(join(folder,file), "확인 전 변경된 결론");
  await page.reload();
  await card.getByText(/지정한 버전의 파일을 확인할 수 없습니다/).waitFor();
  assert.equal(await card.getByRole("link").count(), 0);
  await page.request.put(base + "/api/settings/section-memory", {headers,data:{enabled:false}});
  assert.equal(await (await resume(next.id)).json(), null);
});

test("새 대화에서 승인 요약 뒤 완료한 일과 근거 줄을 보고 원문을 연다", { timeout: 60_000 }, async t => {
  const { page, base, token, stop, start } = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(), "ags-completion-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const headers = { authorization: `Bearer ${token}` };
  const post = (path, data) => page.request.post(base + path, { headers, data });
  const get = async path => (await page.request.get(base + path, { headers })).json();
  const { id: project } = await (await post("/api/projects", { name: "전시" })).json();
  const sectionId = (await get("/api/projects")).sections.find(s => s.projectId === project).id;
  const file = "검수.md", evidence = "2차 검수에서 색 견본을 승인했다.";
  const nextLine = "다음 전시 일정 " + "가나다라마바사".repeat(20);
  await writeFile(join(folder, file), ["검수 기록", evidence, nextLine, "", "인쇄소 전달", "문맥 범위 밖"].join("\n"));
  const registration = await page.request.put(base + `/api/projects/${project}/root`, { headers,
    data: { path: `${folder}/.`, previous: null, writable: true } });
  assert.ok(registration.ok());
  const { root } = await registration.json();
  const { id } = await (await post("/api/sessions", { sectionId })).json();
  const session = `/api/sessions/${id}`;
  const approveSummary = async (message, question = message) => {
    assert.match(await (await post(session + "/chat", { message: question })).text(), /event: done/);
    const draft = await (await post(session + "/checkpoint", { action: "draft", provider: "mock", model: "" })).json();
    assert.ok((await post(session + "/checkpoint", { ...draft, action: "save", approved: true, summary: message })).ok());
  };
  const question = "색 견본 검수가 남았다.\n" + "인쇄용색견본".repeat(30);
  await approveSummary("색 견본 검수가 남았다.", question);
  await page.evaluate(id => sessionStorage.setItem("ags-session", id), id);
  await page.reload();
  await openPanelPage(page,"프로젝트 파일");
  const panel = page.getByRole("dialog", { name: "프로젝트 · 파일" });
  await panel.getByRole("button", { name: file, exact: true }).click();
  await panel.getByRole("button", { name: "2줄 선택" }).click();
  await panel.getByRole("button", { name: "이 근거로 완료한 일 기록" }).click();
  const form = page.getByRole("dialog", { name: "완료한 일 기록", exact: true });
  await form.getByLabel("완료한 일", { exact: true }).fill("색 견본 검수 완료");
  assert.equal(await form.locator("pre").textContent(), evidence);
  await form.getByRole("button", { name: "근거와 함께 저장" }).click();
  await panel.getByText("완료한 일과 근거를 섹션에 기록했습니다.").waitFor();
  const record = await get(session + "/resume");
  assert.equal(record.completed.length, 1);
  const locator = { checkpoint: record.checkpoint.version, root, rootKey: record.source.rootKey, ...record.completed[0] };
  assert.equal((await post(session + "/resume", { ...locator, root: "다른 작업 폴더", revision: 0 })).status(), 409);
  assert.ok((await post(session + "/resume", { ...locator, revision: 0 })).ok());
  assert.equal((await get(session + "/resume")).completed.length, 1);
  const version = record.completed[0].version;
  assert.ok((await post(`/api/projects/${project}/state-source`, { section: sectionId, root, previous: null, path: file, version })).ok());
  await stop();
  await start(new URL(base).port);
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  await openSidebar(page);
  await page.getByRole("button", { name: "전시 / 일반 대화 만들기" }).click();
  const welcome = page.getByRole("region", { name: "이전 작업 이어가기" });
  await welcome.getByText("색 견본 검수 완료", { exact: true }).waitFor();
  assert.equal(await welcome.locator("blockquote").textContent(), evidence);
  const fresh = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const preview = await (await post(`/api/sessions/${fresh}/context-preview`, { message: "작업 재개" })).json();
  assert.equal(preview.includedTurns, 0);
  assert.ok(!preview.messages.some(message => message.content.includes("색 견본 검수 완료")));
  const field = page.getByRole("textbox", { name: "메시지", exact: true });
  await field.fill("다음 작품도 확인");
  const link = welcome.getByRole("button", { name: "검수.md · 2줄 원문 열기" });
  await link.click();
  const source = page.getByRole("dialog", { name: "근거 원문" });
  await source.locator("pre").waitFor();
  assert.equal(await source.locator("pre").textContent(), evidence);
  const toggle = source.getByRole("button", { name: "앞뒤 문맥 펼치기" });
  await toggle.click();
  await source.getByRole("heading", { name: "앞 문맥 · 1줄" }).waitFor();
  assert.equal(await source.locator(".reader-evidence pre").innerText(), evidence);
  assert.deepEqual(await source.locator("pre").allTextContents(), ["검수 기록", evidence, `${nextLine}\n\n인쇄소 전달`]);
  async function checkReader(dialog, width) {
    await page.setViewportSize({ width, height: 844 });
    const box = await dialog.boundingBox();
    assert.ok(width === 390 ? box.width >= 389 && box.height >= 843 : box.width >= 800);
    assert.ok(await dialog.locator(".reader-scroll").evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await dialog.locator("pre").first().evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 16));
  }
  await checkReader(source, 1280);
  await checkReader(source, 390);
  await source.getByRole("button", { name: "앞뒤 문맥 접기" }).click();
  await source.getByRole("heading", { name: "기록한 근거 · 2줄" }).waitFor();
  assert.deepEqual(await source.locator("pre").allTextContents(), [evidence]);
  await page.keyboard.press("Escape");
  await link.and(page.locator(":focus")).waitFor();
  assert.equal(await field.inputValue(), "다음 작품도 확인");
  await welcome.getByRole("button", { name: "섹션 상태 원문 열기 · 검수.md" }).click();
  await source.getByText(/다음 전시 일정/).waitFor();
  assert.equal(await source.getByRole("button", { name: "앞뒤 문맥 펼치기" }).count(), 0);
  await page.keyboard.press("Escape");
  await welcome.getByText("색 견본 검수가 남았다.", { exact: true }).waitFor();
  const openChat = welcome.getByRole("button", { name: "요약의 원본 대화 열기" });
  await openChat.click();
  const transcript = page.getByRole("dialog", { name: "요약의 원본 대화" });
  await transcript.getByRole("heading", { name: "답변", exact: true }).waitFor();
  assert.equal(await transcript.locator("pre").first().textContent(), question);
  await checkReader(transcript, 1280);
  await checkReader(transcript, 390);
  await page.keyboard.press("Escape");
  await openChat.and(page.locator(":focus")).waitFor();
  assert.equal(await field.inputValue(), "다음 작품도 확인");
  assert.ok(await link.evaluate(el => el.getBoundingClientRect().height >= 44));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const { id: other } = await (await post(`/api/projects/${project}/sections`, { name: "별도 작업" })).json();
  const otherChat = await (await post("/api/sessions", { sectionId: other })).json();
  assert.equal(await get(`/api/sessions/${otherChat.id}/resume`), null);
  assert.equal((await post(`/api/sessions/${otherChat.id}/resume/source`, locator)).status(), 409);
  assert.equal((await post(session + "/resume/source", { ...locator, start: 1, context: true })).status(), 409);
  await link.click();
  await toggle.waitFor();
  await writeFile(join(folder, file), "교체한 원문");
  await toggle.click();
  await source.getByRole("alert").filter({ hasText: "원본이 변경" }).waitFor();
  assert.equal(await source.locator("pre").count(), 0);
  await page.keyboard.press("Escape");
  await page.request.put(base + "/api/settings/section-memory", { headers, data: { enabled: false } });
  assert.equal(await get(session + "/resume"), null);
  assert.equal((await post(session + "/resume/source", locator)).status(), 409);
  await page.request.put(base + "/api/settings/section-memory", { headers, data: { enabled: true } });
  await approveSummary("검수 완료를 다음 구간에 반영했다.");
  assert.deepEqual((await get(session + "/resume")).completed, []);
  assert.equal((await post(session + "/resume", { ...locator, revision: 0 })).status(), 409);
});

test("같은 프로젝트의 최근 첨부 위치에서 최신 원문을 확인한 후 새 대화에 첨부한다", { timeout: 60_000 }, async t => {
  const { page, token, base, pageErrors } = await openBrowserWorkspace(t);
  await page.setViewportSize({ width: 900, height: 800 });
  const folder = await mkdtemp(join(tmpdir(), "ags-recent-attachment-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, "자료", "기록"), { recursive: true });
  const file = join(folder, "자료", "기록", "검토 문서.md");
  await writeFile(file, "제목\n초안 날짜\n미결정\n끝");
  await writeFile(join(folder, "자료", "기록", "일정.md"), "제목\n검토 마감일");
  const panel = page.getByRole("dialog", { name: "프로젝트 · 파일" });
  const launch = page.getByRole("button", { name: /^작업 패널 / });
  const button = name => panel.getByRole("button", { name, exact: true });
  const recent = panel.getByText("최근 첨부 위치", { exact: true });
  const location = button("자료/기록/검토 문서.md · 2–3줄");
  const start = panel.getByLabel("첨부 시작 줄"), end = panel.getByLabel("첨부 끝 줄");
  async function newChat() {
    const created = page.waitForResponse(r => r.url() === `${base}/api/sessions` && r.request().method() === "POST");
    await startSectionChat(page);
    const { id } = await (await created).json();
    await panel.waitFor({ state: "hidden" });
    await launch.click();
    return id;
  }
  const refs = async id => (await page.request.get(`${base}/api/sessions/${id}/references`, {
    headers: { Authorization: `Bearer ${token}` },
  })).json();
  await launch.click();
  await panel.getByLabel("프로젝트 이름").fill("자료 대조");
  await button("프로젝트 만들기").click();
  await panel.getByLabel("작업 폴더 절대 경로").fill(folder);
  await button("읽기 전용 연결").click();
  await button("자료/").waitFor();
  const first = await newChat();
  await recent.click();
  await panel.getByText("최근 프로젝트 활동에 첨부 기록이 없습니다.").waitFor();
  for (const name of ["자료/", "기록/", "검토 문서.md"]) await button(name).click();
  await panel.getByText(/범위 직접 입력$/).click();
  await start.fill("2");
  await end.fill("3");
  await button("현재 대화에 첨부").click();
  await panel.getByText("2–3줄을 첨부했습니다.").waitFor();
  await button("상위 폴더").click();
  await button("일정.md").click();
  await panel.getByText(/범위 직접 입력$/).click();
  await start.fill("2");
  await button("현재 대화에 첨부").click();
  await panel.getByText("2–2줄을 첨부했습니다.").waitFor();
  await writeFile(file, "제목\n승인 날짜\n완료\n끝");
  const second = await newChat();
  await page.route("**/api/projects/*/activity", route => route.fulfill({ json: [
    { id: 1, projectId: crypto.randomUUID(), time: Date.now(), path: "PRIVATE.md", action: "attach",
      start: 1, end: 2, error: null, backup: null },
  ] }), { times: 1 });
  await recent.click();
  const retryActivity = button("활동 기록 다시 불러오기");
  await retryActivity.waitFor();
  assert.doesNotMatch(await panel.textContent(), /PRIVATE/);
  await retryActivity.click();
  await location.click();
  await panel.locator("pre").filter({ hasText: "승인 날짜" }).waitFor();
  assert.deepEqual([await start.inputValue(), await end.inputValue()], ["2", "3"]);
  assert.deepEqual(await refs(second), []);
  await button("현재 대화에 첨부").click();
  await panel.getByText("2–3줄을 첨부했습니다.").waitFor();
  const [newRef] = await refs(second);
  const oldRef = (await refs(first)).find(ref => ref.path === newRef.path);
  assert.equal(oldRef.text, "초안 날짜\n미결정");
  assert.equal(newRef.text, "승인 날짜\n완료");
  assert.notEqual(oldRef.version, newRef.version);
  assert.ok(await recent.isVisible(), "파일을 연 상태에서 다음 첨부 위치를 고를 수 있어야 합니다.");
  await recent.click();
  await button("자료/기록/일정.md · 2–2줄").click();
  await panel.locator("pre").filter({ hasText: "검토 마감일" }).waitFor();
  assert.deepEqual(await refs(second), [newRef]);
  await button("현재 대화에 첨부").click();
  await panel.getByText("2–2줄을 첨부했습니다.").waitFor();
  assert.ok((await refs(second)).some(ref => ref.path === "자료/기록/일정.md" && ref.text === "검토 마감일"));

  await writeFile(file, "축약한 한 줄");
  const third = await newChat();
  await recent.click();
  await location.waitFor();
  assert.equal(await location.count(), 1);
  await location.click();
  await button("최신 파일 1줄부터 열기").click();
  await panel.locator("pre").filter({ hasText: "축약한 한 줄" }).waitFor();
  assert.deepEqual(await refs(third), []);

  await projectAction(page, "새 프로젝트");
  await panel.getByLabel("프로젝트 이름").fill("별도 검토");
  await button("프로젝트 만들기").click();
  await panel.getByLabel("작업 폴더 절대 경로").fill(folder);
  await button("읽기 전용 연결").click();
  await recent.click();
  await panel.getByText("최근 프로젝트 활동에 첨부 기록이 없습니다.").waitFor();
  assert.equal(await location.count(), 0);
  assert.deepEqual(pageErrors, []);
});

test("작업환경 조합으로 새 대화를 열고 프로젝트 범위와 보관된 지침을 확인한다", { timeout: 60_000 }, async t => {
  const { page, token, base, pageErrors } = await openBrowserWorkspace(t);
  const headers = { Authorization: `Bearer ${token}` };
  const post = (path, data) => page.request.post(base + path, { data, headers });
  const sessions = "/api/sessions";
  const favorite = { provider: "openrouter", model: "fixture/favorite" };
  assert.ok((await page.request.put(`${base}/api/settings/connections/openrouter`, {
    headers, data: { revision: 0, baseUrl: "", defaultModel: "fixture/default", key: "fixture-only" },
  })).ok());
  assert.ok((await page.request.put(`${base}/api/settings/favorites`, {
    headers, data: { ...favorite, pinned: true },
  })).ok());
  const custom = await (await post("/api/settings/presets", { name: "자료 조사", instructions: "출처 확인" })).json();
  await page.reload();
  await page.setViewportSize({ width: 900, height: 800 });
  await page.getByRole("button", { name: "첫 대화 시작" }).click();
  const picker = page.getByRole("combobox", { name: "분야 프리셋", exact: true });
  await picker.selectOption(custom.id);
  await chooseChatModel(page, favorite.provider, favorite.model);
  const openProject = page.getByRole("button", { name: /^작업 패널 / });
  const panel = page.getByRole("dialog", { name: "프로젝트 · 파일" });
  await openProject.click();
  await panel.getByLabel("프로젝트 이름").fill("기록 검토");
  await panel.getByRole("button", { name: "프로젝트 만들기" }).click();
  await projectAction(page, "작업 템플릿");
  await panel.getByText(/현재 대화 설정.*fixture\/favorite.*자료 조사/).waitFor();
  await panel.getByLabel("작업 템플릿 이름").fill("전시 자료");
  await panel.getByRole("button", { name: "현재 모델·분야 저장" }).click();
  const start = panel.getByRole("button", { name: "전시 자료 설정으로 새 대화" });
  const created = page.waitForResponse(r => r.url() === base + sessions && r.request().method() === "POST");
  await start.click();
  const response = await created;
  assert.equal(response.status(), 201);
  const chat = await response.json();
  const { projectPresetId } = response.request().postDataJSON();
  assert.equal(chat.preset, custom.id);
  assert.equal(chat.provider, favorite.provider);
  assert.equal(chat.model, favorite.model);
  await panel.waitFor({ state: "hidden" });
  await picker.selectOption("writing");
  const data = async path => (await page.request.get(base + path, { headers })).json();
  const catalog = await data("/api/projects");
  const project = catalog.projects[0].id;
  const path = `/api/projects/${project}/chat-presets`;
  assert.deepEqual(await data(path), [{ id: projectPresetId, name: "전시 자료", preset: custom.id, ...favorite }]);
  assert.deepEqual(await data(`${sessions}/${chat.id}/references`), []);
  const other = await (await post("/api/projects", { name: "별도 프로젝트" })).json();
  const otherSection = (await data("/api/projects")).sections.find(s => s.projectId === other.id);
  assert.equal((await post(sessions, { projectPresetId, sectionId: otherSection.id })).status(), 404);
  assert.equal((await post(path, { name: "전시 자료", preset: "general", provider: "mock", model: "" })).status(), 409);
  const unavailable = await (await post(path, { name: "외부 연결", preset: custom.id, provider: "openai", model: "fixture" })).json();
  assert.equal((await post(sessions, { projectPresetId: unavailable.id, sectionId: chat.sectionId })).status(), 409);
  await page.request.put(`${base}/api/settings/presets/${custom.id}/archive`, { headers, data: { archived: true } });
  assert.equal((await post(sessions, { projectPresetId, sectionId: chat.sectionId })).status(), 409);
  await page.reload();
  await openProject.click();
  await projectAction(page, "작업 템플릿");
  await panel.getByText(/분야 지침이 보관되어 있습니다/).first().waitFor();
  await panel.getByText(/공급자가 연결되어 있지 않습니다/).waitFor();
  const external = panel.getByRole("button", { name: "외부 연결 설정으로 새 대화" });
  assert.ok(await start.isDisabled());
  assert.ok(await external.isDisabled());
  assert.equal((await data(sessions)).length, 2);
  const restore = panel.getByRole("button", { name: "전시 자료의 분야 프리셋 복원" });
  const archivePath = `/api/settings/presets/${custom.id}/archive`;
  await panel.getByLabel("작업 템플릿 이름").fill("작성 중인 템플릿");
  const templateForm = panel.getByText("작업 템플릿", {exact:true});
  await templateForm.click();
  assert.equal(await panel.getByLabel("작업 템플릿 이름").isVisible(), false);
  await templateForm.click();
  assert.equal(await panel.getByLabel("작업 템플릿 이름").inputValue(), "작성 중인 템플릿");
  await page.route(base + archivePath, route => route.fulfill({ status: 503, json: { error: "unavailable" } }), { times: 1 });
  await restore.click();
  await panel.getByRole("alert").waitFor();
  assert.ok(await start.isDisabled());
  await restore.click();
  await start.and(page.locator(":focus")).waitFor();
  assert.equal(await panel.getByLabel("작업 템플릿 이름").inputValue(), "작성 중인 템플릿");
  assert.ok(await external.isDisabled());
  assert.equal((await data(sessions)).length, 2);
  await start.click();
  await panel.waitFor({ state: "hidden" });
  assert.equal(await picker.inputValue(), custom.id);
  assert.equal((await data(sessions)).length, 3);
  // The same preset also blocks a different template whose provider is still disconnected.
  assert.ok((await page.request.put(base + archivePath, { headers, data: { archived: true } })).ok());
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const menuName = "기록 검토 / 일반 대화 만들기";
  await page.getByRole("button", { name: menuName }).click();
  const menu = page.getByRole("dialog", { name: menuName });
  await menu.getByRole("button", { name: "외부 연결의 분야 프리셋 복원" }).click();
  await menu.getByText(/공급자가 연결되어 있지 않습니다/).and(page.locator(":focus")).waitFor();
  assert.ok(await menu.getByRole("button", { name: "외부 연결", exact: true }).isDisabled());
  assert.ok(await menu.getByRole("button", { name: /^전시 자료/ }).isEnabled());
  assert.equal((await data(sessions)).length, 3);
  await page.keyboard.press("Escape");
  await openProject.click();
  await projectAction(page, "작업 템플릿");
  await panel.getByText(/공급자가 연결되어 있지 않습니다/).waitFor();
  assert.ok((await page.request.put(`${base}/api/settings/connections/openai`, {
    headers, data: { revision: 0, baseUrl: "", defaultModel: "fixture", key: "fixture-only" },
  })).ok());
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await panel.getByText(/공급자가 연결되어 있지 않습니다/).waitFor({ state: "detached" });
  assert.ok(await external.isEnabled());
  await panel.getByRole("button", { name: "전시 자료 템플릿 삭제" }).click();
  await start.waitFor({ state: "detached" });
  assert.deepEqual(pageErrors, []);
});

test(
  "브라우저에서 두 세션 생성·프리셋 선택·전송·중단 후 서버 재시작으로 복원",
  { timeout: 120_000 },
  async (t) => {
    let statePayload;
    const failedQuestion = "응답 실패 후 고쳐 쓸 질문";
    const exhaustedReview = "출력 예산 소진 확인";
    const longReply = `공유할 문단\n${"검토에 보내지 않을 내용\n".repeat(700)}직접 연결 응답`;
    const fake = createServer(async (req, res) => {
      if (req.url?.startsWith("/anthropic/")) {
        assert.equal(req.headers.authorization, "Bearer anthropic-ui-fixture");
        assert.equal(req.headers["anthropic-version"], "2026-10-21");
        if (req.url === "/anthropic/v1/models") {
          res.writeHead(200, {"content-type":"application/json"}).end(JSON.stringify({data:[
            {id:"claude-fixture",display_name:"Claude Fixture"}], has_more:false}));
          return;
        }
        assert.equal(req.url, "/anthropic/v1/messages");
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        assert.equal(body.model, "claude-fixture");
        if (body.messages.at(-1)?.content === failedQuestion) {
          res.writeHead(503).end();
          return;
        }
        const review = body.system[0].text.startsWith("독립 검토자");
        if (review) {
          assert.deepEqual(body.messages, [{role:"user",content:"Claude 독립 검토 확인"}]);
          assert.equal(body.max_tokens, 4096);
        }
        const events = [{type:"message_start"}, {type:"content_block_start",index:0,content_block:{type:"text",text:""}},
          {type:"content_block_delta",index:0,delta:{type:"text_delta",text:review ? "Claude 검토 완료" : "Claude 채팅 응답"}},
          {type:"content_block_stop",index:0}, {type:"message_delta",delta:{stop_reason:"end_turn"},usage:{output_tokens:7}}, {type:"message_stop"}];
        res.writeHead(200,{"content-type":"text/event-stream"}).end(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
        return;
      }
      if (req.url?.startsWith("/gemini/")) {
        assert.equal(req.headers["x-goog-api-key"], "gemini-ui-fixture");
        assert.equal(req.headers.authorization, undefined);
        if (req.url === "/gemini/v1beta/models?pageSize=1000") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ models: [{name:"models/gemini-fixture", displayName:"Gemini Fixture", supportedGenerationMethods:["generateContent"]}]}));
          return;
        }
        assert.equal(req.url, "/gemini/v1beta/models/gemini-fixture:streamGenerateContent?alt=sse");
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const request = JSON.parse(Buffer.concat(chunks).toString());
        const review = request.systemInstruction.parts[0].text.startsWith("독립 검토자");
        if (review) {
          assert.equal(request.generationConfig.maxOutputTokens, 4096);
          if (request.contents[0].parts[0].text === exhaustedReview) {
            const frame = { candidates: [{ finishReason: "MAX_TOKENS" }], usageMetadata: { thoughtsTokenCount: 4096 } };
            res.writeHead(200, {"content-type":"text/event-stream"}).end(`data: ${JSON.stringify(frame)}\n\n`);
            return;
          }
          assert.deepEqual(request.contents, [{role:"user", parts:[{text:"선택한 문단 검토\n\n공유할 문단"}]}]);
        }
        const text = review ? "선택 문단 검토 중간까지" : "Gemini 대화 응답";
        const frame = { candidates:[{content:{role:"model", parts:[{text}]}, finishReason:review ? "MAX_TOKENS" : "STOP"}],usageMetadata:{totalTokenCount:29} };
        res.writeHead(200, {"content-type":"text/event-stream"}).end(`data: ${JSON.stringify(frame)}\n\n`);
        return;
      }
      if (req.url?.startsWith("/openai/")) {
        assert.equal(req.headers.authorization, "Bearer openai-ui-fixture");
        if (req.url === "/openai/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ object: "list", data: [{ id: "ui/openai-text", object: "model" }] }));
          return;
        }
        assert.equal(req.url, "/openai/v1/chat/completions");
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const payload = JSON.parse(Buffer.concat(chunks).toString());
        assert.equal(payload.model, "ui/openai-text");
        assert.equal(payload.stream, true);
        assert.deepEqual(payload.stream_options, {include_usage: true});
        assert.ok(!("max_tokens" in payload));
        if (payload.messages[0].content.startsWith("독립 검토자")) {
          assert.match(payload.messages[0].content, /한국어로 답하세요/);
          assert.equal(payload.max_completion_tokens, 4096);
          assert.deepEqual(payload.messages.slice(1), [{ role: "user", content: "직접 연결 검토 확인" }]);
        }
        res.writeHead(200, { "content-type": "text/event-stream", "x-request-id": "openai-local-1" });
        const content = payload.messages[0].content.startsWith("독립 검토자") ? "직접 연결 응답" : longReply;
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: {"choices":[],"usage":{"total_tokens":24}}\n\ndata: [DONE]\n\n`);
        return;
      }
      assert.equal(req.headers.authorization, "Bearer fixture-only");
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            data: [
              { id: "ui/other-model", name: "First model" },
              { id: "ui/test-model", name: "Second model", context_length: 16384 },
            ],
          }),
        );
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString());
      if (payload.messages[0]?.content.startsWith("작업기억 초안")) {
        assert.equal(payload.messages.length,2);
        const sources = JSON.parse(payload.messages[1].content);
        assert.deepEqual(sources,[{번호:1,질문:"섹션 복원 검증",답변:"복원 확인"}]);
        res.writeHead(200, {"content-type":"text/event-stream"});
        res.end('data: {"choices":[{"delta":{"content":"[1] 다음 확인은 현장 검수."}}]}\n\ndata: [DONE]\n\n');
        return;
      }
      if (payload.messages.some((m) => m.content === "섹션 복원 검증")) {
        statePayload = payload.messages;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end('data: {"choices":[{"delta":{"content":"복원 확인"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":32,"completion_tokens":8,"total_tokens":40,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":3},"completion_tokens_details":{"reasoning_tokens":2}}}\n\ndata: [DONE]\n\n');
        return;
      }
      assert.equal(payload.model, "ui/test-model");
      assert.equal(payload.max_tokens, 123);
      assert.equal(payload.messages.length, 4);
      assert.match(payload.messages[0].content, /분야 프리셋: # History\nCheck the primary source\./);
      assert.match(payload.messages[0].content, /한국어로 답하세요/);
      assert.match(payload.messages[0].content, /테스트 공용 지침\n- 실제 줄바꿈/);
      assert.deepEqual(
        payload.messages.slice(1).map((m) => m.content),
        [
          "기억 (참고 자료)\n유지할 메모",
          "오래 걸리는 요청",
          "자료 (참고 자료)\n찾아낸 자료",
        ],
      );
      assert.ok(payload.messages.slice(1).every((m) => m.role === "user"));
      assert.match(payload.messages[0].content, /테스트 공용 지침/);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"독립 세션 응답"}}]}\n\n');
      // The browser test controls when this active request is cancelled.
    });
    fake.listen(0, "127.0.0.1");
    await once(fake, "listening");
    t.after(() => {
      fake.close();
      fake.closeAllConnections();
    });
    const { dir, token, start, stop, base, context, page, pageErrors } = await openBrowserWorkspace(t, fake.address().port);
    async function checkCopy(article, expected) {
      await article.getByRole("button", {name:"답변 복사", exact:true}).click();
      await article.getByText("복사했습니다.", {exact:true}).waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
    }
    await page.getByRole("button", { name: "설정", exact: true }).click();
    await page.getByRole("button", { name: "고급 기능" }).click();
    await page.getByText(dir, { exact: true }).waitFor();
    assert.equal(await page.getByRole("region", {name:"작업실 백업과 복원"}).count(), 0);
    assert.equal(await page.getByRole("button", {name:"다른 작업실 열기"}).count(), 0);
    const exportChat = page.getByRole("button", {name:"대화 Markdown 다운로드"});
    assert.equal(await exportChat.count(), 0);
    const optionsButton = page.getByRole("button", { name: "이 대화 설정", exact: true });
    async function openExport() {
      await optionsButton.click();
      await page.getByRole("dialog", { name: "이 대화 설정", exact: true }).getByRole("button", { name: "내보내기", exact: true }).click();
    }
    async function readMarkdownDownload(button = exportChat) {
      const pending = page.waitForEvent("download");
      await button.click();
      const file = await pending;
      return { name: file.suggestedFilename(), content: await readFile(await file.path(), "utf8") };
    }
    await page.getByRole("button", {name: "모든 대화의 기본값", exact: true}).click();
    await page.getByRole("button", {name: "분야 프리셋"}).click();
    const registeredPresets = page.getByRole("region", {name: "등록된 프리셋"});
    await registeredPresets.getByText("등록된 프리셋이 없습니다.").waitFor();
    await page.getByLabel("Markdown 파일 가져오기").setInputFiles({
      name: "History EN.md", mimeType: "text/markdown", buffer: Buffer.from("# History\r\nDistinguish evidence from inference."),
    });
    const profileText = page.getByLabel("분야 지침");
    await page.waitForFunction(() => document.querySelector("dialog textarea")?.value.startsWith("# History"));
    assert.equal(await page.getByLabel("프리셋 이름").inputValue(), "History EN");
    await profileText.fill("# History\nCheck the primary source.");
    await page.getByRole("button", {name: "프리셋 등록"}).click();
    await page.getByText(/‘History EN’ 등록 완료/).waitFor();
    const savedProfile = registeredPresets.getByText("History EN", {exact: true});
    await profileText.fill("작성 중인 새 지침");
    await savedProfile.click();
    const instructions = "# History\nCheck the primary source.";
    await registeredPresets.locator("pre").waitFor();
    assert.equal(await registeredPresets.locator("pre").textContent(), instructions);
    assert.equal(await profileText.inputValue(), "작성 중인 새 지침");
    await page.getByLabel("Markdown 파일 가져오기").setInputFiles({
      name: "History EN.md", mimeType: "text/markdown", buffer: Buffer.from(instructions.replaceAll("\n", "\r\n")),
    });
    const registration = page.waitForResponse(r => r.url().endsWith("/api/settings/presets") && r.request().method() === "POST");
    await page.getByRole("button", {name: "프리셋 등록"}).click();
    const response = await registration;
    assert.equal(response.status(), 200);
    assert.equal(response.request().postDataJSON().instructions, instructions);
    assert.equal(await registeredPresets.locator("summary").count(), 1);
    await page.getByRole("button", { name: "응답 언어" }).click();
    const language = page.getByLabel("기본 응답 언어");
    await language.selectOption("ko");
    await page.getByRole("button", {name: "저장", exact: true}).click();
    await page.getByText("기본 응답 언어를 저장했습니다.").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "첫 대화 시작" }).click();
    await openExport();
    await exportChat.click();
    await page.getByText("아직 저장된 메시지가 없습니다.").waitFor();
    const rangeMode = page.getByRole("checkbox", {name:"턴 범위 선택"});
    const downloadRange = page.getByRole("button", {name:"선택 구간 Markdown 다운로드"});
    await rangeMode.check();
    await page.getByText("아직 저장된 메시지가 없습니다.").waitFor();
    assert.ok(await downloadRange.isDisabled());
    await page.keyboard.press("Escape");
    await page.getByRole("combobox", { name: "분야 프리셋", exact: true }).selectOption("coding");
    const composer = page.getByRole("textbox", {name:"메시지", exact:true});
    const followupDraft = "첫 대화의 초안\n아직 전송 전";
    await composer.fill("첫 작업");
    await page.route("**/api/sessions/*/chat", route => route.fulfill({ status: 503 }), {times:1});
    await page.getByRole("button", { name: "전송 ↑", exact: true }).click();
    await page.getByRole("alert").filter({hasText:"503"}).waitFor();
    await page.reload();
    await page.getByRole("heading", {name:"새 대화", exact:true}).waitFor();
    assert.equal(await composer.inputValue(), "첫 작업");

    const releaseSend = Promise.withResolvers();
    const createChat = page.getByRole("button", {name:"＋ 새 대화", exact:true});
    await page.route("**/api/sessions/*/chat", async route => {
      await releaseSend.promise;
      await route.continue();
    }, {times:1});
    try {
      await Promise.all([
        page.waitForRequest("**/api/sessions/*/chat"),
        page.getByRole("button", { name: "전송 ↑", exact: true }).click(),
      ]);
      await composer.fill(followupDraft);
      // The current conversation is still named "새 대화 · 응답 중".
      await createChat.waitFor();
    } finally {
      releaseSend.resolve();
    }
    await page.getByText("[mock · coding] 수신한 메시지: 첫 작업", { exact: true }).waitFor();
    await page.getByRole("heading", {name:"첫 작업", exact:true}).waitFor();
    assert.equal(await composer.inputValue(), followupDraft);
    await createChat.click();
    await page.getByRole("heading", { name: "새 대화", exact: true }).waitFor();
    assert.equal(await composer.inputValue(), "");
    const long = "다음 작업 ".repeat(150);
    await page.getByLabel("메시지").fill(long);
    await page.getByRole("button", { name: "전송 ↑", exact: true }).click();
    await page.locator(".reply").filter({ hasText: /mock/ }).waitFor();
    await page.getByRole("button", { name: "중단" }).click();
    await page.getByText("중단됨", { exact: true }).waitFor();
    const partial = await page.locator(".reply").innerText();
    assert.ok(partial.length > 0 && partial.length < long.length);
    await checkCopy(page.locator(".conversation:visible article").last(), partial);
    assert.equal(await composer.inputValue(), "");
    const editQuestion = page.getByRole("button", { name: "질문 다시 편집", exact: true });
    const appendQuestion = page.getByRole("button", { name: "초안 끝에 질문 추가", exact: true });
    await editQuestion.click();
    assert.equal(await composer.inputValue(), long.trim());
    assert.ok(await composer.evaluate(el => el === document.activeElement));
    await composer.fill("두 번째 대화의 초안");
    await appendQuestion.click();
    await appendQuestion.click();
    const recoveredDraft = `두 번째 대화의 초안\n\n${long.trim()}`;
    assert.equal(await composer.inputValue(), recoveredDraft);
    await stop();
    await start(new URL(base).port);
    await page.reload();
    await page.getByText("중단됨", { exact: true }).waitFor();
    assert.equal(await page.locator(".reply").innerText(), partial);
    assert.equal(await page.getByRole("combobox", { name: "분야 프리셋", exact: true }).inputValue(), "general");
    assert.equal(await composer.inputValue(), recoveredDraft);
    await page.getByRole("button", { name: "첫 작업", exact: true }).click();
    await page.getByText("[mock · coding] 수신한 메시지: 첫 작업", { exact: true }).waitFor();
    assert.equal(await composer.inputValue(), followupDraft);
    await composer.fill("");
    await page.reload();
    await page.getByRole("heading", {name:"첫 작업", exact:true}).waitFor();
    assert.equal(await composer.inputValue(), "");
    // A quota error should keep the latest draft editable and remove its obsolete saved copy.
    await composer.fill("교체할 초안");
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith("ags-draft:")) throw new DOMException("quota", "QuotaExceededError");
        write.call(this, key, value);
      };
    });
    await composer.fill("탭 메모리에 남은 초안");
    await page.getByRole("alert").filter({hasText:"초안을 탭에 저장하지 못했습니다"}).waitFor();
    assert.equal(await composer.inputValue(), "탭 메모리에 남은 초안");
    await page.reload();
    await page.getByRole("heading", {name:"첫 작업", exact:true}).waitFor();
    assert.equal(await composer.inputValue(), "");
    assert.equal(await page.getByRole("combobox", { name: "분야 프리셋", exact: true }).inputValue(), "coding");
    const selectProfile = page.waitForResponse(r => r.request().method() === "PATCH" && r.request().postDataJSON()?.preset?.startsWith("custom-"));
    await page.getByLabel("분야 프리셋", {exact:true}).selectOption({label:"History EN"});
    assert.equal((await selectProfile).status(), 200);
    const picker = page.getByRole("combobox", { name: "분야 프리셋", exact: true });
    const profileId = await picker.inputValue();
    const settingsButton = page.getByRole("button", { name: "설정", exact: true });
    const presetTab = page.getByRole("button", { name: "분야 프리셋" });
    await settingsButton.click();
    await page.getByRole("button", {name:"모든 대화의 기본값", exact:true}).click();
    await presetTab.click();
    await savedProfile.click();
    await registeredPresets.getByRole("button", { name: "프리셋 보관" }).click();
    const archivedName = "History EN (보관됨)";
    await registeredPresets.getByText(archivedName, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await picker.getByRole("option", { name: archivedName }).waitFor({ state: "attached" });
    assert.equal(await picker.inputValue(), profileId);
    await page.getByRole("button", { name: /^다음 작업/ }).click();
    assert.equal(await picker.inputValue(), "general");
    assert.equal(await picker.locator(`option[value="${profileId}"]`).count(), 0);
    await settingsButton.click();
    await page.getByRole("button", {name:"모든 대화의 기본값", exact:true}).click();
    await presetTab.click();
    await registeredPresets.getByText(archivedName, { exact: true }).click();
    await registeredPresets.getByRole("button", { name: "선택 목록에 복원" }).click();
    await savedProfile.waitFor();
    await page.keyboard.press("Escape");
    await picker.getByRole("option", { name: "History EN", exact: true }).waitFor({ state: "attached" });
    assert.equal(await picker.inputValue(), "general");
    await page.getByRole("button", { name: "첫 작업", exact: true }).click();
    assert.equal(await picker.inputValue(), profileId);
    await page.getByText("[mock · coding] 수신한 메시지: 첫 작업", { exact: true }).waitFor();
    assert.equal(await page.locator("article").count(), 1);
    await page.getByLabel("메시지").fill("오래 걸리는 요청");
    await page.getByRole("button", { name: "설정", exact: true }).click();
    await page.getByRole("button", {name:"모든 대화의 기본값", exact:true}).click();
    await page.getByRole("button", { name: "공용 지침" }).click();
    await page.getByText("고정 지침 미리보기", {exact: true}).click();
    await page.locator(".context-preview pre").filter({hasText: "한국어로 답하세요."}).waitFor();
    await page.locator(".context-preview pre").filter({hasText: "Check the primary source."}).waitFor();
    await page.getByLabel("모든 대화의 공용 지침").fill("테스트 공용 지침\n- 실제 줄바꿈");
    await page.getByRole("button", { name: "현재 입력 위로" }).click();
    const otherEdit = await page.request.put(`${base}/api/settings/prompt`, {
      headers: { authorization: `Bearer ${token}` },
      data: { prompt: "다른 창의 지침", previous: "" },
    });
    assert.equal(otherEdit.status(), 200);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await page.getByRole("button", { name: "최신 내용 불러오기" }).click();
    await page.getByText("다른 창의 지침", { exact: true }).waitFor();
    assert.equal(
      await page.getByLabel("모든 대화의 공용 지침").inputValue(),
      "테스트 공용 지침\n- 실제 줄바꿈",
    );
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await page.waitForFunction(
      () =>
        !document.querySelector("dialog textarea")?.disabled &&
        document.querySelector("dialog button[type=submit]")?.disabled,
    );
    await page.keyboard.press("Escape");
    await optionsButton.click();
    await page.getByLabel("최근 완료 대화 (턴)").fill("0");
    const outputLimit = page.getByLabel("최대 출력 토큰");
    await outputLimit.fill("123");
    await page.getByRole("button", { name: "내보내기", exact: true }).click();
    await page.getByRole("button", { name: "컨텍스트 제어", exact: true }).click();
    assert.equal(await outputLimit.inputValue(), "123");
    const budgetHelp = page.getByRole("dialog", { name: "예산 계산 방법" });
    const openHelp = page.getByRole("button", { name: "예산 계산 방법" });
    assert.equal(await budgetHelp.isVisible(), false);
    await openHelp.focus();
    await openHelp.press("Enter");
    await budgetHelp.getByText(/UTF-8 바이트 수/).waitFor();
    await page.keyboard.press("Escape");
    await budgetHelp.waitFor({ state: "hidden" });
    assert.ok(await openHelp.evaluate(el => document.activeElement === el));
    const previousViewport = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    await openHelp.click();
    const bounds = await budgetHelp.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 844);
    await budgetHelp.getByRole("button", { name: "예산 도움말 닫기" }).click();
    await budgetHelp.waitFor({ state: "hidden" });
    await page.setViewportSize(previousViewport);
    assert.equal(await outputLimit.inputValue(), "123");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await page.getByText("대화 메모와 직접 입력 자료", { exact: true }).click();
    await page.getByLabel("대화 메모").fill("유지할 메모");
    await page.getByLabel("직접 입력 자료", { exact: true }).fill("찾아낸 자료");
    const savedSources = page.waitForResponse(
      (r) => r.url().endsWith("/sources") && r.request().method() === "PUT" && r.status() === 200,
    );
    await page.getByRole("button", { name: "참고 자료 저장" }).click();
    await savedSources;
    await page.getByRole("button", { name: "전송 미리보기" }).click();
    await page.getByText(/포함된 대화 0턴/).waitFor();
    assert.equal(await page.getByText(/사용자 역할 메시지가 연속됩니다/).count(),0);
    const roleNote = page.locator(".context-preview details").filter({has:page.locator("summary").filter({hasText:/^현재 입력$/})})
      .getByText("바로 앞 메시지도 사용자 역할입니다.");
    assert.equal(await roleNote.isVisible(),false);
    await page.locator(".context-preview summary").filter({hasText: /^현재 입력$/}).click();
    await roleNote.waitFor();
    await page.locator("pre").filter({ hasText: "오래 걸리는 요청" }).waitFor();
    await page.getByText("블록별 입력 예산", {exact:true}).click();
    const budgetTable = page.getByRole("table", { name: "블록별 입력 예산" });
    const memoryCells = budgetTable.getByRole("row", {name:/기억/}).getByRole("cell");
    assert.deepEqual((await memoryCells.allTextContents()).slice(1), ["1", "0"]);
    await page.getByLabel("입력 예산 (추정 토큰)").fill("1");
    await page.getByRole("button", { name: "전송 미리보기" }).click();
    await page.getByText(/입력 한도 1 · 입력 초과/).waitFor();
    await page.getByText("블록별 입력 예산", {exact:true}).click();
    assert.deepEqual(await memoryCells.allTextContents(), ["0", "0", "1"]);
    const inputCells = budgetTable.getByRole("row", {name:/현재 입력/}).getByRole("cell");
    assert.deepEqual((await inputCells.allTextContents()).slice(1), ["1", "0"]);
    await page.keyboard.press("Escape");
    await settingsButton.click();
    await page.getByRole("button", {name:"AI 제공자", exact:true}).click();
    await page.getByLabel("대화 공급자").selectOption("custom");
    await page.getByLabel("API 기본 주소").fill(`http://127.0.0.1:${fake.address().port}/v1`);
    await page.getByLabel("기본 모델 ID").fill("ui/test-model");
    await page.getByLabel("API 키", { exact: true }).fill("fixture-only");
    await page.getByRole("button", { name: "연결 저장" }).click();
    await page.getByText("연결 설정을 저장했습니다.").waitFor();
    assert.equal(await page.getByLabel("API 키", { exact: true }).inputValue(), "");
    assert.equal(await page.getByLabel("모델 ID", { exact: true }).inputValue(), "ui/test-model");
    await page.getByLabel("모델 검색").fill("Second");
    await page.getByRole("button", { name: "목록 새로고침" }).click();
    await page.getByRole("button", { name: /Second model/ }).click();
    await page.getByRole("button", { name: "ui/test-model 사용 목록" }).click();
    await page.locator('.pin[aria-pressed="true"]').waitFor();
    await page.getByRole("button", { name: "설정 닫기" }).click();
    await chooseChatModel(page, "custom", "ui/test-model");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.match(await page.getByLabel("등록 모델 선택").textContent(), /ui\/test-model/);
    const quick = page.getByLabel("등록 모델 선택");
    const switchModel = async (provider, model) => {
      const patched = page.waitForResponse((r) => r.request().method() === "PATCH" && r.status() === 200);
      await chooseChatModel(page, provider, model);
      await patched;
    };
    await switchModel("mock", "");
    await quick.click();
    await page.locator('[data-model="ui/test-model"]').waitFor();
    assert.equal(await page.locator('[data-model="ui/test-model"]').count(), 1);
    await page.keyboard.press("Escape");
    await switchModel("custom", "ui/test-model");
    assert.equal(await page.getByRole("dialog").count(), 0);
    await page.getByLabel("메시지").fill("오래 걸리는 요청");
    await page.getByRole("button", { name: "전송 ↑", exact: true }).click();
    await page.getByText("독립 세션 응답", { exact: true }).waitFor();

    await page.getByRole("button", { name: "설정", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "적용", exact: true }).count(), 0);
    await page.getByRole("button", { name: "고급 기능" }).click();
    await page.getByText(dir, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await quick.isDisabled());
    await optionsButton.click();
    await page.getByRole("button", {name:"내보내기",exact:true}).click();
    const liveTranscript = await readMarkdownDownload();
    assert.match(liveTranscript.content, /오래 걸리는 요청[\s\S]*사용자 지정 API · ui\/test-model · 응답 중/);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "＋ 새 대화", exact: true }).click();
    await page.getByRole("heading", { name: "새 대화", exact: true }).waitFor();
    const editTitle = page.getByRole("menuitem", { name: "이름 변경" });
    const titleBox = page.getByRole("textbox", { name: "대화 이름", exact: true });
    await manageCurrent(page);
    await editTitle.click();
    await titleBox.fill("대조: 초안/검토?");
    await titleBox.press("Enter");
    await titleBox.waitFor({state:"hidden"});
    await page.getByRole("heading", { name: "대조: 초안/검토?", exact: true }).waitFor();
    await page.getByRole("textbox", { name: "메시지" }).fill("별도 세션");
    await page.getByRole("button", { name: "전송 ↑", exact: true }).click();
    await page.getByText("[mock] 수신한 메시지: 별도 세션", { exact: true }).waitFor();
    const sessionSearch = page.getByRole("searchbox", { name: "대화 목록 검색" });
    const sessionNav = page.getByRole("navigation", { name: "대화 목록" });
    const activeId = await page.evaluate(() => sessionStorage.getItem("ags-session"));
    const draftBox = page.getByRole("textbox", { name: "메시지", exact: true });
    await draftBox.fill("다시 돌아와서 쓸 초안");
    await openExport();
    const separateTranscript = await readMarkdownDownload();
    assert.equal(separateTranscript.name, "AGS-대조_ 초안_검토_.md");
    assert.equal(separateTranscript.content,
      "# 대조: 초안/검토?\n\n## 1. 사용자\n\n별도 세션\n\n### 답변 · 로컬 mock · 완료\n\n[mock] 수신한 메시지: 별도 세션\n");
    const startTurn = page.getByRole("combobox", {name:"시작 턴", exact:true});
    const endTurn = page.getByRole("combobox", {name:"끝 턴", exact:true});
    async function appendMockTurn(message) {
      const result = await page.request.post(`${base}/api/sessions/${activeId}/chat`, {
        headers: { authorization: `Bearer ${token}` }, data: {message},
      });
      assert.equal(result.status(), 200);
    }
    await appendMockTurn("자료 대조 결과");
    await appendMockTurn("후속 검토 사항");
    await rangeMode.check();
    await startTurn.getByRole("option", {name:"3턴 · 후속 검토 사항"}).waitFor({state:"attached"});
    assert.equal(await startTurn.inputValue(), "2");
    assert.equal(await endTurn.locator("option").count(), 1);
    const lastTurnOnly = await readMarkdownDownload(downloadRange);
    assert.match(lastTurnOnly.content, /## 3\. 사용자/);
    assert.doesNotMatch(lastTurnOnly.content, /## [12]\. 사용자/);
    await startTurn.selectOption({label:"2턴 · 자료 대조 결과"});
    await appendMockTurn("범위 밖에서 추가한 메시지");
    const rangeFile = await readMarkdownDownload(downloadRange);
    assert.equal(rangeFile.name, "AGS-대조_ 초안_검토_-2-3턴.md");
    assert.match(rangeFile.content, /## 2\. 사용자[\s\S]*자료 대조 결과[\s\S]*## 3\. 사용자[\s\S]*후속 검토 사항/);
    assert.doesNotMatch(rangeFile.content, /별도 세션|범위 밖에서 추가한 메시지|다시 돌아와서 쓸 초안/);
    await endTurn.selectOption("1");
    await startTurn.selectOption("2");
    assert.equal(await endTurn.inputValue(), "2");
    // Simulate a restored history with a different turn at the same position.
    await page.route(`${base}/api/sessions/${activeId}`, async route => {
      const response = await route.fetch();
      const data = await response.json();
      data.turns[2].id = "replacement-turn";
      await route.fulfill({ response, json: data });
    }, { times: 1 });
    await downloadRange.click();
    await page.getByText("대화 기록이 바뀌었습니다. 내보낼 구간을 다시 선택하세요.").waitFor();
    assert.ok(await downloadRange.isDisabled());
    await startTurn.selectOption({label:"4턴 · 범위 밖에서 추가한 메시지"});
    assert.match((await readMarkdownDownload(downloadRange)).content, /## 4\. 사용자/);
    await rangeMode.uncheck();
    assert.match((await readMarkdownDownload()).content, /## 4\. 사용자[\s\S]*범위 밖에서 추가한 메시지/);
    await page.keyboard.press("Escape");
    await optionsButton.and(page.locator(":focus")).waitFor();
    assert.equal(await draftBox.inputValue(), "다시 돌아와서 쓸 초안");
    const titleUrl = `${base}/api/sessions/${activeId}/title`;
    const titleHeaders = { authorization: `Bearer ${token}` };
    await manageCurrent(page);
    await editTitle.click();
    await titleBox.fill("취소할 이름");
    await titleBox.press("Escape");
    const currentManage = page.locator(".session-row:has([aria-current]) .manage-session");
    await page.waitForFunction(() => document.activeElement?.classList.contains("manage-session"));
    await currentManage.press("ArrowDown");
    await editTitle.waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("menu", {name:"대화 관리"}).waitFor({state:"hidden"});
    assert.ok(await currentManage.evaluate(button => button === document.activeElement));
    await page.getByRole("heading", { name: "대조: 초안/검토?", exact: true }).waitFor();
    await manageCurrent(page);
    await editTitle.click();
    await titleBox.fill("사료 대조");
    const setTitle = (title, previous) => page.request.put(titleUrl, { headers: titleHeaders, data: {title, previous} });
    for (const invalid of [" ", "두\n줄", "가".repeat(81)])
      assert.equal((await setTitle(invalid, "대조: 초안/검토?")).status(), 400);
    assert.ok((await setTitle("다른 창의 제목", "대조: 초안/검토?")).ok());
    await titleBox.press("Enter");
    await page.getByRole("alert").filter({ hasText: "다른 창의 제목" }).waitFor();
    assert.equal(await titleBox.inputValue(), "사료 대조");
    await titleBox.press("Enter");
    await titleBox.waitFor({state:"hidden"});
    await page.getByRole("heading", { name: "사료 대조", exact: true }).waitFor();
    assert.ok((await setTitle("사료 대조", "대조: 초안/검토?")).ok());
    const navTitles = await sessionNav.locator(".session-link").allTextContents();
    await sessionSearch.fill("사료 mock");
    await sessionNav.getByRole("button", { name: /사료 대조/ }).waitFor();
    assert.equal(await draftBox.inputValue(), "다시 돌아와서 쓸 초안");
    await sessionSearch.fill("없는 모델");
    await sessionNav.getByText("일치하는 대화가 없습니다.").waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), activeId);
    assert.equal(await draftBox.inputValue(), "다시 돌아와서 쓸 초안");
    await sessionSearch.fill("  UI/TEST-MODEL   첫 ");
    assert.equal(await sessionNav.locator(".session-link").count(), 1);
    await sessionNav.getByRole("button", { name: /첫 작업 · 응답 중.*ui\/test-model/ }).click();
    assert.equal(await sessionSearch.inputValue(), "  UI/TEST-MODEL   첫 ");
    await sessionSearch.fill("");
    assert.deepEqual(await sessionNav.locator(".session-link").allTextContents(), navTitles);
    await page.getByRole("button", { name: "중단" }).click();
    await page.getByText("중단됨", { exact: true }).waitFor();
    await page.reload();
    await page.getByLabel("등록 모델 선택").waitFor();
    await sessionNav.getByRole("button", { name: "사료 대조", exact: true }).waitFor();
    assert.match(await page.getByLabel("등록 모델 선택").textContent(), /ui\/test-model/);
    await page.getByText("독립 세션 응답", { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await openSidebar(page);
    await manageCurrent(page);
    await editTitle.click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole("button", { name: "취소", exact: true }).click();
    await page.getByRole("button", { name: "설정", exact: true }).click();
    await page.locator('.pin[aria-pressed="true"]').waitFor();
    assert.match(await page.getByRole("listitem").first().innerText(), /ui\/test-model/);
    assert.ok(await page.getByRole("dialog", { name: "설정", exact: true }).evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "설정", exact: true }).click();
    await page.getByRole("button", { name: "모든 대화의 기본값", exact: true }).click();
    await page.getByRole("button", { name: "답변 표시 규칙", exact: true }).click();
    await page.getByRole("button", { name: "규칙 추가" }).click();
    await page.getByLabel("이름", { exact: true }).fill("응답 머리말");
    await page.getByLabel("패턴", { exact: true }).fill("수신한 (메시지)");
    await page.getByLabel("치환문", { exact: true }).fill("새 $1");
    await page.getByLabel("테스트 문장").fill("수신한 메시지");
    await page
      .getByLabel("치환 결과")
      .filter({ hasText: /^새 메시지$/ })
      .waitFor();
    const savedRules = page.waitForResponse(
      (r) => r.url().endsWith("/display-rules") && r.request().method() === "PUT" && r.ok(),
    );
    await page.getByRole("button", { name: "규칙 저장" }).click();
    await savedRules;
    await page.keyboard.press("Escape");
    await closeSidebar(page);
    const original = "[mock · coding] 수신한 메시지: 첫 작업";
    const displayed = "[mock · coding] 새 메시지: 첫 작업";
    await page.getByText(displayed, { exact: true }).waitFor();
    const copyTurn = page.getByRole("article").filter({has: page.locator(".user-message").filter({hasText:/^첫 작업$/})});
    // Clipboard permission can be denied after the browser has rendered the reply.
    await page.evaluate(() => Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true, value: async () => { throw new DOMException("Denied", "NotAllowedError"); },
    }));
    await copyTurn.getByRole("button", {name:"답변 복사", exact:true}).click();
    await copyTurn.getByText(/클립보드에 복사할 수 없습니다/).waitFor();
    await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, "writeText"));
    await checkCopy(copyTurn, displayed);
    await chooseReplyAction(copyTurn,"원문 보기");
    await checkCopy(copyTurn, original);
    await page.getByText(original, { exact: true }).waitFor();
    await chooseReplyAction(copyTurn,"치환 결과 보기");
    await page.getByText(displayed, { exact: true }).waitFor();
    await openExport();
    const restoredTranscript = await readMarkdownDownload();
    assert.ok(restoredTranscript.content.includes(original));
    assert.ok(!restoredTranscript.content.includes(displayed));
    assert.ok(restoredTranscript.content.indexOf(original) < restoredTranscript.content.indexOf("오래 걸리는 요청"));
    assert.match(restoredTranscript.content, /사용자 지정 API · ui\/test-model · 중단됨\n\n독립 세션 응답/);
    await page.keyboard.press("Escape");
    await stop();
    await start(new URL(base).port);
    await page.reload();
    await page.getByText(displayed, { exact: true }).waitFor();
    const id = await page.evaluate(() => sessionStorage.getItem("ags-session"));
    const preview = await page.request.post(`${base}/api/sessions/${id}/context-preview`, {
      headers: { authorization: `Bearer ${token}` },
      data: {
        message: "원문 확인",
        limits: { turns: 1, inputBudget: null, outputBudget: null },
      },
    });
    assert.equal(preview.status(), 200);
    assert.ok((await preview.json()).messages.some((m) => m.role === "assistant" && m.content === original));
    // A worker that announces readiness but never answers exercises the deadline deterministically.
    await page.addInitScript(() => {
      window.Worker = class extends EventTarget {
        constructor() {
          super();
          setTimeout(() => this.onmessage?.({ data: { ready: true } }), 0);
        }
        postMessage() {}
        terminate() {}
      };
    });
    await page.reload();
    await page
      .getByText(/실행 시간을 초과했습니다/)
      .first()
      .waitFor();
    await page.getByText(original, { exact: true }).waitFor();
    await openSidebar(page);
    await page.getByRole("button", { name: "설정", exact: true }).click();
    await page.getByRole("button", { name: "모든 대화의 기본값", exact: true }).click();
    await page.getByRole("button", { name: "답변 표시 규칙", exact: true }).click();
    await page.getByLabel("사용", { exact: true }).uncheck();
    const disabledRule = page.waitForResponse(
      (r) => r.url().endsWith("/display-rules") && r.request().method() === "PUT" && r.ok(),
    );
    await page.getByRole("button", { name: "규칙 저장" }).click();
    await disabledRule;
    await page.keyboard.press("Escape");
    await closeSidebar(page);
    await page.getByText(original, { exact: true }).waitFor();
    const folder = await mkdtemp(join(tmpdir(), "ags-project-ui-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const notes = Array.from({ length: 82 }, (_, i) => `근거 ${i + 1}`).join("\n");
    await writeFile(join(folder, "INDEX.md"), notes);
    await writeFile(join(folder, "tags.txt"), "TokenLookup");
    const openWorkspace = () => openPanelPage(page, "프로젝트 파일");
    await openWorkspace();
    const projectName = `역사 자료 ${"긴이름".repeat(25)}`;
    await page.getByLabel("프로젝트 이름").fill(projectName);
    await page.getByRole("button", { name: "프로젝트 만들기" }).click();
    await projectAction(page, "섹션 추가");
    await page.getByLabel("섹션 이름").fill("사료 검토");
    await page.getByRole("button", { name: "섹션 만들기" }).click();
    await page.locator(".project-breadcrumb").getByText("사료 검토", {exact:true}).waitFor();
    await page.getByLabel("작업 폴더 절대 경로").fill(`  "${folder}"  `);
    await page.getByRole("button", { name: "읽기 전용 연결" }).click();
    await page.getByRole("button", { name: "INDEX.md" }).click();
    await page.getByText("1–80 / 82줄").waitFor();
    await page.getByRole("button", { name: "다음 줄" }).click();
    await page.getByText("81–82 / 82줄").waitFor();
    assert.equal(await page.locator(".file-browser pre").innerText(), "근거 81\n근거 82");
    await page.getByText("파일 내용 검색", { exact: true }).click();
    await page.getByLabel("검색 문구").fill("근거 82");
    await page.getByRole("button", { name: "검색", exact: true }).click();
    await page.getByRole("button", { name: /INDEX.md · 82줄/ }).click();
    await page.getByText("82–82 / 82줄").waitFor();
    assert.equal(await page.locator(".file-browser pre").innerText(), "근거 82");
    await writeFile(join(folder, "INDEX.md"), `추가한 첫 줄\n${notes}`);
    await page.getByText("파일 내용 검색", { exact: true }).click();
    await page.getByRole("button", { name: /INDEX.md · 82줄/ }).click();
    await page.getByText(/검색 후 원본이 변경됐습니다/).waitFor();
    await page.getByRole("button", { name: "최신 파일 1줄부터 열기" }).click();
    await page.getByText("1–80 / 83줄").waitFor();
    assert.ok((await page.locator(".file-browser pre").innerText()).startsWith("추가한 첫 줄"));
    await page.getByText("파일 내용 검색", { exact: true }).click();
    await page.getByRole("button", { name: "검색", exact: true }).click();
    await page.getByRole("button", { name: /INDEX.md · 83줄/ }).click();
    await page.getByText("83–83 / 83줄").waitFor();
    await startSectionChat(page);
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.locator(".conversation:visible header").getByText(`${projectName} / 사료 검토`, { exact: true }).waitFor();
    await page.getByLabel("메시지").fill("연표 확인");
    await page.getByRole("button", { name: "전송 ↑", exact: true }).click();
    await page.getByText("[mock] 수신한 메시지: 연표 확인", { exact: true }).waitFor();
    await openSidebar(page);
    await sessionSearch.fill("역사   사료 MOCK");
    await sessionNav.getByRole("button", { name: /연표 확인.*사료 검토.*mock/ }).waitFor();
    assert.equal(await sessionNav.locator(".session-link").count(), 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await stop();
    await start(new URL(base).port);
    await page.reload();
    await openWorkspace();
    const panel = page.getByRole("dialog", { name: "프로젝트 · 파일" });
    const crumb = panel.locator(".project-breadcrumb");
    await crumb.getByText("사료 검토", {exact:true}).waitFor();
    const selectedSectionId = await crumb.getAttribute("data-section");
    const projectId = await crumb.getAttribute("data-project");
    const sectionLabel = projectName + " / 사료 검토";
    const sectionList = page.getByRole("button", {name:sectionLabel + " 섹션 관리", exact:true});
    const sectionChats = page.getByRole("dialog", {name:sectionLabel + " 섹션 대화", exact:true});
    const projectPath = `${base}/api/projects/${projectId}`;
    const headers = { authorization: `Bearer ${token}` };
    // Resize the open mobile dialog and edit a chat draft with the desktop panel still open.
    await page.setViewportSize({ width: 1010, height: 800 });
    await page.waitForFunction(() =>
      document.querySelector("#project-workspace")?.matches("[open]:not(:modal)"),
    );
    async function assertSelectorsFit() {
      const box = await panel.boundingBox();
      const bounds = await crumb.boundingBox();
      assert.ok(box && bounds && bounds.x >= box.x && bounds.x + bounds.width <= box.x + box.width + 1);
      assert.equal(await panel.getByRole("combobox", {name:/프로젝트 선택|섹션 선택/}).count(), 0);
    }
    await assertSelectorsFit();
    const chat = page.getByLabel("메시지");
    await panel.getByRole("button", { name: "INDEX.md", exact: true }).click();
    await panel.getByText("1–80 / 83줄").waitFor();
    const sessionId = await page.evaluate(() => sessionStorage.getItem("ags-session"));
    const refPath = `${base}/api/sessions/${sessionId}/references`;
    const refs = async () => await (await page.request.get(refPath, { headers })).json();
    assert.deepEqual(await refs(), []);
    await panel.getByText(/범위 직접 입력$/).click();
    await panel.getByLabel("첨부 시작 줄").fill("2");
    await panel.getByLabel("첨부 끝 줄").fill("3");
    await panel.getByRole("button", { name: "현재 대화에 첨부" }).click();
    await panel.getByText("2–3줄을 첨부했습니다.", { exact: true }).waitFor();
    assert.deepEqual(
      (await refs()).map((r) => [r.path, r.start, r.end, r.text]),
      [["INDEX.md", 2, 3, "근거 1\n근거 2"]],
    );
    await page.getByText("첨부 자료 1개", { exact: true }).click();
    await page.locator(".attached-references pre").filter({ hasText: "근거 2" }).waitFor();
    const sourceStatus = page.locator(".attached-references:visible");
    await sourceStatus.getByRole("button", { name: "원본 확인", exact: true }).click();
    const fileBadge = sourceStatus.locator("summary").filter({ hasText: "원본 일치" });
    await fileBadge.waitFor();
    assert.equal(await sourceStatus.getByRole("button", { name: "원본 다시 확인" }).isVisible(), false);
    await fileBadge.press("Enter");
    await sourceStatus.getByText(/발췌 당시와 같은 버전/).waitFor();
    const previewRefs = async () =>
      await (
        await page.request.post(`${base}/api/sessions/${sessionId}/context-preview`, {
          headers,
          data: { message: "자료 확인", limits: { turns: 0, inputBudget: null, outputBudget: null } },
        })
      ).json();
    assert.ok(
      (await previewRefs()).messages.some((m) => m.role === "user" && m.content.endsWith("근거 1\n근거 2")),
    );
    // The file moved on after preview. A fresh attachment needs a fresh version, while the earlier snapshot stays intact.
    await writeFile(join(folder, "INDEX.md"), `변경된 줄\n${notes}`);
    await sourceStatus.getByRole("button", { name: "원본 다시 확인" }).click();
    await sourceStatus.getByText("원본 변경됨", { exact: true }).waitFor();
    await sourceStatus.getByText(/같은 줄의 내용은 발췌와 일치합니다/).waitFor();
    const fileCitation = `- ${projectName} / INDEX.md#L2-L3 (첨부 당시 버전 ${(await refs())[0].version})`;
    const copyLocation = sourceStatus.getByRole("button", { name: "첨부 위치 복사" });
    await page.evaluate(() => Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true, value: async () => { throw new DOMException("Denied", "NotAllowedError"); },
    }));
    await copyLocation.click();
    assert.equal(await sourceStatus.getByLabel("복사할 첨부 위치").inputValue(), fileCitation);
    await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, "writeText"));
    await copyLocation.click();
    await sourceStatus.getByText("복사했습니다.", {exact:true}).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fileCitation);
    assert.equal(await sourceStatus.getByLabel("복사할 첨부 위치").count(), 0);
    assert.ok((await previewRefs()).messages.some(m => m.content.endsWith("근거 1\n근거 2")));
    await openWorkspace();
    assert.equal(await panel.getByLabel("첨부 시작 줄").inputValue(), "2");
    assert.equal(await panel.getByLabel("첨부 끝 줄").inputValue(), "3");
    await panel.getByRole("button", { name: "현재 대화에 첨부" }).click();
    await panel.getByRole("button", { name: "최신 파일 다시 열기" }).waitFor();
    assert.equal((await refs()).length, 1);
    await chat.fill("옆에서 자료 확인");
    await page.getByRole("button", { name: /^전송/ }).click();
    await page.getByText("[mock] 수신한 메시지: 옆에서 자료 확인", { exact: true }).waitFor();
    assert.ok((await panel.locator("pre").innerText()).startsWith("추가한 첫 줄"));
    await chat.fill("보존할 대화 초안");
    const panelBox = await panel.boundingBox(),
      chatBox = await chat.boundingBox();
    assert.ok(panelBox && chatBox && panelBox.x >= chatBox.x + chatBox.width);
    await reachSidebar(page);
    await page
      .getByRole("navigation", { name: "대화 목록" })
      .getByRole("button", { name: "첫 작업", exact: true })
      .click();
    await page.getByText(original, { exact: true }).waitFor();
    await crumb.getByText("사료 검토", {exact:true}).waitFor();
    assert.equal(await page.getByText("첨부 자료 1개", { exact: true }).count(), 0);
    const badge = page.getByRole("button",{name:"현재 대화 첨부 바로가기",exact:true}).locator(".reference-count");
    assert.equal(await badge.count(), 0);
    await reachSidebar(page);
    await page
      .getByRole("navigation", { name: "대화 목록" })
      .getByRole("button", { name: "연표 확인", exact: true })
      .click();
    await page.getByText("첨부 자료 1개", { exact: true }).click();
    assert.equal(await badge.innerText(), "1");
    await page.getByRole("button", { name: "첨부 빼기" }).click();
    await page.getByText("첨부 자료 1개", { exact: true }).waitFor({ state: "hidden" });
    await badge.waitFor({state:"hidden"});
    assert.deepEqual(await refs(), []);
    assert.ok(!(await previewRefs()).messages.some((m) => m.content.includes("첨부 파일")));
    await openWorkspace();
    const projectActivity = panel.getByRole("button", { name: "프로젝트 활동 보기", exact: true });
    const activityRecords = page.getByRole("dialog", { name: "기록", exact: true });
    await projectActivity.click();
    await activityRecords.getByText("INDEX.md · 83–83줄", { exact: true }).waitFor();
    const history = await (await page.request.get(`${projectPath}/activity`, { headers })).json();
    assert.ok(history.some((r) => r.error === "search_result_changed"));
    assert.ok(history.some((r) => r.action === "search" && r.error === null));
    assert.ok(!JSON.stringify(history).includes("근거 82") && !JSON.stringify(history).includes(folder));
    assert.equal((await page.request.get(`${projectPath}/activity`)).status(), 401);
    await activityRecords.getByRole("button", { name: "파일로 돌아가기" }).click();
    await projectActivity.and(page.locator(":focus")).waitFor();
    await panel.getByText("파일 내용 검색", { exact: true }).click();
    await panel.getByLabel("검색 문구").fill("tokenlookup");
    const searchRequest = page.waitForRequest((r) => r.url().endsWith("/search"));
    await panel.getByRole("button", { name: "검색", exact: true }).click();
    assert.equal((await searchRequest).postDataJSON().caseSensitive, false);
    await panel.getByRole("button", { name: /tags.txt · 1줄/ }).waitFor();
    await panel.getByLabel("대소문자 구분").check();
    await panel.getByRole("button", { name: "검색", exact: true }).click();
    await panel.getByText(/일치한 줄 0개/).waitFor();
    await panel.getByRole("button", { name: panelCloseName }).click();
    assert.equal(await chat.inputValue(), "보존할 대화 초안");
    await openWorkspace();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.querySelector("#project-workspace")?.matches(":modal"));
    await assertSelectorsFit();
    // Switch to the packaged example and complete the guide → source → compare → approve loop.
    const example = await mkdtemp(join(tmpdir(), "ags-p2-demo-"));
    t.after(() => rm(example, { recursive: true, force: true }));
    await cp("examples/P2-workspace", example, { recursive: true });
    const paragraphs = Array.from({length: 120}, (_, i) => `전시 안내 ${i + 1}`);
    await writeFile(join(example, "notes", "intro.md"), paragraphs.join("\n"));
    await projectAction(page, "폴더 연결");
    await page.getByLabel("작업 폴더 절대 경로").fill(example);
    await page.getByLabel("승인형 저장 허용").check();
    await page.getByRole("button", { name: "승인형 저장으로 연결" }).click();
    await page.waitForFunction(() => document.querySelector(".file-write") !== null);
    await panel.getByRole("button", {name:"지식 안내도"}).click();
    const guidePanel = page.getByRole("dialog", {name:"지식 안내도", exact:true});
    const guide = guidePanel.getByRole("region", {name:"지식 문서"});
    await guide.getByRole("button", {name:/전시 자료 조사 방법/}).click();
    await guide.getByRole("button", {name:/전시 연표의 날짜 검토/}).click();
    await guide.getByRole("button", {name:/대조할 원본 기록/}).click();
    await guide.getByText(/3–5 \/ 5줄/).waitFor();
    assert.deepEqual(await refs(), []);
    assert.equal(await guide.getByLabel("첨부 시작 줄").inputValue(), "3");
    assert.equal(await guide.getByLabel("첨부 끝 줄").inputValue(), "4");
    await guide.getByText(/범위 직접 입력$/).click();
    await guide.getByLabel("첨부 끝 줄").fill("5");
    await guidePanel.getByRole("button", {name:"첨부 자료", exact:true}).click();
    await page.getByRole("dialog", {name:"첨부 자료",exact:true}).getByRole("button", {name:"지식 안내도"}).click();
    assert.equal(await guide.getByLabel("첨부 끝 줄").inputValue(), "5");
    assert.equal(await guide.getByRole("button", { name: "5줄 선택" }).getAttribute("aria-pressed"), "true");
    await guide.getByRole("button", { name: "3줄 선택" }).click();
    await guide.getByRole("button", { name: "4줄 선택" }).click({ modifiers: ["Shift"] });
    assert.equal(await guide.getByRole("button", { name: "5줄 선택" }).getAttribute("aria-pressed"), "false");
    assert.deepEqual(await refs(), []);
    await guidePanel.getByRole("button", {name:"프로젝트 파일"}).click();
    await projectActivity.click();
    await activityRecords.getByRole("heading", {name:"프로젝트 활동"}).waitFor();
    await page.keyboard.press("Escape");
    await projectActivity.and(page.locator(":focus")).waitFor();
    await panel.getByRole("button", {name:"지식 안내도", exact:true}).click();
    assert.equal(await guide.getByLabel("첨부 끝 줄").inputValue(), "4");
    await guide.getByRole("button", {name:"지식 발췌 추가"}).click();
    await guide.getByText("3–4줄을 첨부했습니다.").waitFor();
    assert.ok((await previewRefs()).messages.some(m => m.content.includes("notes/register.md · 3–4줄")));
    await guide.getByRole("button", {name:"이전 문서"}).click();
    await guide.getByRole("button", {name:/대조할 원본 기록/}).waitFor();
    await guide.getByRole("button", {name:"처음 안내도"}).click();
    await guide.getByRole("button", {name:/전시 자료 조사 방법/}).waitFor();
    await guidePanel.getByRole("button", {name:panelCloseName}).click();
    await page.locator(".sidebar-drawer:modal").waitFor();
    await page.getByRole("button", {name:"설정",exact:true}).click();
    await page.getByRole("button", {name:"기억·지식 검색"}).click();
    for (const label of await page.locator(".module-setting label").all()) {
      const box = await label.locator("input").boundingBox();
      const textBox = await label.locator("span").boundingBox();
      assert.ok(box && textBox && Math.abs((box.y + box.height / 2) - (textBox.y + textBox.height / 2)) <= 1);
    }
    const knowledgeToggle = page.getByLabel("외부 지식 참조");
    await page.waitForFunction(() => Array.from(document.querySelectorAll("dialog label"))
      .find(label => label.textContent.trim() === "외부 지식 참조")?.querySelector("input:checked:enabled"));
    const toggleOff = page.waitForResponse(r => r.url().endsWith("/settings/knowledge") && r.request().method() === "PUT");
    await knowledgeToggle.click();
    await toggleOff;
    assert.ok(!(await previewRefs()).messages.some(m => m.content.includes("notes/register.md")));
    assert.equal((await refs())[0].paused, true);
    await page.getByRole("button", {name:"설정 닫기"}).click();
    await closeSidebar(page);
    const attached = page.locator(".attached-references:visible");
    const openAttachments = page.getByRole("button", {name:"첨부 자료 1개", exact:true});
    await openAttachments.click();
    await attached.getByText(/참조 꺼짐/).waitFor();
    assert.equal(await attached.getByRole("button", {name:"첨부 위치 복사"}).count(), 0);
    await page.keyboard.press("Escape");
    assert.ok(await openAttachments.evaluate(el => el === document.activeElement));
    await openSidebar(page);
    await page.getByRole("button", {name:"설정",exact:true}).click();
    await page.getByRole("button", {name:"기억·지식 검색"}).click();
    const toggleOn = page.waitForResponse(r => r.url().endsWith("/settings/knowledge") && r.request().method() === "PUT");
    await page.waitForFunction(() => Array.from(document.querySelectorAll("dialog label"))
      .find(label => label.textContent.trim() === "외부 지식 참조")?.querySelector("input:not(:checked):enabled"));
    await knowledgeToggle.click();
    await toggleOn;
    assert.equal((await refs())[0].paused, false);
    await page.getByRole("button",{name:"설정 닫기"}).click();
    await closeSidebar(page);
    await openAttachments.click();
    await attached.getByText("원본 일치", { exact: true }).click();
    await attached.getByText(/발췌 당시와 같은 버전/).waitFor();
    await writeFile(join(example, "notes", "register.md"), "새 원본 기록");
    await attached.getByRole("button", {name:"원본 다시 확인"}).click();
    await attached.getByText("원본 변경됨", { exact: true }).waitFor();
    await attached.getByText(/같은 줄의 내용이 발췌와 다릅니다/).waitFor();
    await rm(join(example, "notes", "register.md"));
    await attached.getByRole("button", {name:"원본 다시 확인"}).click();
    await attached.getByText("확인 불가", { exact: true }).waitFor();
    await attached.getByText(/현재 연결 폴더에서 원본을 확인할 수 없습니다/).waitFor();
    await writeFile(join(example, "notes", "register.md"), "새 원본 기록");
    await attached.getByRole("button", {name:"첨부 위치 복사"}).click();
    await attached.getByText("복사했습니다.", {exact:true}).waitFor();
    const copiedKnowledgeLocation = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok((await previewRefs()).messages.some(m => m.content.includes("11월 4일")));
    assert.ok(!(await previewRefs()).messages.some(m => m.content.includes("새 원본 기록")));
    await page.getByRole("button", {name:panelCloseName}).click();
    await openWorkspace();
    await panel.getByRole("button", { name: "INDEX.md", exact: true }).click();
    await panel.getByRole("button", { name: "전시 안내 초안 · notes/intro.md" }).click();
    await panel.getByRole("button", { name: "파일 수정", exact: true }).click();
    await panel.getByRole("button", { name: "현재 대화의 마지막 답변 가져오기" }).click();
    await page.waitForFunction(() => document.querySelector(".file-write textarea")?.value.includes("옆에서 자료 확인"));
    const before = await readFile(join(example, "notes", "intro.md"), "utf8");
    paragraphs[2] = "개관 안내\n토요일에 문을 엽니다.";
    paragraphs[109] = "폐관 안내";
    const revised = paragraphs.join("\n");
    await panel.getByLabel("수정안", { exact: true }).fill(revised);
    await panel.getByRole("button", { name: "변경 비교" }).click();
    const diff = panel.locator(".file-diff");
    await diff.getByRole("region", {name:"원본 3줄 · 수정안 3–4줄"}).getByText(/토요일/).waitFor();
    await diff.getByText("중간 106줄 동일").waitFor();
    await diff.getByRole("region", {name:"원본 110줄 · 수정안 111줄"}).getByText(/폐관 안내/).waitFor();
    assert.ok(!(await diff.innerText()).includes("전시 안내 60"));
    assert.equal(await readFile(join(example, "notes", "intro.md"), "utf8"), before);
    await panel.getByRole("button", { name: "승인하고 저장" }).click();
    await panel.getByText("저장했습니다 · notes/intro.md", { exact: true }).waitFor();
    assert.equal(await readFile(join(example, "notes", "intro.md"), "utf8"), revised);
    await panel.getByRole("button", { name: "상위 폴더" }).click();
    await panel.getByRole("button", { name: "새 파일", exact: true }).click();
    await panel.getByLabel("새 파일 이름").fill("result.md");
    await panel.getByLabel("수정안", { exact: true }).fill("승인할 결과");
    await writeFile(join(example, "notes", "handoff.md"), "외부 편집기가 작성한 인계 문서");
    await panel.getByRole("button", { name: "폴더 목록 새로고침" }).click();
    await panel.getByRole("button", { name: "handoff.md", exact: true }).waitFor();
    await rm(join(example, "notes", "handoff.md"));
    await panel.getByRole("button", { name: "폴더 목록 새로고침" }).click();
    await panel.getByRole("button", { name: "handoff.md", exact: true }).waitFor({ state: "detached" });
    assert.equal(await panel.getByLabel("새 파일 이름").inputValue(), "result.md");
    assert.equal(await panel.getByLabel("수정안", { exact: true }).inputValue(), "승인할 결과");
    await panel.getByRole("button", { name: "변경 비교" }).click();
    await panel.getByRole("button", { name: "승인하고 저장" }).waitFor();
    const retired=page.waitForResponse(r=>r.url().endsWith("/approve") && r.request().postDataJSON().approved===false);
    await panel.getByRole("button",{name:"수정안 편집"}).click();
    const rejected=await retired;
    assert.deepEqual(await rejected.json(),{cancelled:true});
    const replay=await page.request.post(rejected.url(),{headers,data:{...rejected.request().postDataJSON(),approved:true}});
    assert.equal(replay.status(),409);
    assert.equal(await panel.getByLabel("수정안",{exact:true}).inputValue(),"승인할 결과");
    await panel.getByRole("button",{name:"변경 비교"}).click();
    await assert.rejects(readFile(join(example, "notes", "result.md")), {
      code: "ENOENT",
    });
    await panel.getByRole("button", { name: "승인하고 저장" }).click();
    await panel.getByText("저장했습니다 · notes/result.md", { exact: true }).waitFor();
    assert.equal(await readFile(join(example, "notes", "result.md"), "utf8"), "승인할 결과");
    await panel.getByRole("button", { name: "파일 수정", exact: true }).click();
    await panel.getByLabel("수정안", { exact: true }).fill("AGS에서 작성한 초안");
    await panel.getByRole("button", { name: "변경 비교" }).click();
    await panel.getByRole("button", { name: "승인하고 저장" }).waitFor();
    await writeFile(join(example, "notes", "result.md"), "외부 변경");
    await panel.getByRole("button", { name: "승인하고 저장" }).click();
    await panel.getByText(/원본 또는 폴더가 변경됐습니다/).waitFor();
    assert.equal(await readFile(join(example, "notes", "result.md"), "utf8"), "외부 변경");
    await panel.getByRole("button", { name: "최신 원본과 다시 비교" }).click();
    await panel.locator(".removed").filter({ hasText: "외부 변경" }).waitFor();
    await panel.locator(".added").filter({ hasText: "AGS에서 작성한 초안" }).waitFor();
    await panel.getByRole("button", { name: "초안을 다른 이름으로 저장" }).click();
    const copyName = panel.getByLabel("새 파일 이름");
    assert.equal(await copyName.inputValue(), "result-초안.md");
    assert.equal(await panel.getByLabel("수정안", { exact: true }).inputValue(), "AGS에서 작성한 초안");
    for (const invalid of ["result.md", "../moved.md"]) {
      await copyName.fill(invalid);
      assert.ok(await panel.getByRole("button", { name: "변경 비교" }).isDisabled());
    }
    await copyName.fill("result-초안.md");
    await panel.getByRole("button", { name: "변경 비교" }).click();
    await panel.getByText("notes/result-초안.md · 변경 미리보기").waitFor();
    const occupied = join(example, "notes", "result-초안.md");
    await assert.rejects(readFile(occupied), { code: "ENOENT" });
    await writeFile(occupied, "다른 편집기가 먼저 저장");
    await panel.getByRole("button", { name: "승인하고 저장" }).click();
    await panel.getByText(/원본 또는 폴더가 변경됐습니다/).waitFor();
    await panel.getByRole("button", { name: "수정안 편집" }).click();
    await copyName.fill("result-검토.md");
    await panel.getByRole("button", { name: "변경 비교" }).click();
    await panel.getByText("notes/result-검토.md · 변경 미리보기").waitFor();
    await panel.getByRole("button", { name: "승인하고 저장" }).click();
    await panel.getByText("저장했습니다 · notes/result-검토.md", { exact: true }).waitFor();
    assert.equal(await readFile(join(example, "notes", "result-검토.md"), "utf8"), "AGS에서 작성한 초안");
    assert.equal(await readFile(occupied, "utf8"), "다른 편집기가 먼저 저장");
    assert.equal(await readFile(join(example, "notes", "result.md"), "utf8"), "외부 변경");
    const writes = await (await page.request.get(`${projectPath}/activity`, { headers })).json();
    assert.ok(writes.some((r) => r.action === "create" && r.path === "notes/result.md" && !r.error));
    const changedFile = writes.find((r) => r.action === "write" && r.path === "notes/intro.md" && !r.error);
    assert.equal(await readFile(join(dir, "backups", changedFile.backup), "utf8"), before);
    await panel.getByRole("button", { name: "상위 폴더" }).click();
    await panel.getByRole("button", { name: "상위 폴더" }).click();
    await panel.getByRole("button", { name: "STATUS.md", exact: true }).click();
    await panel.getByText("섹션 현재 상태", { exact: true }).click();
    await panel.getByRole("button", { name: "현재 파일을 상태로 지정" }).click();
    await panel.getByText("섹션 현재 상태 · STATUS.md", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "1줄 선택", exact: true }).click();
    await panel.getByRole("button", { name: "현재 대화에 첨부" }).click();
    await panel.getByText("1–1줄을 첨부했습니다.", { exact: true }).waitFor();
    const statusFile = join(example, "STATUS.md");
    const originalStatus = await readFile(statusFile, "utf8");
    async function attachStatusRevision(text) {
      await writeFile(statusFile, text);
      await panel.getByRole("button", { name: "상위 폴더" }).click();
      await panel.getByRole("button", { name: "STATUS.md", exact: true }).click();
      await panel.getByRole("button", { name: "1줄 선택", exact: true }).click();
      await panel.getByRole("button", { name: "현재 대화에 첨부" }).click();
      await panel.getByText("1–1줄을 첨부했습니다.", { exact: true }).waitFor();
    }
    await attachStatusRevision(`${originalStatus}\n다른 줄만 변경`);
    await writeFile(statusFile, originalStatus);
    await panel.getByRole("button", {name:panelCloseName}).click();
    const checkpointUI=page.locator(".checkpoint-editor:visible");
    await openPanelPage(page, "구간 요약");
    const summaryPanel = page.getByRole("dialog",{name:"구간 요약",exact:true});
    await checkpointUI.getByText(/3,000자를 넘으면 앞뒤를 발췌/).waitFor();
    const draftResponse=page.waitForResponse(r=>r.url().endsWith("/checkpoint") && r.request().method()==="POST");
    await checkpointUI.getByRole("button",{name:/요약 초안 만들기/}).click();
    const checkpoint=await (await draftResponse).json();
    await checkpointUI.getByText("요약에 사용한 대화", { exact: true }).click();
    assert.deepEqual(await checkpointUI.locator("details p").allTextContents(),
      checkpoint.sources.flatMap(source => [source.question, source.reply]));
    const summaryBox = checkpointUI.getByLabel("구간 요약 초안");
    const summary = "[1] 결정: 연표 초안을 보존한다. 다음: 자료 대조.";
    await summaryBox.fill(summary);
    const handoffToggle = checkpointUI.getByText("외부 작업 인계", { exact: true });
    await handoffToggle.click();
    const handoffBox = checkpointUI.getByLabel("인계문 Markdown");
    const template = await handoffBox.inputValue();
    assert.ok(template.includes(summary));
    for (const heading of ["목적", "참고할 파일·줄", "결정·미해결 사항", "기대 결과"])
      assert.ok(template.includes(`## ${heading}\n`));
    const attachedSources = await refs();
    const reference = attachedSources.find(ref => ref.path === "notes/register.md");
    const statusSources = attachedSources.filter(ref => ref.path === "STATUS.md");
    assert.equal(statusSources.length, 2);
    assert.equal(statusSources[0].text, statusSources[1].text);
    await summaryPanel.getByRole("button", {name:"첨부 자료", exact:true}).click();
    for (const ref of statusSources) {
      const row = attached.getByRole("article").filter({has: page.getByText(
        `${projectName} / STATUS.md · 1–1줄 · 원본 버전 ${ref.version.slice(0, 8)}`, {exact:true})});
      await row.getByRole("button", {name:"첨부 위치 복사"}).click();
      await row.getByText("복사했습니다.", {exact:true}).waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
        `- ${projectName} / STATUS.md#L1 (첨부 당시 버전 ${ref.version})`);
    }
    await page.getByRole("dialog", {name:"첨부 자료",exact:true}).getByRole("button",{name:"구간 요약",exact:true}).click();
    assert.equal(await handoffBox.inputValue(), template);
    const location = `${projectName} / notes/register.md#L3-L4`;
    const locationButton = checkpointUI.getByRole("button", { name: location, exact: true });
    const sourceLine = `- ${location} (첨부 당시 버전 ${reference.version})`;
    assert.equal(copiedKnowledgeLocation, sourceLine);
    assert.ok(!template.includes(sourceLine));
    await locationButton.click();
    assert.equal(await handoffBox.inputValue(), template.replace("## 참고할 파일·줄\n", `## 참고할 파일·줄\n${sourceLine}\n`));
    assert.ok(await locationButton.isDisabled());
    const statusLocation = `${projectName} / STATUS.md#L1`;
    for (const ref of statusSources.toReversed()) {
      const choice = checkpointUI.getByRole("button", {name: `${statusLocation} · 원본 버전 ${ref.version.slice(0, 8)}`, exact: true});
      await choice.click();
      assert.ok(await choice.isDisabled());
    }
    const selectedLines = statusSources.toReversed().map(ref => `- ${statusLocation} (첨부 당시 버전 ${ref.version})`);
    assert.ok((await handoffBox.inputValue()).includes([sourceLine, ...selectedLines].join("\n")));
    const custom = "# 연표 검토\n\n- 목적: 자료실 이관 일자 확인\n- 결정: 연표 초안 보존\n- 기대 결과: 날짜와 근거 한 줄";
    await handoffBox.fill(custom);
    await locationButton.click();
    const handoff = `${custom}\n${sourceLine}`;
    await handoffToggle.click();
    await handoffToggle.click();
    await checkpointUI.getByRole("button", { name: "인계문 복사" }).click();
    await checkpointUI.getByText("복사했습니다.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll("\r\n", "\n")), handoff);
    const downloadHandoff = checkpointUI.getByRole("button", { name: "인계문 Markdown 다운로드", exact: true });
    assert.ok(await downloadHandoff.isVisible());
    const handoffFile = await readMarkdownDownload(downloadHandoff);
    assert.match(handoffFile.name, /^AGS-.+-인계\.md$/u);
    assert.equal(handoffFile.content, handoff);
    await handoffBox.fill("  ");
    assert.equal(await downloadHandoff.count(), 0);
    await handoffBox.fill(handoff);
    assert.equal(await summaryBox.inputValue(), summary);
    await assert.rejects(readFile(join(example,checkpoint.path)),{code:"ENOENT"});
    const resultPath = "notes/검토 결과.md";
    await writeFile(join(example, resultPath), "notes/register.md 5줄에서 11월 9일 이관을 확인했다.");
    await summaryPanel.getByRole("button",{name:"프로젝트 파일"}).click();
    const files = panel.getByRole("region", { name: "작업 파일" });
    await files.getByRole("button", { name: "notes/", exact: true }).click();
    const copyPath = files.getByRole("button", { name: "상대 경로 복사", exact: true });
    await files.getByRole("button", { name: "검토 결과.md", exact: true }).waitFor();
    assert.equal(await copyPath.count(), 0);
    await files.getByRole("button", { name: "검토 결과.md", exact: true }).click();
    await copyPath.click();
    await files.getByText("복사했습니다.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), resultPath);
    await panel.getByRole("button", { name: "구간 요약", exact:true }).click();
    assert.equal(await summaryBox.inputValue(), summary);
    const conclusion = `[외부 검토 결과](<${resultPath}>) · 11월 9일 이관으로 확정.`;
    await summaryBox.fill(`${summary}\n[외부 검토 결과](<`);
    await summaryBox.press("ControlOrMeta+End");
    await summaryBox.press("ControlOrMeta+v");
    await page.keyboard.insertText(">) · 11월 9일 이관으로 확정.");
    assert.equal(await summaryBox.inputValue(), `${summary}\n${conclusion}`);
    await checkpointUI.getByRole("button",{name:"승인하고 요약 저장"}).click();
    await checkpointUI.getByText(/구간 요약을 저장했습니다/).waitFor();
    assert.match(await readFile(join(example,checkpoint.path),"utf8"),/다음: 자료 대조/);
    await checkpointUI.getByText("요약할 완료 턴이 없습니다.").waitFor();
    assert.equal(await checkpointUI.getByRole("button",{name:/요약 초안 만들기/}).count(),0);
    await summaryPanel.getByRole("button",{name:"프로젝트 파일"}).click();
    await startSectionChat(page);
    await panel.waitFor({ state: "hidden" });
    const freshId = await page.evaluate(() => sessionStorage.getItem("ags-session"));
    assert.notEqual(freshId, sessionId);
    const freshPath = `${base}/api/sessions/${freshId}`;
    const previewState = async () => (await page.request.post(`${freshPath}/context-preview`, {
      headers, data: { message: "섹션 복원 검증", limits: { turns: 0,inputBudget:null, outputBudget:null } },
    })).json();
    const restored = await previewState();
    assert.equal(restored.includedTurns, 0);
    assert.equal(restored.memoryUse.summaries,1);
    assert.ok(restored.messages.some(m=>m.content.includes("다음: 자료 대조")));
    assert.ok(restored.messages.some(m => m.content.includes(conclusion)));
    assert.ok(restored.messages.some((m,i) => restored.blocks[i] === "memory" && m.content.includes("발굴 조사 연표")));
    // Linking an existing session should assemble the same section memory as starting one there.
    const unassigned = await (await page.request.post(`${base}/api/sessions`, {headers, data:{provider:"mock",model:""}})).json();
    const linkPath = `${base}/api/sessions/${unassigned.id}`;
    const previewLink = async () => (await page.request.post(`${linkPath}/context-preview`, {
      headers, data: {message:"섹션 복원 검증", limits:{turns:0,inputBudget:null,outputBudget:null}},
    })).json();
    assert.equal((await previewLink()).memoryUse.state, false);
    const target = (await (await page.request.get(freshPath, {headers})).json()).session.sectionId;
    assert.ok((await page.request.put(`${linkPath}/section`, {headers, data:{sectionId:target}})).ok());
    const linkedPreview = await previewLink();
    assert.deepEqual(linkedPreview.memoryUse, restored.memoryUse);
    assert.ok(linkedPreview.messages.some(m => m.content.includes("발굴 조사 연표")));
    const unlink = { sectionId:null, previousSectionId:target, sectionRevision:1 };
    assert.ok((await page.request.put(`${linkPath}/section`, {headers, data:unlink})).ok());
    assert.equal((await page.request.put(`${linkPath}/section`, {headers, data:{sectionId:target}})).status(), 409);
    const detachedPreview = await previewLink();
    assert.equal(detachedPreview.memoryUse.state, false);
    assert.equal(detachedPreview.memoryUse.summaries, 0);
    assert.deepEqual((await previewState()).memoryUse, restored.memoryUse);
    const connectionPath = `${base}/api/settings/connections/custom`;
    const connection = await (await page.request.get(connectionPath, { headers })).json();
    assert.equal(connection.defaultModel, "ui/test-model");
    assert.equal(connection.hasKey, process.platform === "win32");
    if (!connection.hasKey) {
      const restored = await page.request.put(connectionPath, {
        headers, data: { revision: connection.revision, baseUrl: connection.baseUrl,
          defaultModel: connection.defaultModel, key: "fixture-only" },
      });
      assert.equal(restored.status(), 200);
    }
    assert.equal((await page.request.patch(freshPath, {headers, data:{provider:"custom",model:"ui/test-model"}})).status(),200);
    assert.equal((await page.request.post(`${freshPath}/chat`,{headers,data:{message:"섹션 복원 검증"}})).status(),200);
    assert.deepEqual(statePayload, restored.messages);
    assert.ok((await page.request.patch(freshPath, { headers, data: { provider: "custom", model: "ui/other-model" } })).ok());
    const generated=await page.request.post(`${freshPath}/checkpoint`,{headers,data:{action:"draft",provider:"custom",model:"ui/other-model"}});
    assert.equal(generated.status(),200);
    assert.match((await generated.json()).summary,/현장 검수/);
    assert.ok((await page.request.patch(freshPath, { headers, data: { provider: "custom", model: "ui/test-model" } })).ok());
    await openSidebar(page);
    await page.getByRole("button", {name:"설정", exact:true}).click();
    await page.getByRole("button", {name:"기능·확장", exact:true}).click();
    await page.getByRole("group", {name:"기능·확장 항목"}).getByRole("button", {name:"독립 검토", exact:true}).click();
    const collab = page.getByLabel("독립 검토 요청 허용");
    const allowReview = page.waitForResponse(r=>r.url().endsWith("/settings/collaboration") && r.request().method()==="PUT");
    await collab.click();
    assert.equal((await allowReview).status(),200);
    await page.getByRole("button", {name:"기억·지식 검색"}).click();
    const updateToggle=page.getByLabel("구간 요약 작성");
    const updateResponse=page.waitForResponse(r=>r.url().endsWith("/settings/memory-update") && r.request().method()==="PUT");
    await updateToggle.click();
    assert.equal((await updateResponse).status(),200);
    const disabled=await page.request.post(`${freshPath}/checkpoint`,{headers,data:{action:"draft",provider:"custom",model:"ui/test-model"}});
    assert.equal(disabled.status(),403);
    assert.equal((await previewState()).memoryUse.summaries,1);
    const toggle = page.getByLabel("섹션 기억 참조");
    const flip = async () => {
      const changed = page.waitForResponse(r => r.url().endsWith("/settings/section-memory") && r.request().method()==="PUT");
      await toggle.click();
      assert.equal((await changed).status(), 200);
    };
    await flip();
    assert.equal((await previewState()).memoryUse.summaries,0);
    assert.ok(!(await previewState()).messages.some(m=>m.content.includes("발굴 조사 연표")));
    await flip();
    await page.getByRole("button", {name:"설정 닫기"}).click();
    await closeSidebar(page);
    await openWorkspace();
    await panel.getByRole("button", { name: "STATUS.md", exact: true }).click();
    await panel.getByRole("button", { name: "1줄 선택", exact: true }).click();
    await panel.getByRole("button", { name: "현재 대화에 첨부" }).click();
    await panel.getByText("1–1줄을 첨부했습니다.", { exact: true }).waitFor();
    await attachStatusRevision("검토용 두 번째 판본");
    await panel.getByRole("button", {name:panelCloseName}).click();
    await writeFile(statusFile, "확인하지 않은 새 내용");
    const launchReview = () => openPanelPage(page, "독립 검토");
    const reviewPanel = page.getByRole("dialog", {name:"독립 검토"});
    const editor = reviewPanel.locator(".review-editor");
    await page.getByLabel("메시지", {exact:true}).fill("기존 초안");
    await launchReview();
    await editor.getByLabel("검토 모델에 보낼 내용").fill("안내문 표현을 검토해 주세요.");
    const chooseRef = editor.getByRole("checkbox", { name: new RegExp(`STATUS\\.md .*원본 버전 ${statusSources[0].version.slice(0, 8)}$`) });
    assert.equal(await editor.getByRole("checkbox", { name: /STATUS\.md .*원본 버전/ }).count(), 2);
    assert.equal(await chooseRef.isChecked(), false);
    await chooseRef.check();
    assert.ok(await reviewPanel.evaluate(el => el.matches(":modal") && el.clientWidth === innerWidth));
    await page.keyboard.press("Escape");
    await page.getByRole("button",{name:"작업 패널 독립 검토",exact:true}).and(page.locator(":focus")).waitFor();
    assert.equal(await page.getByLabel("메시지", {exact:true}).inputValue(), "기존 초안");
    await launchReview();
    await reviewPanel.getByRole("button", {name:"프로젝트 파일"}).click();
    await panel.getByRole("button", {name:"독립 검토"}).click();
    assert.equal(await editor.getByLabel("검토 모델에 보낼 내용").inputValue(), "안내문 표현을 검토해 주세요.");
    assert.ok(await chooseRef.isChecked());
    await page.setViewportSize({width:1280, height:800});
    await page.waitForFunction(() => document.querySelector(".workspace-panel[open]")?.matches(":not(:modal)"));
    const chatBounds = await page.locator(".conversation:visible").boundingBox();
    const reviewBounds = await reviewPanel.boundingBox();
    assert.ok(chatBounds.x + chatBounds.width <= reviewBounds.x + 1);
    await reviewPanel.getByRole("button", {name:"패널 확장"}).click();
    await reviewPanel.and(page.locator(":modal")).waitFor();
    assert.equal(await editor.getByLabel("검토 모델에 보낼 내용").inputValue(), "안내문 표현을 검토해 주세요.");
    assert.ok(await chooseRef.isChecked());
    await reviewPanel.getByRole("button", {name:"대화와 나란히 보기"}).click();
    await openWorkspace();
    const fileBounds = await panel.boundingBox();
    assert.equal(fileBounds.x, reviewBounds.x);
    await launchReview();
    assert.equal(await page.getByRole("dialog").count(), 1);
    assert.ok(await chooseRef.isChecked());
    assert.deepEqual(await (await page.request.get(`${freshPath}/review/history`, {headers})).json(), []);
    await editor.getByText(/보낼 내용 미리보기/).click();
    const approvedText = await editor.locator(".review-preview").textContent();
    assert.ok(approvedText.includes("STATUS.md · 1–1줄 · 버전"));
    assert.ok(!approvedText.includes("검토용 두 번째 판본"));
    assert.ok(!approvedText.includes("확인하지 않은 새 내용"));
    await editor.getByRole("button",{name:"승인하고 검토 요청"}).click();
    const excerpt = editor.getByLabel("반영할 검토 내용");
    await excerpt.waitFor();
    assert.match(await excerpt.inputValue(),/안내문 표현/);
    const reviewed = await (await page.request.get(`${freshPath}/review`,{headers})).json();
    assert.notEqual(reviewed.reviewer, freshId);
    assert.equal(reviewed.message, approvedText);
    await excerpt.fill("선택한 의견");
    await editor.getByRole("button",{name:"입력창에 추가"}).click();
    assert.equal(await page.getByLabel("메시지",{exact:true}).inputValue(),"기존 초안\n\n선택한 의견");
    await editor.getByRole("button",{name:"검토 결과 파일로 저장"}).click();
    const reviewFolder = "notes/검토 모음";
    await mkdir(join(example, reviewFolder));
    const firstReviewPath = `${reviewFolder}/AGS-검토-${reviewed.id}.md`;
    await editor.getByLabel("새 파일 이름").fill(firstReviewPath);
    await editor.getByRole("button",{name:"변경 비교"}).click();
    await editor.getByRole("button",{name:"승인하고 저장"}).waitFor();
    const resultFile = join(example, firstReviewPath);
    await assert.rejects(readFile(resultFile),{code:"ENOENT"});
    await editor.getByRole("button",{name:"승인하고 저장"}).click();
    await editor.getByText(/작업 폴더에 저장했습니다/).waitFor();
    assert.match(await readFile(resultFile,"utf8"),/안내문 표현/);
    await editor.getByLabel("검토 모델에 보낼 내용").fill("두 번째 검토");
    assert.equal(await chooseRef.isChecked(), false);
    await editor.getByRole("button", {name:"승인하고 검토 요청"}).click();
    const reviewHistory = editor.getByText("검토 이력 2건", { exact: true });
    await reviewHistory.waitFor();
    const latestDraft = editor.locator(":scope > section").getByLabel("반영할 검토 내용");
    await latestDraft.fill("최근 검토에서 편집 중인 의견");
    const latestResult = editor.locator(":scope > section");
    await latestResult.getByRole("button", { name: "검토 결과 파일로 저장" }).click();
    const resultName = latestResult.getByLabel("새 파일 이름");
    const resultBody = latestResult.getByLabel("수정안", { exact: true });
    const secondName = "두 번째 검토.md";
    const secondPath = `${reviewFolder}/${secondName}`;
    await resultBody.fill("두 번째 검토의 채택 의견");
    await latestResult.getByText("최근 저장 폴더", { exact: true }).click();
    await resultName.fill("");
    await latestResult.getByRole("button", { name: `${reviewFolder}/`, exact: true }).click();
    assert.ok(await latestResult.getByRole("button", { name: "변경 비교" }).isDisabled());
    await resultName.fill(`notes/${secondName}`);
    await latestResult.getByRole("button", { name: "작업 폴더 최상위" }).click();
    assert.equal(await resultName.inputValue(), secondName);
    await latestResult.getByRole("button", { name: `${reviewFolder}/`, exact: true }).click();
    assert.equal(await resultName.inputValue(), secondPath);
    assert.equal(await resultBody.inputValue(), "두 번째 검토의 채택 의견");
    await latestResult.getByRole("button", { name: "변경 비교" }).click();
    await latestResult.getByText(`${secondPath} · 변경 미리보기`, { exact: true }).waitFor();
    await assert.rejects(readFile(join(example, secondPath)), { code: "ENOENT" });
    await latestResult.getByRole("button", { name: "승인하고 저장" }).click();
    await latestResult.getByText(`작업 폴더에 저장했습니다 · ${secondPath}`, { exact: true }).waitFor();
    assert.equal(await readFile(join(example, secondPath), "utf8"), "두 번째 검토의 채택 의견");
    const logIds = async () => (await (await page.request.get(`${base}/api/call-logs`, { headers })).json()).map(r => r.id);
    const beforeReuse = await logIds();
    const pastPath = `${freshPath}/review/${reviewed.id}`;
    assert.equal((await page.request.get(pastPath)).status(), 401);
    assert.equal((await page.request.get(`${base}/api/sessions/${sessionId}/review/${reviewed.id}`, { headers })).status(), 404);
    assert.equal((await page.request.post(pastPath, { headers })).status(), 405);
    await reviewHistory.click();
    const older = editor.getByRole("listitem").filter({ hasText: "안내문 표현" });
    const expandOlder = older.getByText("이전 검토 결과 사용", { exact: true });
    const fetched = page.waitForResponse(r => r.url() === pastPath && r.request().method() === "GET");
    await expandOlder.click();
    assert.deepEqual(await (await fetched).json(), reviewed);
    const oldDraft = older.getByLabel("반영할 검토 내용");
    assert.equal(await oldDraft.inputValue(), reviewed.reply);
    await oldDraft.fill("첫 검토에서 다시 고른 문장");
    await expandOlder.click();
    await expandOlder.click();
    assert.equal(await oldDraft.inputValue(), "첫 검토에서 다시 고른 문장");
    await older.getByRole("button", { name: "입력창에 추가" }).click();
    assert.equal(await page.getByLabel("메시지", { exact: true }).inputValue(), "기존 초안\n\n선택한 의견\n\n첫 검토에서 다시 고른 문장");
    assert.equal(await latestDraft.inputValue(), "최근 검토에서 편집 중인 의견");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), freshId);
    assert.deepEqual(await logIds(), beforeReuse);
    await reviewHistory.click();
    await reviewPanel.getByRole("button", {name:panelCloseName}).click();
    await page.setViewportSize({width:390, height:844});
    const outdated = await previewState();
    assert.equal(outdated.stateStale, true);
    assert.ok(!outdated.messages.some(m=>m.content.includes("발굴 조사 연표") || m.content.includes("확인하지 않은 새 내용")));
    await openWorkspace();
    await panel.getByRole("button",{name:"STATUS.md",exact:true}).click();
    await panel.getByText("섹션 현재 상태 · STATUS.md",{exact:true}).click();
    await panel.getByRole("button",{name:"현재 버전으로 상태 갱신"}).click();
    await page.waitForFunction(() => document.querySelector(".section-state button")?.disabled);
    const noToken = await page.request.post(`${projectPath}/entries`, { data: { path: "" } });
    assert.equal(noToken.status(), 401);
    const searchData = { path: "", query: "근거" };
    assert.equal((await page.request.post(`${projectPath}/search`, { data: searchData })).status(), 401);
    assert.equal(
      (
        await page.request.post(`${projectPath}/search`, { headers, data: { path: "", query: " " } })
      ).status(),
      400,
    );
    const stale = await page.request.put(`${projectPath}/root`, {
      headers,
      data: { path: null, previous: null },
    });
    assert.equal(stale.status(), 409);
    await projectAction(page, "폴더 연결");
    await page.getByRole("button", { name: "연결 해제", exact: true }).click();
    await page.getByRole("button", { name: "INDEX.md" }).waitFor({ state: "hidden" });
    const disconnected = await page.request.post(`${projectPath}/file`, {
      headers,
      data: { path: "INDEX.md" },
    });
    assert.equal(disconnected.status(), 409);
    assert.equal(
      (await page.request.post(`${projectPath}/search`, { headers, data: searchData })).status(),
      409,
    );
    await page.keyboard.press("Escape");
    await closeSidebar(page);
    await launchReview();
    await editor.getByText("검토 이력 2건", {exact:true}).click();
    await editor.getByRole("button", {name:/안내문 표현.*대화 열기/}).click();
    await page.waitForFunction(id => sessionStorage.getItem("ags-session") === id, reviewed.reviewer);
    assert.equal(await page.locator(".conversation:visible .user-message").first().textContent(), approvedText);
    await openSidebar(page);
    await page.getByRole("button", { name: "첫 작업", exact: true }).click();
    await page.getByText(original, { exact: true }).waitFor();
    await openSidebar(page);
    await page.getByRole("button", { name: "기록", exact: true }).click();
    const list = await (await page.request.get(`${base}/api/call-logs`, { headers })).json();
    for (const kind of ["chat", "review", "checkpoint", "catalog"])
      assert.ok(list.some((row) => row.kind === kind));
    const sample = list.find(
      (row) => row.kind === "chat" && row.provider === "custom" && row.status === "completed",
    );
    const logPicker = page.getByLabel("호출 선택");
    const usageMenu = page.getByRole("button", {name:"API 사용량", exact:true});
    const logMenu = page.getByRole("button", {name:"호출 로그", exact:true});
    const recentUsage = page.getByText("최근 100건의 필터별 토큰 사용량", {exact:true});
    assert.equal(await recentUsage.count(), 0);
    assert.equal((await page.request.get(`${base}/api/usage/monthly?month=2026-13`, { headers })).status(), 400);
    await usageMenu.click();
    assert.equal(await logPicker.count(), 0);
    const monthly = page.getByRole("region", { name: "월간 API 사용량" });
    await monthly.getByLabel("조회 월 (UTC)").fill(new Date(sample.started + sample.durationMs).toISOString().slice(0, 7));
    await monthly.getByText(/월간 상세 내역/).click();
    const monthlyChat = monthly.locator("summary").filter({ hasText: projectName }).filter({ hasText: /ui\/test-model · 채팅 · \d+건$/ });
    await monthlyChat.click();
    await monthly.getByRole("row", { name: /^캐시 읽기 0 / }).waitFor();
    await monthly.getByRole("row", { name: /^도구 입력 미보고 / }).waitFor();
    await monthly.getByLabel("조회 월 (UTC)").fill("2000-01");
    await monthly.getByText("이 달에 집계된 모델 API 호출이 없습니다.").waitFor();
    await logMenu.click();
    const filters = page.getByRole("group", { name: "호출 필터" });
    const providerFilter = filters.getByLabel("공급자", { exact: true });
    const modelFilter = filters.getByLabel("모델 ID", { exact: true });
    const kindFilter = filters.getByLabel("호출 종류");
    const statusFilter = filters.getByLabel("종료 상태");
    const sessionFilter = filters.getByLabel("대화", {exact:true});
    const currentLogSession = await page.evaluate(() => sessionStorage.getItem("ags-session"));
    assert.equal(await sessionFilter.getByRole("option", {name:"현재 대화 · 첫 작업"}).getAttribute("value"), currentLogSession);
    await sessionFilter.selectOption({label:"사료 대조"});
    assert.deepEqual(await logPicker.locator("option").evaluateAll(options => options.map(o => o.value)),
      list.filter(row => row.session === activeId).map(row => row.id));
    await sessionFilter.selectOption({label:"대화 미지정"});
    assert.deepEqual(await logPicker.locator("option").evaluateAll(options => options.map(o => o.value)),
      list.filter(row => row.session === null).map(row => row.id));
    await sessionFilter.selectOption(freshId);
    const scoped = list.filter(row => row.session === freshId);
    assert.ok(scoped.some(row => row.kind === "review") && scoped.some(row => row.kind === "checkpoint"));
    assert.deepEqual(await logPicker.locator("option").evaluateAll(options => options.map(o => o.value)), scoped.map(row => row.id));

    await providerFilter.selectOption("custom");
    await modelFilter.selectOption("ui/other-model");
    const modelCalls = scoped.filter(row => row.provider === "custom" && row.model === "ui/other-model");
    assert.ok(modelCalls.length > 0 && scoped.some(row => row.provider === "custom" && row.model === "ui/test-model"));
    assert.deepEqual(await logPicker.locator("option").evaluateAll(options => options.map(o => o.value)), modelCalls.map(row => row.id));
    const modelFile = page.waitForEvent("download");
    await page.getByRole("button", { name: "필터 결과 JSON 다운로드" }).click();
    const modelData = JSON.parse(await readFile(await (await modelFile).path(), "utf8"));
    assert.deepEqual(modelData.map(row => row.id), modelCalls.map(row => row.id));
    await usageMenu.click();
    await recentUsage.click();
    await page.getByText(`모델 API 호출 ${modelCalls.length}건 중 0건에서 사용량을 보고했습니다.`, { exact: true }).waitFor();
    await logMenu.click();

    const sessionNames = await (await page.request.get(`${base}/api/sessions`, { headers })).json();
    const sameTitle = "같은 작업명".repeat(12);
    for (const key of [sessionId, freshId]) {
      const response = await page.request.put(`${base}/api/sessions/${key}/title`, {
        headers, data: { previous: sessionNames.find(s => s.id === key).title, title: sameTitle },
      });
      assert.ok(response.ok());
    }
    await page.getByRole("button", {name:"목록 새로고침"}).click();
    for (const key of [sessionId, freshId])
      await sessionFilter.getByRole("option", {name: new RegExp(`${sameTitle}.*${key}`)}).waitFor({state:"attached"});
    assert.equal(await sessionFilter.inputValue(), freshId);
    assert.equal(await modelFilter.inputValue(), "ui/other-model");
    assert.ok(await page.getByRole("dialog", { name: "기록", exact: true }).evaluate(el => el.scrollWidth <= el.clientWidth));
    await sessionFilter.selectOption(sample.session);
    await modelFilter.selectOption(sample.model);
    await providerFilter.selectOption("custom");
    await kindFilter.selectOption("chat");
    await statusFilter.selectOption("completed");
    const matching = list.filter((row) => row.session === sample.session && row.provider === "custom" && row.model === sample.model && row.kind === "chat" && row.status === "completed");
    assert.ok(matching.length > 0 && matching.length < list.length);
    assert.deepEqual(await logPicker.locator("option").evaluateAll(options => options.map(o => o.value)), matching.map(r => r.id));
    await page.getByText(`${list.length}건 중 ${matching.length}건`, { exact: true }).waitFor();
    await logPicker.selectOption(sample.id);
    const refreshLogs = page.waitForResponse(r => r.url() === `${base}/api/call-logs?usage=1` && r.request().method() === "GET");
    await page.getByRole("button", { name: "목록 새로고침" }).click();
    assert.equal((await refreshLogs).status(), 200);
    assert.equal(await logPicker.inputValue(), sample.id);
    const detail = page.getByRole("region", { name: "호출 상세" });
    await detail.getByText(/HTTP 200/).waitFor();
    await detail.getByText(new RegExp(`메시지 ${statePayload.length}개`)).waitFor();
    await detail.getByText("공급자 보고 토큰", { exact: true }).waitFor();
    await detail.getByText("입력 32 · 캐시 읽기 0 · 캐시 쓰기 3 · 출력 8 · 추론 2 · 합계 40", { exact: true }).waitFor();
    assert.ok(list.every((item) => !("usage" in item)));
    await detail.getByText("전송 시 입력 구성").waitFor();
    await detail.getByText("블록별 입력 예산", { exact: true }).click();
    const loggedBudget = detail.getByRole("table", { name: "블록별 입력 예산" });
    const memoryRow = loggedBudget.getByRole("row", { name: /기억/ });
    assert.equal(await memoryRow.getByRole("cell").nth(1).innerText(),
      String(restored.blockUsage.find((row) => row.block === "memory").includedMessages));
    assert.equal(await detail.locator("pre:visible").count(), 0);
    await detail.getByText("응답 본문", {exact:true}).click();
    await detail.locator("pre").filter({ hasText: "[DONE]" }).waitFor();
    assert.equal(await detail.locator("pre:visible").count(), 1);
    await detail.getByText("응답 본문", {exact:true}).click();
    await detail.getByText("응답 헤더", {exact:true}).click();
    await detail.getByText("최종 답변", {exact:true}).click();
    assert.equal(await detail.locator("pre:visible").count(), 2);
    assert.match(await detail.locator("pre").nth(0).innerText(), /text\/event-stream/);
    assert.equal(await detail.locator("pre").nth(2).innerText(), "복원 확인");
    const totalsTable = page.getByRole("table", { name: "필터 결과 토큰 사용량" });
    const filteredButton = page.getByRole("button", { name: "필터 결과 JSON 다운로드" });
    for (const button of ["이 호출 JSON 다운로드", "필터 결과 JSON 다운로드", "전체 JSON 다운로드"]) {
      const file = page.waitForEvent("download");
      await page.getByRole("button", { name: button }).click();
      const downloaded = await file;
      const data = JSON.parse(await readFile(await downloaded.path(), "utf8"));
      if (button === "필터 결과 JSON 다운로드") {
        assert.match(downloaded.suggestedFilename(), /^AGS-calls-filtered-/);
        assert.ok(Array.isArray(data));
        await usageMenu.click();
        await recentUsage.click();
        for (const [key, label] of [["totalTokens", "합계"], ["cachedInputTokens", "캐시 읽기"]]) {
          const values = data.map(item => item.usage?.[key]).filter(n => n !== undefined);
          const row = totalsTable.getByRole("row").filter({ has: page.getByRole("rowheader", { name: label, exact: true }) });
          assert.equal(await row.getByRole("cell").nth(0).innerText(), values.reduce((a, b) => a + b, 0).toLocaleString());
          assert.equal(await row.getByRole("cell").nth(1).innerText(), `${values.length} / ${data.length}건`);
        }
        await logMenu.click();
      }
      const row = Array.isArray(data) ? data.find((item) => item.id === sample.id) : data;
      assert.equal(row.answer, "복원 확인");
      assert.deepEqual(row.usage, {
        inputTokens: 32, outputTokens: 8, totalTokens: 40, cachedInputTokens: 0, cacheWriteTokens: 3, reasoningTokens: 2,
      });
      assert.equal(row.contextBudget.estimatedInput, restored.estimatedInput);
      assert.deepEqual(row.contextBudget.blockUsage, restored.blockUsage);
      if (Array.isArray(data)) {
        const expected = button === "필터 결과 JSON 다운로드" ? matching : list;
        assert.deepEqual(data.map(item => item.id), expected.map(item => item.id));
        assert.ok(data.filter((item) => item.kind !== "chat" || item.provider === "mock")
          .every((item) => !("contextBudget" in item)));
      }
      assert.equal(row.request.contentBytes, statePayload.reduce((n, m) => n + Buffer.byteLength(m.content), 0));
      assert.ok(!JSON.stringify(row.request).includes("섹션 복원 검증"));
      assert.ok(row.body.includes("[DONE]"));
      assert.ok(!JSON.stringify(data).includes("fixture-only"));
    }
    await providerFilter.selectOption("mock");
    assert.equal(await modelFilter.inputValue(), "");
    assert.equal(await modelFilter.locator("option").count(), 1);
    await usageMenu.click();
    await recentUsage.click();
    await page.getByText("이 조건에 해당하는 모델 API 호출이 없습니다.").waitFor();
    assert.equal(await totalsTable.count(), 0);
    await logMenu.click();
    await statusFilter.selectOption("timeout");
    await page.getByText("조건에 맞는 호출이 없습니다.").waitFor();
    assert.ok(await filteredButton.isDisabled());
    assert.equal(await logPicker.count(), 0);
    assert.equal(await detail.count(), 0);
    await page.getByRole("button", { name: "필터 초기화" }).click();
    assert.equal(await filteredButton.count(), 0);
    assert.equal(await logPicker.locator("option").count(), list.length);
    await logPicker.selectOption(sample.id);
    const clear = page.getByRole("button", { name: "로그 전체 비우기" });
    page.once("dialog", (dialog) => dialog.dismiss());
    await clear.click();
    assert.equal(await page.getByLabel("호출 선택").inputValue(), sample.id);
    page.once("dialog", (dialog) => dialog.accept());
    await clear.click();
    await page.getByText("아직 기록된 호출이 없습니다.").waitFor();
    assert.equal(await detail.count(), 0);
    assert.ok(await page.getByLabel("새 호출 기록").isChecked());
    assert.deepEqual(await (await page.request.get(`${base}/api/call-logs/export`, { headers })).json(), []);
    await page.getByRole("button", { name: "기록 닫기" }).click();
    await page.getByRole("button", { name: "설정", exact: true }).click();
    await page.getByRole("button", {name:"AI 제공자", exact:true}).click();
    await page.getByLabel("대화 공급자").selectOption("openai");
    await page.getByLabel("API 키", { exact: true }).fill("openai-ui-fixture");
    assert.equal(await page.getByLabel("API 기본 주소").count(), 0);
    const previousSelection = await quick.textContent();
    await page.route("**/api/settings/connections/openai", route =>
      route.fulfill({ status: 503, json: { error: "key_storage_failed" } }), { times: 1 });
    await page.getByRole("button", { name: "연결 저장" }).click();
    await page.getByText(/Windows에서 API 키를 암호화하지 못했습니다/).waitFor();
    assert.equal(await page.getByLabel("API 키", { exact: true }).inputValue(), "openai-ui-fixture");
    await page.getByRole("button", { name: "연결 저장" }).click();
    const modelRow = page.getByRole("button", { name: "ui/openai-text", exact: true });
    await modelRow.click();
    assert.equal(await page.getByLabel("API 키", { exact: true }).inputValue(), "");
    await page.getByLabel("API 키", { exact: true }).fill("unsaved-replacement-fixture");
    const defaultSaved = page.waitForRequest(r => r.url().endsWith("/connections/openai") && r.method() === "PUT");
    await page.getByRole("button", { name: "선택 모델을 기본값으로 저장" }).click();
    assert.equal(Object.hasOwn((await defaultSaved).postDataJSON(), "key"), false);
    await page.getByText("공급자 기본 모델 · ui/openai-text", {exact: true}).waitFor();
    assert.equal(await page.getByLabel("API 키", {exact: true}).inputValue(), "unsaved-replacement-fixture");
    await page.getByRole("button", { name: "기본값 해제" }).click();
    await page.getByText("공급자 기본 모델 · 미지정", {exact: true}).waitFor();
    await page.getByRole("button", { name: "선택 모델을 기본값으로 저장" }).click();
    await page.getByText("공급자 기본 모델 · ui/openai-text", {exact: true}).waitFor();
    await page.getByRole("button", { name: "설정 닫기" }).click();
    await closeSidebar(page);
    assert.equal(await quick.textContent(), previousSelection);
    await quick.click();
    await page.locator('[data-model="ui/openai-text"]').waitFor();
    assert.equal(await page.locator('[data-model="ui/openai-text"]').count(), 1);
    await page.keyboard.press("Escape");
    await switchModel("openai", "ui/openai-text");
    await page.getByLabel("메시지", { exact: true }).fill("직접 연결 테스트");
    await page.getByRole("button", {name:"전송 ↑", exact:true}).click();
    await page.locator(".reply").filter({ hasText: "공유할 문단" }).waitFor();
    await switchModel("mock", "");
    await page.setViewportSize({width:1280, height:800});
    await launchReview();
    await editor.getByRole("combobox").selectOption(JSON.stringify(["openai", "ui/openai-text"]));
    const chatDraft = page.getByLabel("메시지", {exact:true});
    await chatDraft.fill("탭 전환 전 채팅 초안");
    const reviewTarget = editor.getByRole("combobox");
    const reviewDraft = editor.getByLabel("검토 모델에 보낼 내용");
    await reviewDraft.fill("탭 전환 전 검토 초안");
    const other = await context.newPage();
    await other.goto(base);
    await other.getByLabel("로컬 인증 토큰").fill(token);
    await other.getByRole("button", {name:"작업실 열기"}).click();
    await other.getByRole("button", {name:"설정", exact:true}).click();
    await other.getByLabel("대화 공급자").selectOption("openai");
    await other.getByLabel("모델 ID", {exact:true}).fill("ui/alternate");
    await other.getByRole("button", {name:"선택 모델을 기본값으로 저장"}).click();
    await other.getByText("공급자 기본 모델 · ui/alternate", {exact:true}).waitFor();

    async function returnToChat() {
      await page.bringToFront();
      // Headless Chromium may keep multiple pages focused. Deliver the tab's window focus event explicitly.
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    }
    await returnToChat();
    await quick.click();
    const alternate = page.locator('[data-provider="openai"][data-model="ui/alternate"]');
    await alternate.waitFor();
    await page.keyboard.press("Escape");
    assert.match(await quick.textContent(), /mock/);
    assert.equal(await reviewTarget.inputValue(), "");
    assert.equal(await reviewTarget.locator("option:checked").textContent(), "검토 모델을 다시 선택하세요");
    assert.ok(await editor.getByRole("button", {name:"승인하고 검토 요청"}).isDisabled());
    await reviewTarget.selectOption(JSON.stringify(["openai", "ui/alternate"]));
    await switchModel("openai", "ui/alternate");

    await other.bringToFront();
    await other.getByText("연결 설정", {exact:true}).click();
    await other.getByLabel("저장 시 기존 키 제거").check();
    await other.getByRole("button", {name:"연결 저장"}).click();
    await other.getByText("연결 설정을 저장했습니다.", {exact:true}).waitFor();
    await returnToChat();
    await quick.click();
    await page.waitForFunction(() => document.querySelector('[data-model="ui/alternate"]')?.disabled);
    await page.keyboard.press("Escape");
    assert.equal(await reviewTarget.inputValue(), "");
    assert.equal(await reviewTarget.getByRole("option", {name:/ui\/alternate/}).count(), 0);
    assert.match(await quick.textContent(), /ui\/alternate/);
    assert.ok(await page.getByRole("button", {name:"전송 ↑", exact:true}).isDisabled());
    assert.equal(await chatDraft.inputValue(), "탭 전환 전 채팅 초안");
    assert.equal(await reviewDraft.inputValue(), "탭 전환 전 검토 초안");

    await other.bringToFront();
    await other.getByLabel("API 키", {exact:true}).fill("openai-ui-fixture");
    await other.getByLabel("기본 모델 ID").fill("ui/openai-text");
    await other.getByRole("button", {name:"연결 저장"}).click();
    await other.getByText("공급자 기본 모델 · ui/openai-text", {exact:true}).waitFor();
    await other.close();
    await returnToChat();
    await reviewTarget.selectOption(JSON.stringify(["openai", "ui/openai-text"]));
    await switchModel("mock", "");
    await chatDraft.fill("");
    await editor.getByLabel("검토 모델에 보낼 내용").fill("직접 연결 검토 확인");
    await editor.getByRole("button", { name: "승인하고 검토 요청" }).click();
    const directReply = editor.getByLabel("반영할 검토 내용");
    await directReply.waitFor();
    assert.equal(await directReply.inputValue(), "직접 연결 응답");
    const directLogs = await (await page.request.get(`${base}/api/call-logs/export`, { headers })).json();
    for (const kind of ["chat", "review", "catalog"]) {
      assert.ok(directLogs.some(row => row.provider === "openai" && row.kind === kind && row.status === "completed"));
    }
    const reviewLog = directLogs.find(row => row.kind === "review" && row.provider === "openai");
    assert.deepEqual(reviewLog.usage, {totalTokens: 24});
    assert.equal(reviewLog.request.maxTokens, 4096);
    assert.equal(reviewLog.headers["x-request-id"], "openai-local-1");
    assert.ok(reviewLog.body.includes("[DONE]"));
    assert.ok(reviewLog.body.includes('"total_tokens":24'));
    assert.ok(!JSON.stringify(directLogs).includes("openai-ui-fixture"));
    await page.getByRole("button", { name: "설정", exact: true }).click();
    await page.getByLabel("대화 공급자").selectOption("gemini");
    await page.getByLabel("API 키", {exact:true}).fill("gemini-ui-fixture");
    await page.getByLabel("기본 모델 ID").fill("gemini-fixture");
    await page.getByRole("button", {name:"연결 저장"}).click();
    await page.getByRole("button", {name:/Gemini Fixture.*gemini-fixture/i}).click();
    await page.getByRole("button", {name:"gemini-fixture 사용 목록"}).click();
    await page.locator('.pin[aria-pressed="true"]').waitFor();
    await page.getByRole("button", { name: "설정 닫기" }).click();
    await chooseChatModel(page, "gemini", "gemini-fixture");
    await page.locator("dialog:modal").waitFor({state:"hidden"});
    assert.match(await quick.textContent(), /gemini-fixture/);
    await page.getByLabel("메시지", {exact:true}).fill("Gemini 채팅 확인");
    await page.getByRole("button", {name:"전송 ↑", exact:true}).click();
    await page.getByText("Gemini 대화 응답", {exact:true}).waitFor();
    await switchModel("openai", "ui/openai-text");
    await editor.getByRole("combobox").selectOption(JSON.stringify(["gemini", "gemini-fixture"]));
    await editor.getByText(/최대 출력 4,096토큰/).waitFor();
    await reviewDraft.fill(exhaustedReview);
    await editor.getByRole("button", {name:"승인하고 검토 요청"}).click();
    await editor.getByRole("alert").filter({hasText:"출력 예산을 모두 사용했습니다"}).waitFor();
    await reviewDraft.fill("선택한 문단 검토");
    await editor.getByText("대화 답변에서 발췌", { exact: true }).click();
    const source = editor.getByLabel("발췌할 답변");
    const sourceText = editor.getByLabel("답변 원문에서 보낼 부분 선택");
    const appendExcerpt = editor.getByRole("button", { name: "선택한 부분을 검토 초안에 추가" });
    assert.equal(await sourceText.inputValue(), "Gemini 대화 응답");
    const earlierId = await source.getByRole("option", { name: /직접 연결 테스트/ }).getAttribute("value");
    await source.selectOption(earlierId);
    assert.equal(await sourceText.inputValue(), longReply);
    assert.ok(longReply.length > 8000);
    await sourceText.press("Control+a");
    await appendExcerpt.click();
    await editor.getByText(/선택 범위나 초안을 줄이세요/).waitFor();
    assert.equal(await reviewDraft.inputValue(), "선택한 문단 검토");
    await sourceText.evaluate(field => {
      field.focus();
      field.setSelectionRange(0, "공유할 문단".length);
    });
    await appendExcerpt.click();
    assert.equal(await reviewDraft.inputValue(), "선택한 문단 검토\n\n공유할 문단");
    await editor.getByText("대화 답변에서 발췌", { exact: true }).click();
    const approved = page.waitForResponse(r => r.url().endsWith("/review") && r.request().method() === "POST");
    await editor.getByRole("button", {name:"승인하고 검토 요청"}).click();
    const independent = await (await approved).json();
    assert.equal(independent.provider, "gemini");
    assert.equal(independent.reply, "선택 문단 검토 중간까지");
    assert.equal(independent.finishReason, "output_limit");
    const partialReason = /모델이 출력 한도에 도달했습니다/;
    const partialExcerpt = editor.getByLabel("반영할 검토 내용");
    await partialExcerpt.fill("검토에서 남길 문장");
    const reviewBadge = editor.getByText("부분 답변", { exact: true });
    await reviewBadge.waitFor();
    assert.equal(await editor.getByText(partialReason).isVisible(), false);
    await reviewBadge.press("Enter");
    await editor.getByText(partialReason).waitFor();
    await reviewBadge.press("Space");
    assert.equal(await editor.getByText(partialReason).isVisible(), false);
    assert.equal(await partialExcerpt.inputValue(), "검토에서 남길 문장");
    await editor.getByText("검토 이력 3건", {exact:true}).click();
    await editor.getByRole("button", {name:/선택한 문단 검토.*부분 답변 · 출력 한도 도달.*대화 열기/}).click();
    await page.waitForFunction(id => sessionStorage.getItem("ags-session") === id, independent.reviewer);
    await page.getByText("선택 문단 검토 중간까지", {exact:true}).waitFor();
    const partialTurn = page.getByRole("article").filter({hasText: independent.reply});
    await partialTurn.getByText("부분 답변", {exact:true}).click();
    await partialTurn.getByText(partialReason).waitFor();
    await partialTurn.getByText(independent.reply, {exact:true}).waitFor();
    const nativeLogs = await (await page.request.get(`${base}/api/call-logs/export`, {headers})).json();
    for (const kind of ["catalog", "chat", "review"])
      assert.ok(nativeLogs.some(row => row.provider === "gemini" && row.kind === kind && row.status === "completed"));
    const geminiReviews = nativeLogs.filter(row => row.provider === "gemini" && row.kind === "review");
    assert.equal(geminiReviews.length, 2);
    const exhaustedLog = geminiReviews.find(row => row.status === "failed");
    assert.equal(exhaustedLog.usage.reasoningTokens, 4096);
    const nativeReview = geminiReviews.find(row => row.status === "completed");
    assert.deepEqual(nativeReview.usage, {totalTokens: 29});
    assert.equal(nativeReview.answer, independent.reply);
    assert.equal(nativeReview.request.maxTokens, 4096);
    assert.match(nativeReview.body, /usageMetadata/);
    assert.ok(!JSON.stringify(nativeLogs).includes("gemini-ui-fixture"));
    await page.getByRole("button", {name:"설정",exact:true}).click();
    await page.getByLabel("대화 공급자").selectOption("anthropic");
    await page.getByLabel("API 키", {exact:true}).fill("anthropic-ui-fixture");
    await page.getByLabel("기본 모델 ID").fill("claude-fixture");
    await page.getByRole("button", {name:"연결 저장"}).click();
    await page.getByRole("button", {name:/Claude Fixture.*claude-fixture/i}).click();
    await page.getByRole("button", {name:"claude-fixture 사용 목록"}).click();
    await page.locator('.pin[aria-pressed="true"]').waitFor();
    await page.getByRole("button", { name: "설정 닫기" }).click();
    await chooseChatModel(page, "anthropic", "claude-fixture");
    await page.getByRole("dialog").waitFor({state:"hidden"});
    const claudeChatSession = await page.evaluate(() => sessionStorage.getItem("ags-session"));
    await page.getByLabel("메시지", {exact:true}).fill("Claude 채팅 확인");
    await page.getByRole("button", {name:"전송 ↑", exact:true}).click();
    await page.getByText("Claude 채팅 응답",{exact:true}).waitFor();
    await switchModel("gemini","gemini-fixture");
    await launchReview();
    await editor.getByRole("combobox").selectOption(JSON.stringify(["anthropic","claude-fixture"]));
    await editor.getByLabel("검토 모델에 보낼 내용").fill("Claude 독립 검토 확인");
    const claudeResult = page.waitForResponse(r => r.url().endsWith("/review") && r.request().method() === "POST");
    await editor.getByRole("button",{name:"승인하고 검토 요청"}).click();
    const claudeReview = await (await claudeResult).json();
    assert.equal(claudeReview.reply,"Claude 검토 완료");
    assert.ok((await page.request.put(`${base}/api/sessions/${claudeReview.reviewer}/archive`, { headers, data:{archived:true} })).ok());
    await editor.getByText("검토 이력 1건",{exact:true}).click();
    await editor.getByRole("button",{name:/Claude 독립 검토 확인.*대화 열기/}).click();
    await page.waitForFunction(id => sessionStorage.getItem("ags-session") === id, claudeReview.reviewer);
    await page.getByText("보관된 대화",{exact:true}).waitFor();
    const claudeLogs = await (await page.request.get(`${base}/api/call-logs/export`, {headers})).json();
    const logged = claudeLogs.find(row => row.provider === "anthropic" && row.kind === "review");
    assert.deepEqual(logged.usage, {outputTokens: 7});
    assert.equal(logged.answer, claudeReview.reply);
    assert.equal(logged.request.maxTokens,4096);
    assert.match(logged.body,/output_tokens/);
    assert.ok(!JSON.stringify(claudeLogs).includes("anthropic-ui-fixture"));
    await composer.fill(failedQuestion);
    await page.getByRole("button", {name:"전송 ↑", exact:true}).click();
    const failedTurn = page.getByRole("article").filter({hasText:failedQuestion});
    await failedTurn.getByText("응답 실패", {exact:true}).waitFor();
    const sessionUrl = `${base}/api/sessions/${claudeReview.reviewer}`;
    const readTurns = async () => (await (await page.request.get(sessionUrl, {headers})).json()).turns;
    const beforeEdit = await readTurns();
    assert.equal(beforeEdit.at(-1).status, "failed");
    await failedTurn.getByRole("button", {name:"질문 다시 편집"}).click();
    assert.equal(await composer.inputValue(), failedQuestion);
    assert.deepEqual(await readTurns(), beforeEdit);
    await switchModel("mock", "");
    await composer.fill("고친 질문으로 재전송");
    await page.getByRole("button", {name:"전송 ↑", exact:true}).click();
    await page.getByText("[mock] 수신한 메시지: 고친 질문으로 재전송", {exact:true}).waitFor();
    await page.getByRole("button", {name:"전송 ↑", exact:true}).waitFor();
    const afterSend = await readTurns();
    assert.deepEqual(afterSend.slice(0,-1), beforeEdit);
    assert.equal(afterSend.at(-1).provider, "mock");
    assert.equal(afterSend.at(-1).message, "고친 질문으로 재전송");
    const interruptedQuestion = "연결 종료 뒤 편집할 질문 ".repeat(100).trim();
    await composer.fill(interruptedQuestion);
    await page.getByRole("button", {name:"전송 ↑", exact:true}).click();
    const interruptedTurn = page.getByRole("article").filter({hasText:interruptedQuestion});
    await interruptedTurn.getByText("응답 중", {exact:true}).waitFor();
    assert.equal(await interruptedTurn.getByRole("button", {name:"답변 복사"}).count(), 0);
    assert.equal((await page.request.put(`${sessionUrl}/section`, {headers, data:{sectionId:selectedSectionId}})).status(), 409);
    assert.equal((await page.request.put(`${sessionUrl}/archive`, {headers, data:{archived:true}})).status(), 409);
    assert.equal(await interruptedTurn.getByRole("button", {name:"질문 다시 편집"}).count(), 0);
    await stop("SIGKILL");
    await start(new URL(base).port);
    await page.reload();
    await interruptedTurn.getByText("연결 종료로 중단됨", {exact:true}).waitFor();
    await interruptedTurn.getByRole("button", {name:"질문 다시 편집"}).click();
    assert.equal(await composer.inputValue(), interruptedQuestion);
    assert.equal((await readTurns()).length, afterSend.length + 1);
    const chatRecord = await (await page.request.get(`${base}/api/sessions/${claudeChatSession}`, { headers })).json();
    const chatIndex = chatRecord.turns.findIndex(turn => turn.message === "Claude 채팅 확인");
    assert.ok(chatIndex >= 0 && claudeChatSession !== claudeReview.reviewer);
    const chatTurnId = chatRecord.turns[chatIndex].id;
    const scope = page.getByRole("combobox", { name: "대화 검색 범위" });
    const bodyQuery = page.getByRole("searchbox", { name: "본문 검색어" });
    const findBody = page.getByRole("button", { name: "찾기", exact: true });
    const searchDialog = page.getByRole("dialog", { name: "대화 본문 검색" });
    const bodyRequests = [];
    page.on("request", req => {
      if (new URL(req.url()).pathname === "/api/sessions/search") bodyRequests.push(req.postDataJSON().query);
    });
    const needle = "Claude 채팅".normalize("NFD");
    await sessionSearch.fill(needle);
    await scope.selectOption("body");
    assert.equal(await bodyQuery.inputValue(), needle);
    await scope.selectOption("title");
    assert.equal(await sessionSearch.inputValue(), needle);
    await scope.selectOption("body");
    assert.equal(await page.getByRole("search", { name: "대화 검색" }).getByRole("searchbox").count(), 1);
    assert.deepEqual(bodyRequests, []);
    await bodyQuery.press("Enter");
    await searchDialog.getByRole("button").filter({ hasText: /턴.*답변/ }).first().waitFor();
    assert.deepEqual(bodyRequests, [needle]);
    await page.keyboard.press("Escape");
    assert.ok(await bodyQuery.evaluate(el => document.activeElement === el));
    await findBody.click();
    for (const field of ["답변", "질문"]) {
      const hit = searchDialog.getByRole("button").filter({ hasText: new RegExp(`${chatIndex + 1}턴.*${field}`) });
      await hit.click();
      await page.waitForFunction(({ session, id }) =>
        sessionStorage.getItem("ags-session") === session && document.activeElement?.id === `turn-${id}`,
        { session: claudeChatSession, id: chatTurnId });
      const target = page.locator(`#turn-${chatTurnId}`);
      assert.ok(await target.getByText("Claude 채팅 응답", { exact: true }).isVisible());
      assert.ok(await target.evaluate(el => {
        const pane = el.closest(".messages").getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        return rect.top < pane.bottom && rect.bottom > pane.top;
      }));
      if (field === "답변") await findBody.click();
    }
    assert.equal(await page.evaluate(id => sessionStorage.getItem(`ags-draft:${id}`), claudeReview.reviewer), interruptedQuestion);
    // A separate client can create a searchable session after this tab loaded its sidebar.
    const later = await (await page.request.post(`${base}/api/sessions`, { headers, data: {provider:"mock",model:""} })).json();
    const literal = "별도 탭 '%_ 결정";
    assert.ok((await page.request.post(`${base}/api/sessions/${later.id}/chat`, { headers, data:{message:literal} })).ok());
    await bodyQuery.fill(literal);
    await findBody.click();
    await searchDialog.getByRole("button").filter({hasText:/1턴.*질문/}).click();
    await page.waitForFunction(session => sessionStorage.getItem("ags-session") === session &&
      document.activeElement?.tagName === "ARTICLE", later.id);
    assert.equal(await page.locator("article:focus .user-message").innerText(), literal);
    const archiveUrl = `${base}/api/sessions/${later.id}/archive`;
    const archive = page.getByRole("menuitem", { name: "대화 보관", exact: true });
    const restore = page.getByRole("menuitem", { name: "보관함에서 복원", exact: true });
    assert.equal((await page.request.put(archiveUrl, { data:{archived:true} })).status(), 401);
    await composer.fill("보관한 초안");
    const sectionUrl = `${base}/api/sessions/${later.id}/section`;
    assert.equal((await page.request.put(sectionUrl, {data:{sectionId:selectedSectionId}})).status(), 401);
    assert.equal((await page.request.put(sectionUrl, {headers, data:{sectionId:"missing"}})).status(), 400);
    const beforeLink = await (await page.request.get(`${base}/api/sessions/${later.id}`, {headers})).json();
    await reachSidebar(page);
    const relink = sectionChats.getByRole("button", {name:"현재 대화를 이 섹션에 연결"});
    assert.equal(await relink.isVisible(), false);
    await sectionList.click();
    await relink.click();
    await sectionChats.waitFor({state:"hidden"});
    await sectionList.click();
    await sectionChats.getByRole("button", {name:literal, exact:true}).and(page.locator('[aria-current="true"]')).waitFor();
    await page.keyboard.press("Escape");
    await sectionList.and(page.locator(":focus")).waitFor();
    const linked = await (await page.request.get(`${base}/api/sessions/${later.id}`, {headers})).json();
    assert.equal(linked.session.sectionId, selectedSectionId);
    assert.deepEqual(linked.turns, beforeLink.turns);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), later.id);
    const otherSection = (await (await page.request.get(base + "/api/projects", {headers})).json()).sections.find(s => s.projectId === projectId && s.name === "일반").id;
    assert.equal((await page.request.put(sectionUrl, {headers, data:{sectionId:otherSection}})).status(), 409);
    assert.equal(await composer.inputValue(), "보관한 초안");
    await manageCurrent(page);
    await archive.click();
    await page.getByText("보관된 대화",{exact:true}).waitFor();
    assert.equal(await sessionNav.getByRole("button", {name:literal, exact:true}).count(), 0);
    assert.equal((await page.request.put(archiveUrl, { headers, data:{archived:true} })).status(), 409);
    await stop();
    await start(new URL(base).port);
    await page.reload();
    await page.getByText("보관된 대화",{exact:true}).waitFor();
    await page.getByRole("button", {name:"보관함 보기"}).click();
    await sessionNav.getByRole("button", {name:literal, exact:true}).click();
    await page.locator(".conversation:visible header").getByText(linked.session.sectionLabel, {exact:true}).waitFor();
    assert.equal(await composer.inputValue(), "보관한 초안");
    await page.getByRole("button", {name:"일반 대화 보기"}).click();
    await scope.selectOption("body");
    await bodyQuery.fill(literal);
    await findBody.click();
    await searchDialog.getByRole("button").filter({hasText:/1턴.*질문/}).click();
    await page.locator("article:focus").waitFor();
    await page.getByRole("button", {name:"일반 대화 보기"}).waitFor();
    await openExport();
    const archivedFile = await readMarkdownDownload();
    assert.ok(archivedFile.content.includes(literal));
    await page.keyboard.press("Escape");
    await manageCurrent(page);
    await restore.click();
    await page.getByText("보관된 대화",{exact:true}).waitFor({state:"hidden"});
    await page.getByRole("button", {name:"일반 대화 보기"}).click();
    await sessionNav.getByRole("button", {name:literal, exact:true}).waitFor();
    assert.equal(await composer.inputValue(), "보관한 초안");
    await reachSidebar(page);
    await sectionList.click();
    const detach = sectionChats.getByRole("button", {name:"현재 대화의 섹션 연결 해제"});
    const oldChange = { sectionId: null, previousSectionId: selectedSectionId, sectionRevision: linked.session.sectionRevision };
    await detach.click();
    await sectionList.click();
    await relink.waitFor();
    await relink.click();
    await sectionList.click();
    await detach.waitFor();
    assert.equal((await page.request.put(sectionUrl, {headers, data:oldChange})).status(), 409);
    await detach.click();
    await sectionList.click();
    await relink.waitFor();
    await page.keyboard.press("Escape");
    await stop();
    await start(new URL(base).port);
    await page.reload();
    await sessionNav.getByRole("button", {name:literal, exact:true}).click();
    assert.equal(await composer.inputValue(), "보관한 초안");
    const detached = await (await page.request.get(`${base}/api/sessions/${later.id}`, {headers})).json();
    assert.equal(detached.session.sectionId, null);
    assert.deepEqual(detached.turns, beforeLink.turns);
    assert.deepEqual(pageErrors, []);
  },
);

test(
  "Markdown 답변의 서식·원문 전환과 클립보드 복사",
  { timeout: 60_000 },
  async (t) => {
    const { page, pageErrors } = await openBrowserWorkspace(t);
    await page.getByRole("button", { name: "첫 대화 시작" }).click();
    const composer = page.getByRole("textbox", { name: "메시지", exact: true });
    const code = '  const sample = "<sample>";\n  sample.trim();';
    const markdown = ["검토 메모", "", "## 결과", "", "- 목록과 `변수`", "", "> 인용", "",
      "| 항목 | 값 |", "| --- | --- |", "| 단계 | 확인 |", "", "~~~js", code, "~~~", "",
      "<script type=text/plain>sample</script>", "", "[제한](javascript:void(0))", "", "![사진](/sample.png)"].join("\n");
    await composer.fill(markdown);
    await page.getByRole("button", { name: "전송 ↑", exact: true }).click();
    const article = page.locator(".conversation:visible article").last();
    const reply = article.locator(".reply");
    await reply.getByRole("heading", { name:"결과" }).waitFor();
    assert.equal(await reply.locator("li code").textContent(), "변수");
    assert.equal(await reply.locator("blockquote").innerText(), "인용");
    await reply.getByRole("cell", { name:"확인" }).waitFor();
    assert.equal(await reply.locator("script,img,a").count(), 0);
    assert.equal(await reply.locator("pre code").textContent(), code);
    await reply.getByRole("button", {name:"코드 복사"}).click();
    await reply.getByText("복사했습니다.", {exact:true}).waitFor();
    assert.equal(await page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll("\r\n", "\n")), code);
    const markdownSource = `[mock] 수신한 메시지: ${markdown}`;
    await article.getByRole("button", {name:"답변 복사"}).click();
    await page.waitForFunction(async expected => (await navigator.clipboard.readText()).replaceAll("\r\n", "\n") === expected, markdownSource);
    await chooseReplyAction(article,"원문 보기");
    assert.equal(await reply.textContent(), markdownSource);
    await chooseReplyAction(article,"서식 보기");
    await reply.locator("pre code").waitFor();
    assert.deepEqual(pageErrors, []);
  },
);

test("섹션 ＋는 템플릿이 없을 때 한 번에 대화를 만들고 조회 실패 시 선택을 기다린다", async t => {
  const { page, token, base, pageErrors } = await openBrowserWorkspace(t);
  const project = await page.request.post(base + "/api/projects", {
    headers: { authorization: `Bearer ${token}` }, data: { name: "빈 프로젝트" },
  });
  assert.ok(project.ok());
  await page.reload();
  await page.getByRole("button", { name: "첫 대화 시작" }).click();
  const name = "빈 프로젝트 / 일반 대화 만들기";
  const trigger = page.getByRole("button", { name, exact: true });
  const choices = page.getByRole("dialog", { name, exact: true });
  const path = "**/chat-presets";
  const calls = [];
  page.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/sessions") calls.push(r.postDataJSON());
  });
  await page.route(path, route => route.fulfill({ status: 503, json: { error: "unavailable" } }));
  await trigger.click();
  await choices.getByRole("alert").waitFor();
  assert.equal(calls.length, 0);
  await page.keyboard.press("Escape");
  await trigger.and(page.locator(":focus")).waitFor();
  await page.unroute(path);

  let release;
  const deferred = new Promise(resolve => { release = resolve; });
  let loads = 0;
  await page.route(path, async route => {
    loads++;
    await deferred;
    await route.continue();
  });
  const original = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const requested = page.waitForRequest(path);
  await trigger.click();
  await requested;
  await trigger.press("Enter");
  assert.ok(!await choices.isVisible());
  release();
  await page.waitForFunction(id => sessionStorage.getItem("ags-session") !== id, original);
  assert.equal(loads, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(pageErrors, []);
});

async function postSendWorkspace(t) {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("교정할 부분을 정리해 주세요");
  const id = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const path = base + "/api/sessions/" + id;
  const retry = page.getByRole("button", {name:"기록 다시 확인", exact:true});
  const send = page.getByRole("button", {name:"전송 ↑", exact:true});
  const calls = {history:0, sends:0, documents:0};
  page.on("request", r => {
    if (r.isNavigationRequest()) calls.documents++;
    if (r.url() === path && r.method() === "GET") calls.history++;
    if (r.url() === path + "/chat") calls.sends++;
  });
  return {page, draft, path, retry, send, calls, pageErrors, token};
}

test("전송 후 저장 기록만 다시 확인하고 답변과 이어 쓰는 초안을 지킨다", {timeout:30_000}, async t => {
  const {page, draft, path, retry, send, calls, pageErrors} = await postSendWorkspace(t);
  let attempt = 0;
  const held = Promise.withResolvers();
  await page.route(path, async route => {
    if (++attempt === 1) return route.fulfill({status:503});
    if (attempt === 6) return held.resolve(route);
    const data = await (await route.fetch()).json();
    if (attempt === 2) data.turns = [null];
    if (attempt === 3) data.session.id = "another";
    if (attempt === 4) data.turns = [];
    if (attempt === 5) data.turns[0].workspaceReads = [{tool:"search_workspace", path:"", query:"교정", hits:[null]}];
    await route.fulfill({json:data});
  });
  await draft.press("Enter");
  const failed = page.getByRole("alert").filter({hasText:"저장 기록을 확인하지 못했습니다"});
  await failed.waitFor({timeout:5000});
  const reply = await page.locator(".reply").innerText();
  assert.match(reply, /교정할 부분/);
  await draft.fill("다음 질문 초안");
  assert.ok(await send.isDisabled());
  await draft.press("Enter");
  for (let i = 0; i < 4; i++) {
    await Promise.all([page.waitForResponse(path), retry.press("Enter")]);
    await failed.waitFor();
    assert.equal(await page.locator(".reply").innerText(), reply);
  }
  await retry.press("Enter");
  const route = await held.promise;
  assert.ok(await retry.isDisabled());
  await page.keyboard.press("Enter");
  await route.continue();
  await draft.and(page.locator(":focus")).waitFor();
  await page.keyboard.type(" 2026");
  assert.equal(await draft.inputValue(), "다음 질문 초안 2026");
  assert.equal(await retry.count(), 0);
  assert.ok(await send.isEnabled());
  assert.equal(await page.locator("article").count(), 1);
  assert.equal(await page.locator(".reply").innerText(), reply);
  await page.getByRole("heading", {name:/교정할 부분/}).waitFor();
  assert.deepEqual(calls, {history:6, sends:1, documents:0});
  assert.deepEqual(pageErrors, []);
});

for (const rejected of [false, true]) {
  test(`전송 ${rejected ? "거절" : "성공"} 후 이전 턴이 빠지거나 뒤바뀌면 답변을 지키고 다른 창의 새 턴도 복구한다`, {timeout:30_000}, async t => {
    const {page, draft, path, retry, send, calls, pageErrors, token} = await postSendWorkspace(t);
    const prior = [await draft.inputValue(), "두 번째 교정 의견"];
    for (const question of prior) {
      await draft.fill(question);
      await Promise.all([page.waitForResponse(path), send.click()]);
    }
    await page.getByRole("button", {name:"답변 복사", exact:true}).nth(1).waitFor();
    const previousReplies = await page.locator(".reply").allInnerTexts();
    // Another client can append a turn between the last known history and this send.
    const other = "다른 창에서 보낸 질문";
    const response = await page.request.post(path + "/chat", {
      headers:{authorization:"Bearer " + token}, data:{message:other},
    });
    assert.equal(response.status(), 200);
    if (rejected) await page.route(path + "/chat", r => r.fulfill({status:503}), {times:1});
    let attempt = 0;
    await page.route(path, async route => {
      const data = await (await route.fetch()).json();
      if (++attempt === 1) data.turns.shift();
      else [data.turns[0], data.turns[1]] = [data.turns[1], data.turns[0]];
      await route.fulfill({json:data});
    }, {times:2});
    const question = "이 창에서 보낸 질문";
    const next = rejected ? question : "다음 질문 초안";
    const sent = rejected ? [] : [question];
    await draft.fill(question);
    await send.click();
    const failed = page.getByRole("alert").filter({hasText:"저장 기록을 확인하지 못했습니다"});
    for (let i = 0; i < 2; i++) {
      await failed.waitFor({timeout:5000});
      assert.deepEqual(await page.locator(".user-message").allInnerTexts(), [...prior, ...sent]);
      assert.deepEqual((await page.locator(".reply").allInnerTexts()).slice(0, 2), previousReplies);
      if (!rejected && i === 0) await draft.fill(next);
      assert.equal(await draft.inputValue(), next);
      assert.ok(await send.isDisabled());
      await Promise.all([page.waitForResponse(path), retry.press("Enter")]);
    }
    await draft.and(page.locator(":focus")).waitFor();
    assert.deepEqual(await page.locator(".user-message").allInnerTexts(), [...prior, other, ...sent]);
    assert.equal(await draft.inputValue(), next);
    assert.ok(await send.isEnabled());
    if (rejected) assert.ok(await page.getByRole("alert").filter({hasText:"HTTP 503"}).isVisible());
    assert.deepEqual(calls, {history:5, sends:3, documents:0});
    assert.deepEqual(pageErrors, []);
  });
}

test("전송 후 지연된 기록 확인을 취소하고 좁은 화면에서 다음 초안의 편집 위치를 유지한다", {timeout:30_000}, async t => {
  const {page, draft, path, retry, send, calls, pageErrors} = await postSendWorkspace(t);
  await page.setViewportSize({width:320, height:568});
  await page.clock.install();
  const first = Promise.withResolvers();
  const next = Promise.withResolvers();
  let attempts = 0;
  await page.route(path, route => (++attempts === 1 ? first : next).resolve(route), {times:2});
  await draft.press("Enter");
  const previous = await first.promise;
  await draft.fill("다음 초안");
  await page.clock.fastForward(10000);
  await retry.waitFor({timeout:5000});
  assert.equal(await page.getByRole("button", {name:/중단/}).count(), 0);
  assert.ok(await send.isDisabled());
  assert.ok(await draft.and(page.locator(":focus")).isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const cancelled = page.waitForEvent("requestfailed", r => r === previous.request());
  await retry.click();
  await cancelled;
  const route = await next.promise;
  await draft.focus();
  await draft.evaluate(input => input.setSelectionRange(0,2));
  await page.clock.fastForward(10000);
  await retry.and(page.locator(':not([aria-disabled="true"])')).waitFor();
  await route.continue();
  await retry.waitFor({state:"hidden"});
  await page.keyboard.type("2026");
  assert.equal(await draft.inputValue(), "2026 초안");
  assert.ok(await send.isEnabled());
  assert.deepEqual(calls, {history:2, sends:1, documents:0});
  assert.deepEqual(pageErrors, []);
});

test("전송 거절 뒤 기록 확인도 실패하면 원래 오류와 미전송 질문을 유지한다", {timeout:30_000}, async t => {
  const {page, path, draft, retry, send, calls, pageErrors} = await postSendWorkspace(t);
  await page.route(path + "/chat", route => route.fulfill({status:503}), {times:1});
  await page.route(path, route => route.fulfill({status:502}), {times:1});
  await draft.press("Enter");
  await retry.waitFor();
  const error = page.getByRole("alert").filter({hasText:"HTTP 503"});
  assert.ok(await error.isVisible());
  assert.ok(await send.isDisabled());
  await retry.click();
  await retry.waitFor({state:"hidden"});
  assert.ok(await error.isVisible());
  assert.equal(await draft.inputValue(), "교정할 부분을 정리해 주세요");
  assert.equal(await page.locator("article").count(), 0);
  assert.ok(await send.isEnabled());
  assert.deepEqual(calls, {history:2, sends:1, documents:0});
  assert.deepEqual(pageErrors, []);
});

test("기록 확인 중 대화를 전환하면 재시도를 취소하고 돌아왔을 때 저장된 제목과 답변을 읽는다", {timeout:30_000}, async t => {
  const {page, path, draft, retry, calls, pageErrors} = await postSendWorkspace(t);
  const held = Promise.withResolvers();
  let attempt = 0;
  await page.route(path, route => ++attempt === 1 ? route.fulfill({status:503}) : held.resolve(route), {times:2});
  await draft.press("Enter");
  await retry.waitFor();
  await draft.fill("교정 뒤에 이어 쓸 초안");
  await retry.click();
  const previous = await held.promise;
  const cancelled = page.waitForEvent("requestfailed", r => r === previous.request());
  await page.getByRole("button", {name:"＋ 새 대화", exact:true}).click();
  await cancelled;
  await draft.fill("두 번째 대화");
  assert.equal(await page.locator("article").count(), 0);
  await page.locator(".session-link:not([aria-current])").click();
  await page.locator(".reply").filter({hasText:"교정할 부분"}).waitFor();
  assert.equal(await draft.inputValue(), "교정 뒤에 이어 쓸 초안");
  assert.equal(await page.locator(".conversation h2").innerText(), "교정할 부분을 정리해 주세요");
  assert.deepEqual(calls, {history:3, sends:1, documents:0});
  assert.deepEqual(pageErrors, []);
});

async function conversationHistoryWorkspace(t) {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("기록에 남긴 질문");
  const id = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const path = base + "/api/sessions/" + id;
  await Promise.all([page.waitForResponse(path), draft.press("Enter")]);
  await page.getByRole("button", {name:"답변 복사", exact:true}).waitFor();
  await draft.fill("아직 보내지 않은 초안");
  const retry = page.getByRole("button", {name:"대화 내용 다시 불러오기", exact:true});
  const reads = {history:0, sessions:0, providers:0, documents:0, writes:0};
  page.on("request", request => {
    if (request.isNavigationRequest()) reads.documents++;
    if (request.url() === path) reads.history++;
    if (request.url() === base + "/api/sessions") reads.sessions++;
    if (request.url() === base + "/api/providers") reads.providers++;
    if (request.method() === "POST" && [path + "/context-preview", base + "/api/sessions/presence"].includes(request.url())) return;
    if (request.method() !== "GET") reads.writes++;
  });
  return {page, path, id, draft, retry, reads, pageErrors};
}

test("대화 기록의 폴더 조회 근거가 잘못되면 초안을 유지하고 원본 식별자가 없는 이전 기록도 다시 읽는다", {timeout:30_000}, async t => {
  const {page, path, id, draft, retry, reads, pageErrors} = await conversationHistoryWorkspace(t);
  const hit = {path:"교정.md", line:2, version:"a".repeat(64)};
  const search = {tool:"search_workspace", path:"", query:"교정", matched:true};
  const file = {tool:"read_file", path:hit.path, version:hit.version, start:4, end:6};
  const invalid = [
    {workspaceReads:[null]},
    {workspaceReads:{}},
    {workspaceReads:[{...search, hits:[hit, {path:"후보.md", line:1}]}]},
    {workspaceReads:[{...search, hit:{...hit, line:0}}]},
    {workspaceReads:[{...search, hits:{}}]},
    {workspaceReads:[{...search, matched:"false"}]},
    {workspaceReads:[{...file, end:3}]},
    {workspaceReads:[{...file, version:"not-a-version"}]},
    {workspaceReads:[{...file, path:42}]},
    {workspaceReads:[{tool:"list_entries", path:"", count:-1}]},
    {workspaceReads:[{tool:"other", path:""}]},
    {workspaceReads:[file], workspaceSource:{project:id, rootKey:null}},
    {workspaceReads:[file], workspaceSource:{project:"bad", rootKey:"b".repeat(64)}},
  ];
  let attempt = 0;
  await page.route(path, async route => {
    const data = await (await route.fetch()).json();
    const first = data.turns[0];
    if (attempt < invalid.length) Object.assign(first, invalid[attempt++]);
    else {
      first.workspaceReads = [search, file];
      data.turns.push({...first, id:crypto.randomUUID(), workspaceReads:[{...search, hit}]},
        {...first, id:crypto.randomUUID(), workspaceReads:[{tool:"list_entries", path:"", failed:true}]});
    }
    await route.fulfill({json:data});
  });
  await page.reload();
  const failed = page.getByRole("alert").filter({hasText:"대화 내용을 불러오지 못했습니다"});
  for (let i = 0; i < invalid.length; i++) {
    await failed.waitFor({timeout:5000}).catch(error => {
      assert.deepEqual(pageErrors, []);
      throw error;
    });
    assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
    assert.ok(await page.getByRole("button", {name:"전송 ↑"}).isDisabled());
    assert.equal(await page.locator(".reply").count(), 0);
    await Promise.all([page.waitForResponse(path), retry.press("Enter")]);
  }
  await draft.and(page.locator(":focus")).waitFor();
  const sources = page.getByRole("region", {name:"답변 근거"});
  await sources.first().getByText(/이전 조회 기록/).waitFor();
  assert.match(await sources.first().innerText(), /교정\.md · 4–6줄/);
  assert.match(await sources.last().innerText(), /교정\.md · 2줄/);
  assert.equal(await sources.getByRole("button").count(), 0);
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  assert.ok(await page.getByRole("button", {name:"전송 ↑"}).isEnabled());
  assert.deepEqual(reads, {history:invalid.length + 1, sessions:1, providers:1, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("열린 대화의 조회가 404여도 삭제가 확인되지 않으면 초안을 지키고 재시도 때 이전 확인을 취소한다", {timeout:30_000}, async t => {
  const {page, path, id, draft, retry, reads, pageErrors} = await conversationHistoryWorkspace(t);
  const url = new URL("/api/sessions/presence", path).href;
  const held = Promise.withResolvers();
  const checks = [];
  await page.clock.install();
  await page.route(path, route => route.fulfill({status:404, json:{error:"unknown_session"}}), {times:4});
  await page.route(url, route => {
    checks.push(route.request().postDataJSON());
    if (checks.length === 1) return route.continue();
    if (checks.length === 2) return route.fulfill({status:503});
    if (checks.length === 3) return route.fulfill({json:{sessions:[{id:"other", exists:false}]}});
    return held.resolve(route);
  });
  await page.reload();
  const alert = page.getByRole("alert").filter({hasText:"대화 내용을 불러오지 못했습니다"});
  await alert.or(page.getByRole("button", {name:"첫 대화 시작"})).waitFor();
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), "ags-draft:" + id), "아직 보내지 않은 초안");
  for (let i = 0; i < 3; i++) {
    await alert.waitFor({timeout:5000});
    assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), id);
    assert.ok(await page.getByRole("button", {name:"전송 ↑"}).isDisabled());
    await Promise.all([page.waitForResponse(path), retry.press("Enter")]);
  }
  const previous = await held.promise;
  await page.clock.fastForward(10_000);
  await page.getByText("대화 내용을 기다리고 있습니다.", {exact:true}).waitFor();
  const cancelled = page.waitForEvent("requestfailed", request => request === previous.request());
  await retry.press("Enter");
  await cancelled;
  await page.locator(".reply").filter({hasText:"기록에 남긴 질문"}).waitFor();
  await previous.fulfill({json:{sessions:[{id, exists:false}]}});
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), "ags-draft:" + id), "아직 보내지 않은 초안");
  assert.deepEqual(checks, Array(4).fill({ids:[id]}));
  assert.deepEqual(reads, {history:5, sessions:1, providers:1, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("열린 대화의 전송이 404여도 서버에 남아 있으면 초안을 보존하고 자동으로 재전송하지 않는다", {timeout:30_000}, async t => {
  const {page, path, id, draft, reads, pageErrors} = await conversationHistoryWorkspace(t);
  const url = new URL("/api/sessions/presence", path).href;
  const checks = [];
  page.on("request", request => {
    if (request.url() === url) checks.push(request.postDataJSON());
  });
  await page.route(path + "/chat", route => route.fulfill({status:404, json:{error:"unknown_session"}}));
  await draft.press("Enter");
  await page.getByRole("alert").filter({hasText:"대화 상태를 확인하지 못했습니다"}).waitFor({timeout:5000});
  await page.getByRole("button", {name:"전송 ↑", disabled:false}).waitFor();
  assert.deepEqual(checks, [{ids:[id]}]);
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), id);
  assert.deepEqual(reads, {history:1, sessions:0, providers:0, documents:0, writes:1});
  assert.deepEqual(pageErrors, []);
});

test("대화 존재 확인은 요청한 ID의 상태만 반환하고 인증·형식·개수를 확인한다", async t => {
  const {page, base, token} = await openBrowserWorkspace(t);
  const path = base + "/api/sessions";
  const url = path + "/presence";
  const headers = {authorization:"Bearer " + token};
  const {id} = await (await page.request.post(path, {headers})).json();
  const absent = "00000000-0000-4000-8000-000000000000";
  const data = {ids:[absent, id]};
  assert.equal((await page.request.post(url, {data})).status(), 401);
  assert.equal((await page.request.get(url, {headers})).status(), 405);
  for (const payload of [{}, {ids:[]}, {ids:[null]}, {ids:["bad"]}, {ids:[id, id]}, {ids:[id], draft:"제외"},
    {ids:Array.from({length:129}, () => crypto.randomUUID())}]) {
    assert.equal((await page.request.post(url, {headers, data:payload})).status(), 400);
  }
  const check = async () => {
    const response = await page.request.post(url, {headers, data});
    assert.equal(response.status(), 200);
    assert.deepEqual(await response.json(), {sessions:[{id:absent, exists:false}, {id, exists:true}]});
  };
  await check();
  assert.ok((await page.request.put(path + "/" + id + "/archive", {headers, data:{archived:true}})).ok());
  await check();
});

test("초안 정리 전에 누락 확인이 실패하면 선택을 지키고 늦은 요청은 재시도 때 취소한다", {timeout:30_000}, async t => {
  const {page, path, id, draft, reads, pageErrors} = await conversationHistoryWorkspace(t);
  const url = new URL("/api/sessions", path).href;
  await page.clock.install();
  const held = Promise.withResolvers();
  const invalid = [
    {status:503}, {json:{sessions:[]}}, {json:{sessions:[{id, exists:"false"}]}},
    {json:{sessions:[{id:"other", exists:false}]}}, {json:{sessions:[{id, exists:true}]}}
  ];
  let attempts = 0;
  await page.route(url, route => route.fulfill({json:[]}), {times:invalid.length + 1});
  await page.route(url + "/presence", route => {
    const reply = invalid[attempts++];
    return reply ? route.fulfill(reply) : held.resolve(route);
  });
  await page.reload();
  const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
  const error = page.getByRole("alert").filter({hasText:"대화 목록"});
  for (let i = 0; i < invalid.length; i++) {
    await error.waitFor({timeout:5000});
    assert.equal(attempts, i + 1);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), id);
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key), "ags-draft:" + id), "아직 보내지 않은 초안");
    assert.equal(reads.history, 0);
    await retry.press("Enter");
  }
  const previous = await held.promise;
  await page.clock.fastForward(10_000);
  await page.getByRole("status").filter({hasText:"대화 목록을 기다리고 있습니다"}).waitFor();
  const cancelled = page.waitForEvent("requestfailed", request => request === previous.request());
  await retry.press("Enter");
  await cancelled;
  await page.locator(".reply").filter({hasText:"기록에 남긴 질문"}).waitFor();
  await previous.fulfill({json:{sessions:[{id, exists:false}]}});
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  assert.equal(attempts, invalid.length + 1);
  assert.deepEqual(reads, {history:1, sessions:invalid.length + 2, providers:1, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("대화 존재 확인의 마지막 묶음이 실패해도 앞선 초안을 지우지 않는다", {timeout:30_000}, async t => {
  const {page, base, pageErrors} = await openBrowserWorkspace(t);
  const url = base + "/api/sessions/presence";
  const batches = [];
  await page.route(url, route => {
    batches.push(route.request().postDataJSON().ids.length);
    return batches.length === 2 ? route.fulfill({status:503}) : route.continue();
  });
  await page.evaluate(() => {
    for (let i = 0; i < 129; i++) sessionStorage.setItem("ags-draft:" + crypto.randomUUID(), "복원 전 메모");
    sessionStorage.setItem("ags-draft:media:image:", "대화 없이 시작한 초안");
  });
  const count = () => page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith("ags-draft:")).length);
  await page.reload();
  await page.getByRole("alert").filter({hasText:"대화 목록"}).waitFor();
  assert.equal(await count(), 130);
  await page.getByRole("button", {name:"다시 불러오기", exact:true}).click();
  await page.getByRole("button", {name:"첫 대화 시작"}).waitFor();
  assert.deepEqual(batches, [128, 1, 128, 1]);
  assert.equal(await count(), 1);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-draft:media:image:")), "대화 없이 시작한 초안");
  assert.deepEqual(pageErrors, []);
});

test("마지막 대화를 API로 삭제한 뒤 정상적인 빈 목록을 받으면 해당 초안을 정리한다", {timeout:30_000}, async t => {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  const start = page.getByRole("button", {name:"첫 대화 시작"});
  await start.click();
  await page.getByRole("textbox", {name:"메시지", exact:true}).fill("삭제할 대화의 초안");
  const id = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const key = "ags-draft:" + id;
  assert.equal(await page.evaluate(k => sessionStorage.getItem(k), key), "삭제할 대화의 초안");
  const path = base + "/api/sessions/" + id;
  const headers = {authorization:"Bearer " + token};
  const {confirmation} = await (await page.request.post(path + "/delete-preview", {headers})).json();
  assert.ok((await page.request.delete(path, {headers, data:{confirmation}})).ok());
  const [check] = await Promise.all([page.waitForResponse(base + "/api/sessions/presence"), page.reload()]);
  assert.deepEqual(await check.json(), {sessions:[{id, exists:false}]});
  await start.waitFor();
  assert.equal(await page.evaluate(k => sessionStorage.getItem(k), key), null);
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.deepEqual(pageErrors, []);
});

test("겹치거나 형식이 잘못된 대화 항목은 본문을 열기 전에 목록만 다시 확인한다", {timeout:30_000}, async t => {
  const {page, path, draft, reads, pageErrors} = await conversationHistoryWorkspace(t);
  const url = new URL("/api/sessions", path).href;
  const invalid = [
    {id:""}, {id:"not-an-id"}, {title:42}, {archived:"false"}, {preset:"unknown"},
    {provider:"voyage"}, {model:1}, {sectionRevision:-1}, {sectionName:{}}, {projectId:"bad-id"}
  ];
  let attempt = 0;
  await page.route(url, async route => {
    const response = await route.fetch();
    const [row] = await response.json();
    const current = attempt++;
    const json = current === 0 ? [row, row] : [{...row, ...invalid[current - 1]}];
    await route.fulfill({json});
  }, {times:invalid.length + 1});
  await page.reload();
  const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
  for (let i = 0; i <= invalid.length; i++) {
    await retry.and(page.locator(":focus")).waitFor({timeout:5000});
    assert.equal(attempt, i + 1);
    assert.equal(reads.history, 0);
    assert.equal(await draft.count(), 0);
    await retry.press("Enter");
  }
  await page.locator(".reply").filter({hasText:"기록에 남긴 질문"}).waitFor();
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  assert.deepEqual(reads, {history:1, sessions:invalid.length + 2, providers:1, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("모델 목록이 늦어도 기존 답변과 초안을 열고 좁은 화면에서 편집 위치를 지킨다", {timeout:30_000}, async t => {
  const {page, path, draft, reads, pageErrors} = await conversationHistoryWorkspace(t);
  await page.setViewportSize({width:320, height:568});
  await page.clock.install();
  const held = Promise.withResolvers();
  await page.route(new URL("/api/providers", path).href, route => held.resolve(route), {times:1});
  await page.reload();
  let previews = 0;
  page.on("request", request => {
    if (request.url() === path + "/context-preview") previews++;
  });
  const route = await held.promise;
  await page.locator(".reply").filter({hasText:"기록에 남긴 질문"}).waitFor({timeout:5000});
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  await draft.fill("수정 중인 초안");
  await draft.evaluate(el => {
    el.form.requestSubmit();
    el.setSelectionRange(1, 4);
  });
  await page.clock.fastForward(10_000);
  const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
  await retry.waitFor();
  assert.ok(await page.getByText(/모델 목록을 기다리고/).isVisible());
  assert.ok(await retry.evaluate(button => {
    const rect = button.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
  }));
  const send = page.getByRole("button", {name:"전송 ↑"});
  assert.ok(await send.isDisabled());
  assert.ok(await draft.evaluate(el => el === document.activeElement));
  assert.equal(previews, 0);
  const estimate = page.waitForRequest(path + "/context-preview");
  await route.continue();
  await retry.waitFor({state:"hidden"});
  assert.ok(await send.isEnabled());
  assert.equal(await draft.inputValue(), "수정 중인 초안");
  assert.deepEqual(await draft.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, 1, 4]);
  await page.clock.fastForward(1000);
  await estimate;
  assert.equal(previews, 1);
  assert.deepEqual(reads, {history:1, sessions:1, providers:1, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("대화 내용과 모델 목록이 함께 실패하면 각각 다시 읽고 두 응답 모두 확인한 뒤 전송을 연다", {timeout:30_000}, async t => {
  const {page, path, draft, retry, reads, pageErrors} = await conversationHistoryWorkspace(t);
  await page.route(path, route => route.fulfill({status:503}), {times:1});
  await page.route(new URL("/api/providers", path).href, route => route.fulfill({json:[]}), {times:1});
  await page.reload();
  const models = page.getByRole("button", {name:"다시 불러오기", exact:true});
  await models.waitFor();
  await retry.waitFor({timeout:5000});
  assert.ok(await draft.isDisabled());
  await retry.click();
  await page.locator(".reply").filter({hasText:"기록에 남긴 질문"}).waitFor();
  assert.ok(await draft.isEnabled());
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  const send = page.getByRole("button", {name:"전송 ↑"});
  assert.ok(await send.isDisabled());
  assert.equal(reads.providers, 1);
  await models.click();
  await models.waitFor({state:"hidden"});
  assert.ok(await send.isEnabled());
  assert.deepEqual(reads, {history:2, sessions:1, providers:2, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("잘못된 모델 목록을 다시 읽어 연결 끊김을 확인해도 초안을 보내지 않는다", {timeout:30_000}, async t => {
  const {page, path, draft, reads, pageErrors} = await conversationHistoryWorkspace(t);
  const provider = {id:"mock", defaultModel:""};
  let attempts = 0;
  await page.route(new URL("/api/providers", path).href, route =>
    route.fulfill({json:[{...provider, enabled:++attempts === 1 ? "false" : false}]}));
  await page.reload();
  const retry = page.getByRole("button", {name:"다시 불러오기", exact:true});
  await retry.waitFor({timeout:5000});
  await page.locator(".reply").filter({hasText:"기록에 남긴 질문"}).waitFor();
  const warning = page.getByText(/연결을 확인하거나 다른 모델/);
  assert.equal(await warning.count(), 0);
  await draft.press("Enter");
  await retry.click();
  await warning.waitFor();
  assert.ok(await page.getByRole("button", {name:"등록 모델 선택"}).isEnabled());
  assert.ok(await page.getByRole("button", {name:"전송 ↑"}).isDisabled());
  await draft.press("Enter");
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  assert.deepEqual(reads, {history:1, sessions:1, providers:2, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("대화 내용 조회 실패와 불완전한 응답을 같은 창에서 복구하고 초안으로 돌아온다", {timeout:30_000}, async t => {
  const {page, path, id, draft, retry, reads, pageErrors} = await conversationHistoryWorkspace(t);
  const held = Promise.withResolvers();
  let attempt = 0;
  await page.route(path, route => {
    if (++attempt === 1) return route.fulfill({status:503});
    if (attempt === 2) return route.fulfill({json:{session:{id, title:"교정"}, turns:[null]}});
    if (attempt === 3) return route.fulfill({json:{session:{id:"another", title:"교정"}, turns:[]}});
    return held.resolve(route);
  });
  await page.reload();
  const error = page.getByRole("alert").filter({hasText:"대화 내용을 불러오지 못했습니다"});
  await error.waitFor({timeout:5000});
  await retry.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  await page.setViewportSize({width:568, height:320});
  assert.ok(await retry.evaluate(button => {
    const viewport = button.closest(".messages").getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    return rect.top >= viewport.top + 4 && rect.bottom <= viewport.bottom - 4;
  }), "낮은 창에서도 재시도 버튼의 초점 테두리가 보여야 한다");
  await page.setViewportSize({width:1280, height:800});
  for (let i = 0; i < 2; i++) {
    await Promise.all([page.waitForResponse(path), retry.press("Enter")]);
    await error.waitFor();
    await retry.and(page.locator(":focus")).waitFor();
  }
  await retry.press("Enter");
  const route = await held.promise;
  assert.ok(await retry.isDisabled());
  assert.ok(await page.getByRole("button", {name:"전송 ↑"}).isDisabled());
  await page.keyboard.press("Enter");
  await route.continue();
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  await page.keyboard.type(" 2026");
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안 2026");
  await page.locator(".user-message").filter({hasText:"기록에 남긴 질문"}).waitFor();
  assert.equal(await retry.count(), 0);
  assert.equal(await error.count(), 0);
  assert.deepEqual(reads, {history:4, sessions:1, providers:1, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("좁은 화면에서 늦은 대화 내용을 다시 읽으면 이전 요청을 취소하고 다른 곳의 초점을 지킨다", {timeout:30_000}, async t => {
  const {page, path, draft, retry, reads, pageErrors} = await conversationHistoryWorkspace(t);
  await page.setViewportSize({width:320, height:568});
  await page.clock.install();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  let attempts = 0;
  await page.route(path, route => (++attempts === 1 ? first : second).resolve(route), {times:2});
  await page.reload();
  const previous = await first.promise;
  await draft.waitFor();
  await page.clock.fastForward(5000);
  assert.equal(await retry.count(), 0);
  await page.clock.fastForward(5000);
  await retry.waitFor({timeout:5000});
  assert.ok(await page.locator(".messages").evaluate(el => el.scrollWidth <= el.clientWidth));
  const cancelled = page.waitForEvent("requestfailed", r => r === previous.request());
  await retry.click();
  await cancelled;
  const route = await second.promise;
  const sidebar = page.getByRole("button", {name:"대화 목록 열기"});
  await sidebar.focus();
  await page.clock.fastForward(10000);
  await page.getByText("대화 내용을 기다리고 있습니다.", {exact:true}).waitFor();
  await route.continue();
  await page.locator(".user-message").waitFor();
  assert.ok(await sidebar.and(page.locator(":focus")).isVisible());
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  assert.equal(await page.locator(".user-message").innerText(), "기록에 남긴 질문");
  assert.deepEqual(reads, {history:2, sessions:1, providers:1, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("대화 내용을 읽다가 다른 대화로 이동하면 요청을 취소하고 본문 검색으로 복귀한다", {timeout:30_000}, async t => {
  const {page, path, draft, retry, pageErrors} = await conversationHistoryWorkspace(t);
  const held = Promise.withResolvers();
  await page.route(path, route => held.resolve(route), {times:1});
  await page.reload();
  const previous = await held.promise;
  const cancelled = page.waitForEvent("requestfailed", r => r === previous.request());
  await page.getByRole("button", {name:"＋ 새 대화", exact:true}).click();
  await cancelled;
  await draft.fill("두 번째 대화의 초안");
  await page.getByRole("combobox", {name:"대화 검색 범위"}).selectOption("body");
  const query = page.getByRole("searchbox", {name:"본문 검색어"});
  await query.fill("기록에 남긴 질문");
  await query.press("Enter");
  const results = page.getByRole("dialog", {name:"대화 본문 검색"});
  await page.route(path, route => route.fulfill({status:503}), {times:1});
  await results.getByRole("button").filter({hasText:/1턴.*질문/}).first().click();
  await retry.press("Enter");
  await page.locator("article:focus .user-message").waitFor();
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  assert.deepEqual(pageErrors, []);
});

test("열린 대화의 본문 검색을 갱신할 때 다른 대화의 답변을 거부하고 같은 턴으로 복귀한다", {timeout:30_000}, async t => {
  const {page, path, draft, reads, pageErrors} = await conversationHistoryWorkspace(t);
  await page.getByRole("combobox", {name:"대화 검색 범위"}).selectOption("body");
  const query = page.getByRole("searchbox", {name:"본문 검색어"});
  const results = page.getByRole("dialog", {name:"대화 본문 검색"});
  async function findQuestion() {
    await query.fill("기록에 남긴 질문");
    await query.press("Enter");
    const hit = results.getByRole("button").filter({hasText:/1턴.*질문/}).first();
    await Promise.all([page.waitForResponse(path), hit.click()]);
  }
  await page.route(path, async route => {
    const data = await (await route.fetch()).json();
    data.session.id = crypto.randomUUID();
    data.turns[0].reply = "다른 대화의 답변";
    await route.fulfill({json:data});
  }, {times:1});
  const notice = page.getByText("대화 내용을 갱신하지 못했습니다. 본문을 다시 검색하세요.");
  await findQuestion();
  await notice.waitFor({timeout:5000});
  assert.match(await page.locator(".reply").innerText(), /기록에 남긴 질문/);
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  await findQuestion();
  await notice.waitFor({state:"hidden"});
  await page.locator("article:focus .user-message").waitFor();
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  assert.deepEqual(reads, {history:2, sessions:0, providers:0, documents:0, writes:2});
  assert.deepEqual(pageErrors, []);
});

async function remoteAnswerWorkspace(t, clock = false) {
  const workspace = await conversationHistoryWorkspace(t);
  const {page, path} = workspace;
  if (clock) await page.clock.install();
  const first = Promise.withResolvers();
  let snapshot;
  await page.route(path, async route => {
    if (snapshot) return first.resolve(route);
    snapshot = await (await route.fetch()).json();
    snapshot.turns[0].status = "streaming";
    snapshot.turns[0].reply = "다른 창에서 작성 중";
    await route.fulfill({json:snapshot});
  });
  await page.reload();
  const refresh = await first.promise;
  await page.getByText("응답 중", {exact:true}).waitFor();
  return {...workspace, snapshot, refresh};
}

test("다른 창의 답변 갱신은 진행 중인 턴이 빠지거나 잘못된 기록을 건너뛰고 완료될 때까지 전송을 막는다", {timeout:30_000}, async t => {
  const {page, path, draft, reads, pageErrors, snapshot, refresh} = await remoteAnswerWorkspace(t);
  await page.setViewportSize({width:320, height:568});
  const send = page.getByRole("button", {name:"전송 ↑"});
  const notice = page.getByText("답변을 갱신하지 못했습니다. 자동으로 다시 확인합니다.");
  const next = Promise.withResolvers();
  let attempts = 0;
  await page.route(path, route => {
    if (++attempts === 1) return route.fulfill({json:{...snapshot, turns:[null]}});
    if (attempts === 2) return route.fulfill({json:{...snapshot, turns:[...snapshot.turns, ...snapshot.turns]}});
    if (attempts === 3) return route.fulfill({json:{...snapshot, turns:[{
      ...snapshot.turns[0], reply:"잘못된 근거가 있는 답변", status:"completed",
      workspaceReads:[{tool:"search_workspace", path:"", query:"교정", hits:[{path:"후보.md", line:1}]}],
    }]}});
    return next.resolve(route);
  });
  await refresh.fulfill({json:{...snapshot, turns:[]}});
  await notice.waitFor({timeout:5000});
  assert.ok(await notice.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight && el.scrollWidth <= el.clientWidth));
  assert.equal(await page.locator(".reply").count(), 1);
  assert.ok(await send.isDisabled());
  const last = await next.promise;
  assert.equal(await page.locator(".reply").innerText(), "다른 창에서 작성 중");
  await draft.fill("확인 중에 이어 쓴 초안");
  await draft.press("Enter");
  await last.continue();
  await page.getByRole("button", {name:"답변 복사", exact:true}).waitFor();
  assert.equal(await notice.count(), 0);
  assert.ok(await send.isEnabled());
  assert.equal(await draft.inputValue(), "확인 중에 이어 쓴 초안");
  assert.deepEqual(reads, {history:6, sessions:1, providers:1, documents:1, writes:0});
  assert.deepEqual(pageErrors, []);
});

test("다른 창의 답변 갱신이 느려도 조회를 겹치지 않고 대화를 떠날 때 취소한다", {timeout:30_000}, async t => {
  const {page, draft, reads, refresh, pageErrors} = await remoteAnswerWorkspace(t, true);
  await page.clock.fastForward(1800);
  await draft.fill("갱신 중에도 쓰는 초안");
  assert.equal(reads.history, 2);
  const cancelled = page.waitForEvent("requestfailed", request => request === refresh.request());
  await page.getByRole("button", {name:"＋ 새 대화", exact:true}).click();
  await cancelled;
  await draft.fill("다른 대화의 초안");
  await refresh.fulfill({status:404, json:{error:"unknown_session"}});
  assert.equal(await draft.inputValue(), "다른 대화의 초안");
  assert.equal(await page.locator(".reply").count(), 0);
  assert.deepEqual(pageErrors, []);
});

test("대화 내용 복구 후 진행 중인 답변이 끝나야 초안을 보낼 수 있다", {timeout:30_000}, async t => {
  const {page, path, draft, retry, reads, pageErrors} = await conversationHistoryWorkspace(t);
  const held = Promise.withResolvers();
  let attempt = 0;
  await page.route(path, async route => {
    if (++attempt === 1) return route.fulfill({status:503});
    if (attempt === 2) {
      const data = await (await route.fetch()).json();
      data.turns[0].status = "streaming";
      data.turns[0].reply = "진행 중인 답변";
      return route.fulfill({json:data});
    }
    held.resolve(route);
  });
  await page.reload();
  await retry.click();
  const refresh = await held.promise;
  await page.getByText("응답 중", {exact:true}).waitFor();
  const send = page.getByRole("button", {name:"전송 ↑"});
  assert.ok(await send.isDisabled());
  await draft.press("Enter");
  await refresh.continue();
  await page.getByRole("button", {name:"답변 복사", exact:true}).waitFor();
  assert.ok(await send.isEnabled());
  assert.equal(await draft.inputValue(), "아직 보내지 않은 초안");
  assert.equal(reads.writes, 0);
  assert.deepEqual(pageErrors, []);
});

async function sidebarCatalogWorkspace(t) {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("이어서 쓸 초안");
  const path = base + "/api/projects";
  const created = await page.request.post(path, {headers:{authorization:"Bearer " + token}, data:{name:"교정"}});
  assert.ok(created.ok());
  const retry = page.getByRole("button", {name:"프로젝트 목록 다시 불러오기"});
  const section = page.getByRole("button", {name:"교정 / 일반 대화 만들기", exact:true});
  const reads = {projects:0, sessions:0, providers:0, writes:0, documents:0};
  page.on("request", req => {
    if (req.isNavigationRequest()) reads.documents++;
    // Restoring or editing a draft schedules a read-only context estimate.
    if (req.method() === "POST" && /^\/api\/sessions\/[a-f0-9-]{36}\/context-preview$/.test(new URL(req.url()).pathname)) return;
    if (req.method() !== "GET") reads.writes++;
    if (req.url() === path) reads.projects++;
    if (req.url() === base + "/api/sessions") reads.sessions++;
    if (req.url() === base + "/api/providers") reads.providers++;
  });
  return {page, path, draft, retry, section, reads, pageErrors};
}

test("사이드바 프로젝트 목록 실패 후 빈 섹션만 복구하고 쓰던 대화와 초안을 유지한다", {timeout:30_000}, async t => {
  const {page, path, draft, retry, section, reads, pageErrors} = await sidebarCatalogWorkspace(t);
  let attempts = 0;
  await page.route(path, route => {
    if (++attempts === 1) return route.fulfill({status:503});
    if (attempts === 2) return route.fulfill({json:{projects:[]}});
    if (attempts === 3) return route.fulfill({json:{projects:[], sections:[null]}});
    return route.continue();
  });
  await page.reload();
  assert.equal(await draft.inputValue(), "이어서 쓸 초안");
  await draft.fill("계속 작성한 초안");
  assert.equal(await section.count(), 0);
  const sidebar = page.locator("aside");
  await sidebar.getByRole("alert").filter({hasText:"프로젝트 목록"}).waitFor();
  assert.ok(await draft.and(page.locator(":focus")).isVisible());
  for (let i = 0; i < 2; i++) {
    await Promise.all([page.waitForResponse(path), retry.press("Enter")]);
    await sidebar.getByRole("alert").filter({hasText:"프로젝트 목록"}).waitFor();
    await retry.and(page.locator(":focus")).waitFor();
  }
  await page.keyboard.press("Enter");
  await section.waitFor();
  await page.getByRole("searchbox", {name:"대화 목록 검색"}).and(page.locator(":focus")).waitFor();
  assert.equal(await sidebar.getByRole("alert").count(), 0);
  assert.equal(await retry.count(), 0);
  assert.equal(await draft.inputValue(), "계속 작성한 초안");
  assert.deepEqual(reads, {projects:4, sessions:1, providers:1, writes:0, documents:1});
  assert.deepEqual(pageErrors, []);
});

test("좁은 사이드바에서 지연된 프로젝트 목록을 다시 읽고 이전 응답을 무시한다", {timeout:30_000}, async t => {
  const {page, path, draft, retry, section, reads, pageErrors} = await sidebarCatalogWorkspace(t);
  await page.setViewportSize({width:320, height:568});
  await page.clock.install();
  const held = Promise.withResolvers();
  await page.route(path, route => held.resolve(route), {times:1});
  await page.reload();
  const route = await held.promise;
  await draft.waitFor();
  await openSidebar(page);
  await page.clock.fastForward(10000);
  await page.getByRole("status").filter({hasText:"프로젝트 목록을 기다리고 있습니다"}).waitFor();
  assert.ok(await page.locator("aside").evaluate(el => el.scrollWidth <= el.clientWidth));
  const cancelled = page.waitForEvent("requestfailed", request => request === route.request());
  await retry.click();
  await cancelled;
  await section.waitFor();
  await route.fulfill({json:{projects:[], sections:[]}});
  assert.ok(await section.isVisible());
  await closeSidebar(page);
  assert.equal(await draft.inputValue(), "이어서 쓸 초안");
  assert.deepEqual(reads, {projects:2, sessions:1, providers:1, writes:0, documents:1});
  assert.deepEqual(pageErrors, []);
});

test("작업 패널에서 먼저 읽은 프로젝트 목록을 유지하고 사이드바 재시도를 끝낸다", {timeout:30_000}, async t => {
  const {page, path, draft, retry, section, reads, pageErrors} = await sidebarCatalogWorkspace(t);
  const held = Promise.withResolvers();
  let attempts = 0;
  await page.route(path, route => {
    if (++attempts === 1) return route.abort("failed");
    if (attempts === 2) return held.resolve(route);
    return route.continue();
  });
  await page.reload();
  await draft.waitFor();
  await retry.click();
  const route = await held.promise;
  const cancelled = page.waitForEvent("requestfailed", request => request === route.request());
  await page.getByRole("status").filter({hasText:"프로젝트 목록을 다시 읽고 있습니다"}).waitFor();
  assert.ok(await retry.isDisabled());
  await page.keyboard.press("Enter");
  await page.getByRole("button", {name:/^작업 패널 /}).click();
  await page.locator(".project-breadcrumb").filter({hasText:"교정"}).waitFor();
  await cancelled;
  await route.fulfill({json:{projects:[], sections:[]}});
  await section.waitFor();
  assert.equal(await retry.count(), 0);
  assert.equal(await draft.inputValue(), "이어서 쓸 초안");
  assert.deepEqual(reads, {projects:3, sessions:1, providers:1, writes:0, documents:1});
  assert.deepEqual(pageErrors, []);
});

test("사이드바에서 빈 섹션에 첫 대화를 만들고 프로젝트 프리셋을 적용한다", { timeout: 60_000 }, async t => {
  const { page, token, base, pageErrors } = await openBrowserWorkspace(t);
  const headers = { authorization: `Bearer ${token}` };
  const post = async (path, data) => {
    const response = await page.request.post(base + path, { headers, data });
    assert.ok(response.ok());
    return response.json();
  };
  const other = await post("/api/projects", { name: "다른 프로젝트" });
  const preset = { preset: "writing", provider: "mock", model: "" };
  await post(`/api/projects/${other.id}/chat-presets`, { ...preset, name: "다른 조합" });
  await page.reload();
  await page.getByRole("button", { name: "첫 대화 시작" }).click();
  const draft = page.getByRole("textbox", { name: "메시지", exact: true });
  await draft.fill("이전 대화의 초안");
  const original = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  await page.getByRole("button", { name: /^작업 패널 / }).click();
  const panel = page.getByRole("dialog", { name: "프로젝트 · 파일" });
  await projectAction(page, "새 프로젝트");
  await panel.getByLabel("프로젝트 이름").fill("기록");
  await panel.getByRole("button", { name: "프로젝트 만들기" }).click();
  const crumb = panel.locator(".project-breadcrumb");
  await crumb.getByText("기록", {exact:true}).waitFor();
  const project = await crumb.getAttribute("data-project");
  const section = await crumb.getAttribute("data-section");
  await panel.getByRole("button", { name: panelCloseName }).click();
  const path = `/api/projects/${project}/chat-presets`;
  const saved = await post(path, { ...preset, name: "보고서 작성" });
  await post(path, { name: "외부 연결", preset: "general", provider: "openai", model: "fixture" });
  const loads = [], creates = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/chat-presets")) loads.push(path);
    if (path === "/api/sessions" && req.method() === "POST") creates.push(req.postDataJSON());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await openSidebar(page);
  const trigger = page.getByRole("button", { name: "기록 / 일반 대화 만들기", exact: true });
  const choices = page.getByRole("dialog", { name: "기록 / 일반 대화 만들기", exact: true });
  await trigger.focus();
  await trigger.press("Enter");
  await choices.getByRole("button", { name: "빈 대화" }).and(page.locator(":focus")).waitFor();
  await choices.getByRole("button", { name: /보고서 작성/ }).waitFor();
  assert.ok(await choices.getByRole("button", { name: /외부 연결/ }).isDisabled());
  assert.equal(await choices.getByText("다른 조합").count(), 0);
  const bounds = await choices.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 391);
  await page.keyboard.press("Escape");
  await trigger.and(page.locator(":focus")).waitFor();
  assert.deepEqual(creates, []);
  await trigger.click();
  await choices.getByRole("button", { name: "빈 대화" }).click();
  await page.locator(".conversation:visible .section-label").filter({hasText:"기록 / 일반"}).waitFor();
  assert.equal(await draft.inputValue(), "");
  const blank = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  await openSidebar(page);
  await trigger.click();
  await choices.getByRole("button", { name: /보고서 작성/ }).click();
  await page.waitForFunction(previous => sessionStorage.getItem("ags-session") !== previous, blank);
  const id = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const detail = await (await page.request.get(`${base}/api/sessions/${id}`, { headers })).json();
  assert.deepEqual([detail.session.sectionId, detail.session.preset, detail.session.provider, detail.turns.length],
    [section, "writing", "mock", 0]);
  assert.deepEqual(creates, [{ sectionId: section }, { sectionId: section, projectPresetId: saved.id }]);
  assert.ok(loads.length >= 2 && loads.every(value => value === path));
  await openSidebar(page);
  await page.locator(".session-row").filter({ has: page.locator(`#manage-session-${original}`) }).locator(".session-link").click();
  assert.equal(await draft.inputValue(), "이전 대화의 초안");
  assert.ok((await page.request.put(`${base}/api/sessions/${id}/archive`, { headers, data: { archived: true } })).ok());
  await page.reload();
  await openSidebar(page);
  await page.getByRole("button", { name: "보관함 보기" }).click();
  await trigger.click();
  await choices.getByRole("button", { name: "빈 대화" }).click();
  await openSidebar(page);
  await page.getByRole("button", { name: "보관함 보기" }).waitFor();
  await closeSidebar(page);
  await page.locator(".conversation:visible .section-label").filter({hasText:"기록 / 일반"}).waitFor();
  assert.deepEqual(pageErrors, []);
});

test("대화 메뉴가 열리자마자 보관으로 옮긴 초점을 유지하고 Enter로 보관한다", async t => {
  const {page,pageErrors} = await openBrowserWorkspace(t);
  const button = name => page.getByRole("button", {name,exact:true});
  await button("첫 대화 시작").click();
  const trigger = button("대화 관리");
  await trigger.focus();
  // Move focus in the same turn, before the browser delivers the popover's toggle event.
  await trigger.evaluate(opener => {
    opener.click();
    const items = opener.popoverTargetElement.querySelectorAll('[role="menuitem"]');
    Array.from(items).find(item => item.textContent === "대화 보관").focus();
  });
  await trigger.and(page.locator('[aria-expanded="true"]')).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "대화 보관");
  await page.keyboard.press("Enter");
  await button("보관함 보기").and(page.locator(":focus")).waitFor();
  assert.equal(await page.getByRole("textbox", {name:"대화 이름"}).count(),0);
  assert.deepEqual(pageErrors,[]);
});

test("대화 보관·복원 후 이웃 행이나 목록 전환 버튼에서 키보드 작업을 이어간다", async t => {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  const button = name => page.getByRole("button", {name, exact:true});
  const menus = button("대화 관리");
  await button("첫 대화 시작").click();
  for (let i = 0; i < 2; i++) {
    await menus.nth(i).waitFor();
    await button("＋ 새 대화").click();
  }
  await menus.nth(2).waitFor();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("목록 정리 중에도 유지할 초안");
  const selected = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const [first, middle, last] = await menus.evaluateAll(items => items.map(item => item.id));
  const row = id => page.locator(`#${id}`);
  async function change(id, action, target) {
    await row(id).press("ArrowDown");
    await page.getByRole("menuitem", {name:action}).press("Enter");
    await row(id).waitFor({state:"detached"});
    assert.ok(await target.evaluate(el => el === document.activeElement), `${action} 후 ${target} 복귀`);
  }
  await change(middle, "대화 보관", row(last));
  await change(last, "대화 보관", row(first));
  // Another client archived the remaining conversation first. Reconcile the 409 via GET.
  const url = `${base}/api/sessions/${selected}/archive`;
  assert.ok((await page.request.put(url, {headers:{authorization:`Bearer ${token}`}, data:{archived:true}})).ok());
  const conflict = page.waitForResponse(url);
  await change(first, "대화 보관", button("보관함 보기"));
  assert.equal((await conflict).status(), 409);
  await page.keyboard.press("Enter");
  await row(middle).waitFor();
  await page.setViewportSize({width:375, height:812});
  await openSidebar(page);
  await change(middle, "보관함에서 복원", row(last));
  await change(last, "보관함에서 복원", row(first));
  await change(first, "보관함에서 복원", button("일반 대화 보기"));
  await page.keyboard.press("Enter");
  await menus.nth(2).waitFor();
  await closeSidebar(page);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), selected);
  assert.equal(await draft.inputValue(), "목록 정리 중에도 유지할 초안");
  assert.deepEqual(pageErrors, []);
});

test("보관 응답을 기다리며 이동한 입력 위치를 지키고 마지막 검색 결과 복원 후 검색칸으로 돌아간다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  const button = name => page.getByRole("button", {name, exact:true});
  await button("첫 대화 시작").click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  const release = Promise.withResolvers();
  const path = "**/sessions/*/archive";
  let requests = 0;
  page.on("request", req => {
    if (req.method() === "PUT" && req.url().endsWith("/archive")) requests++;
  });
  await page.route(path, async route => {
    await release.promise;
    await route.continue();
  }, {times:1});
  try {
    await manageCurrent(page);
    await Promise.all([page.waitForRequest(path), page.getByRole("menuitem", {name:"대화 보관"}).click()]);
    await page.keyboard.press("Enter");
    await draft.fill("계속");
  } finally {
    release.resolve();
  }
  await button("보관함 보기").waitFor();
  assert.equal(requests, 1);
  assert.ok(await draft.evaluate(el => el === document.activeElement));
  await page.keyboard.insertText(" 작성");
  await button("보관함 보기").click();
  const search = page.getByRole("searchbox", {name:"대화 목록 검색"});
  await search.fill("새 대화");
  await page.route(path, route => route.fulfill({status:409, json:{error:"archive_streaming"}}), {times:1});
  await manageCurrent(page);
  const restore = page.getByRole("menuitem", {name:"보관함에서 복원"});
  await restore.click();
  await page.getByRole("alert").filter({hasText:"응답이 끝난 뒤"}).waitFor();
  await restore.and(page.locator(':not([aria-disabled="true"])')).waitFor();
  assert.ok(await restore.evaluate(el => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.getByText("일치하는 대화가 없습니다.", {exact:true}).waitFor();
  assert.ok(await search.evaluate(el => el === document.activeElement));
  assert.equal(await search.inputValue(), "새 대화");
  assert.equal(await draft.inputValue(), "계속 작성");
  assert.deepEqual(pageErrors, []);
});

test("대화 목록에서 프로젝트·섹션을 접고 검색과 보관함에서 대화 찾기", { timeout: 60_000 }, async (t) => {
  const { page, token, base, pageErrors } = await openBrowserWorkspace(t);
  const headers = { authorization: `Bearer ${token}` };
  await page.getByRole("button", { name: "첫 대화 시작" }).waitFor();
  for (const name of ["기록 / 조사", "현장 검토"]) {
    assert.equal((await page.request.post(`${base}/api/projects`, { headers, data: { name } })).status(), 201);
  }
  const catalog = await (await page.request.get(`${base}/api/projects`, { headers })).json();
  const [first, second] = catalog.sections;
  for (const [title, section, archived] of [
    ["첫 자료", first, false], ["지난 자료", first, true],
    ["둘째 자료", second, false], ["받은 자료", null, false],
  ]) {
    const data = { provider: "mock", model: "", ...(section && { sectionId: section.id }) };
    const session = await (await page.request.post(`${base}/api/sessions`, { headers, data })).json();
    const path = `${base}/api/sessions/${session.id}`;
    assert.ok((await page.request.put(`${path}/title`, { headers, data: { previous: session.title, title } })).ok());
    if (archived) assert.ok((await page.request.put(`${path}/archive`, { headers, data: { archived } })).ok());
  }
  await page.reload();
  const nav = page.getByRole("navigation", { name: "대화 목록" });
  const search = page.getByRole("searchbox", { name: "대화 목록 검색" });
  await nav.getByRole("button", { name: "받은 자료" }).click();
  const draft = page.getByRole("textbox", { name: "메시지", exact: true });
  await draft.fill("이어서 쓸 메모");
  const project = nav.getByRole("button", { name: "기록 / 조사", exact: true });
  const firstGroup = nav.locator(".session-group").filter({ has: page.getByRole("button", { name: "기록 / 조사", exact: true }) });
  const section = firstGroup.getByRole("button", { name: "일반", exact: true });
  await section.focus();
  await page.keyboard.press("Enter");
  assert.equal(await section.getAttribute("aria-expanded"), "false");
  assert.equal(await nav.getByRole("button", { name: "첫 자료" }).count(), 0);
  await nav.getByRole("button", { name: "둘째 자료", exact: true }).waitFor();
  await project.click();
  assert.equal(await section.count(), 0);
  assert.equal(await draft.inputValue(), "이어서 쓸 메모");
  await search.fill("없는 검색어");
  await nav.getByText("일치하는 대화가 없습니다.").waitFor();
  await search.fill("첫 자료");
  await nav.getByRole("button", { name: /첫 자료/ }).click();
  assert.equal(await search.inputValue(), "첫 자료");
  await search.fill("");
  await firstGroup.getByRole("button", { name: "첫 자료", exact: true }).waitFor();
  assert.equal(await section.getAttribute("aria-expanded"), "true");
  await search.fill("자료");
  await page.getByRole("button", { name: "보관함 보기" }).click();
  await nav.getByRole("button", { name: /지난 자료/ }).waitFor();
  assert.equal(await nav.locator(".session-link").count(), 1);
  await search.fill("");
  await firstGroup.getByRole("button", { name: "지난 자료", exact: true }).waitFor();
  await page.setViewportSize({ width: 375, height: 740 });
  await openSidebar(page);
  await page.getByRole("button", { name: "일반 대화 보기" }).click();
  const unassigned = nav.getByRole("button", { name: "미소속 대화", exact: true });
  await unassigned.click();
  assert.equal(await nav.getByRole("button", { name: "받은 자료" }).count(), 0);
  await unassigned.click();
  await nav.getByRole("button", { name: /받은 자료/ }).click();
  assert.equal(await draft.inputValue(), "이어서 쓸 메모");
  await openSidebar(page);
  assert.ok(await nav.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= window.innerWidth));
  await page.getByRole("button", {name:"＋ 새 대화", exact:true}).click();
  await openSidebar(page);
  await nav.getByRole("button", { name: "새 대화", exact: true }).waitFor();
  assert.equal(await search.inputValue(), "");
  assert.equal(await nav.locator(".session-link").count(), 4);
  const searchRegion = page.getByRole("search", { name: "대화 검색" });
  await search.fill("긴".repeat(161));
  await searchRegion.getByRole("combobox").selectOption("body");
  const bodyInput = searchRegion.getByRole("searchbox");
  await bodyInput.press("Enter");
  assert.ok(await bodyInput.evaluate(el => !el.validity.valid));
  assert.ok(await bodyInput.evaluate(el => el.getBoundingClientRect().width >= 64));
  assert.ok(await searchRegion.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await bodyInput.fill("빈 검색 결과");
  await searchRegion.getByRole("button", { name: "찾기" }).click();
  await page.getByText("일치하는 본문이 없습니다.").waitFor();
  await page.getByRole("dialog", { name: "대화 본문 검색" }).getByRole("button", { name: "닫기" }).click();
  assert.ok(await bodyInput.evaluate(el => document.activeElement === el));
  assert.deepEqual(pageErrors, []);
});

async function expectSectionMoveFocus(dialog, close, target) {
  // Capture the first focus after removal, before a later frame can mask a missed return.
  const snapshot = await dialog.evaluateHandle(element => {
    const state = { focused: null };
    const observer = new MutationObserver(() => {
      if (element.isConnected) return;
      observer.disconnect();
      state.focused = document.activeElement;
    });
    observer.observe(element.parentNode, { childList: true });
    return state;
  });
  await close();
  await dialog.waitFor({ state: "detached" });
  const restored = await target.evaluate((element, state) => element === state.focused, snapshot);
  await snapshot.dispose();
  assert.ok(restored, "섹션 이동 창이 닫힐 때 복귀 대상에 초점이 있어야 합니다.");
}

test("대화 행에서 섹션을 연결·이동·해제하고 충돌 시 현재 소속을 다시 확인한다", { timeout: 60_000 }, async t => {
  const { page, base, token, pageErrors } = await openBrowserWorkspace(t);
  const headers = { authorization: `Bearer ${token}` };
  await page.getByRole("button", { name: "첫 대화 시작" }).click();
  const draft = page.getByRole("textbox", { name: "메시지", exact: true });
  await draft.waitFor();
  const active = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const created = await (await page.request.post(`${base}/api/sessions`, { headers })).json();
  const path = `${base}/api/sessions/${created.id}`;
  const title = "목록에서 옮길 대화";
  assert.ok((await page.request.put(`${path}/title`, { headers, data: { previous: created.title, title } })).ok());
  await page.reload();
  await draft.fill("현재 대화의 초안");
  const trigger = page.locator(".session-row").filter({ has: page.getByRole("button", { name: title }) })
    .getByRole("button", { name: "대화 관리" });
  const dialog = page.getByRole("dialog", { name: "섹션으로 이동", exact: true });
  const target = dialog.getByRole("combobox", { name: "이동할 섹션" });
  const submit = dialog.getByRole("button", { name: "이동", exact: true });
  async function openMove() {
    await trigger.click();
    await page.getByRole("menuitem", { name: "섹션으로 이동…" }).click();
  }
  await openMove();
  await dialog.getByText(/프로젝트를 만들면/).waitFor();
  await expectSectionMoveFocus(dialog, () => page.keyboard.press("Escape"), trigger);
  for (const name of ["도감", "전시"]) {
    assert.ok((await page.request.post(`${base}/api/projects`, { headers, data: {name} })).ok());
  }
  const catalog = await (await page.request.get(`${base}/api/projects`, { headers })).json();
  const [first, second] = catalog.sections;
  const sectionUrl = `${path}/section`;
  const changes = [];
  page.on("request", req => { if (req.url() === sectionUrl && req.method() === "PUT") changes.push(req.postDataJSON()); });
  async function move(sectionId, revision, focus = trigger) {
    await target.selectOption(sectionId ?? "");
    await expectSectionMoveFocus(dialog, () => submit.click(), focus);
    const {session} = await (await page.request.get(path, { headers })).json();
    assert.equal(session.sectionRevision, revision);
    assert.equal(session.sectionId, sectionId);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), active);
    assert.equal(await draft.inputValue(), "현재 대화의 초안");
  }
  await openMove();
  await move(first.id, 1);
  const search = page.getByRole("searchbox", { name: "대화 목록 검색" });
  await search.fill("도감");
  await openMove();
  await move(second.id, 2, search);
  assert.equal(await trigger.count(), 0);
  await search.fill("");
  assert.deepEqual(changes, [
    { sectionId: first.id, previousSectionId: null, sectionRevision: 0 },
    { sectionId: second.id, previousSectionId: first.id, sectionRevision: 1 },
  ]);
  await openMove();
  await target.selectOption("");
  // Another client moves the same row after this picker opens.
  assert.ok((await page.request.put(sectionUrl, { headers, data: {
    sectionId: first.id, previousSectionId: second.id, sectionRevision: 2,
  } })).ok());
  await submit.click();
  await dialog.getByRole("alert").filter({ hasText: /소속이 이미 변경/ }).waitFor();
  await page.waitForFunction(id => document.querySelector(".section-move select")?.value === id, first.id);
  assert.ok(await submit.isDisabled());
  await move(null, 4);
  await page.getByRole("navigation", { name: "대화 목록" }).getByRole("button", { name: title, exact: true }).click();
  await draft.fill("이동할 대화의 초안");
  await openMove();
  await target.selectOption(second.id);
  await expectSectionMoveFocus(dialog, () => submit.click(), trigger);
  await page.locator(".conversation:visible header").getByText("전시 / 일반", { exact: true }).waitFor();
  assert.equal(await draft.inputValue(), "이동할 대화의 초안");
  const wrongSource = await page.request.put(sectionUrl, { headers, data: {
    sectionId: null, previousSectionId: first.id, sectionRevision: 5,
  } });
  assert.equal(wrongSource.status(), 409);
  assert.equal((await (await page.request.get(path, { headers })).json()).session.sectionId, second.id);
  assert.deepEqual(pageErrors, []);
});

test("일반 목록에서 대화를 확인 후 삭제하면 두 탭의 초안과 재시작 후 목록에서도 사라진다", { timeout: 60_000 }, async t => {
  const { page, context, token, base, start, stop, pageErrors } = await openBrowserWorkspace(t);
  await page.getByRole("button", { name: "첫 대화 시작" }).click();
  const composer = page.getByRole("textbox", { name: "메시지", exact: true });
  await composer.fill("삭제 연습");
  await page.getByRole("button", { name: "전송 ↑", exact: true }).click();
  await page.getByText("[mock] 수신한 메시지: 삭제 연습", { exact: true }).waitFor();
  const id = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const path = `${base}/api/sessions/${id}`;
  const headers = { authorization: `Bearer ${token}` };
  assert.ok((await page.request.post(`${path}/delete-preview`, { headers })).ok());
  const other = await context.newPage();
  await other.goto(base);
  await other.getByLabel("로컬 인증 토큰").fill(token);
  await other.getByRole("button", { name: "작업실 열기" }).click();
  await other.getByRole("textbox", { name: "메시지", exact: true }).fill("다른 탭 초안");
  await composer.fill("삭제할 초안");
  await manageCurrent(page);
  const remove = page.getByRole("menuitem", { name: "대화 영구 삭제", exact: true });
  await remove.click();
  await page.getByText(/‘삭제 연습’의 1개 턴/).waitFor();
  await page.getByRole("button", { name: "삭제 취소" }).click();
  assert.equal(await composer.inputValue(), "삭제할 초안");
  assert.equal((await page.request.delete(path, { headers, data: {confirmation: "outdated"} })).status(), 409);
  await manageCurrent(page);
  await remove.click();
  await page.getByRole("button", { name: "영구 삭제 확인" }).click();
  for (const tab of [page, other]) {
    await tab.getByRole("button", { name: "첫 대화 시작" }).waitFor();
    assert.equal(await tab.evaluate(id => sessionStorage.getItem(`ags-draft:${id}`), id), null);
  }
  assert.equal((await page.request.get(path, { headers })).status(), 404);
  await stop();
  await start(new URL(base).port);
  await page.reload();
  await page.getByRole("button", { name: "첫 대화 시작" }).waitFor();
  assert.deepEqual(await (await page.request.get(`${base}/api/sessions`, { headers })).json(), []);
  assert.deepEqual(pageErrors, []);
});

test("mock 대화에서 한 번 허용한 폴더 검색의 근거와 기록을 다시 열 수 있다", { timeout: 60_000 }, async t => {
  const { page, token, base, pageErrors } = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(), "ags-tool-docs-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, ".private.md"), "개관일 숨겨진 문서");
  await writeFile(join(folder, "안내.md"), "전시 안내\n개관일 5월 12일");
  const headers = { authorization: `Bearer ${token}` };
  const request = page.request;
  const project = await (await request.post(`${base}/api/projects`, { headers, data: { name: "전시 조사" } })).json();
  const catalog = await (await request.get(`${base}/api/projects`, { headers })).json();
  const sectionId = catalog.sections.find(section => section.projectId === project.id).id;
  const root = `${base}/api/projects/${project.id}/root`;
  const session = await (await request.post(`${base}/api/sessions`, { headers, data: { provider: "mock", model: "" } })).json();
  const url = `${base}/api/sessions/${session.id}`;
  const unassigned = await request.get(`${url}/workspace-read`, { headers });
  assert.equal(unassigned.status(), 409);
  assert.deepEqual(await unassigned.json(), { error: "workspace_read_unavailable", reason: "section_required" });
  assert.ok((await request.put(`${url}/section`, { headers, data: { sectionId } })).ok());
  await page.reload();
  await page.getByRole("navigation", { name: "대화 목록" }).getByRole("button", { name: "새 대화" }).click();
  const grant = page.getByRole("button", {name:"이번 전송에 허용"});
  const dialog = await openFolderReadOptions(page);
  await dialog.getByText(/이 프로젝트에 연결된 작업 폴더가 없습니다/).waitFor();
  assert.equal(await grant.count(), 0);
  await page.keyboard.press("Escape");
  const link = await request.put(root, { headers, data: { previous: null, path: folder } });
  assert.ok(link.ok());
  const registered = (await link.json()).root;
  await page.reload();
  await openFolderReadOptions(page);
  await dialog.getByText(registered, { exact: true }).waitFor();
  const badge = page.getByRole("button", {name:"폴더 읽기 · 1회 허용 · 로컬 폴더 조회", exact:true});
  await grant.click();
  await badge.click();
  await dialog.getByRole("button", {name:"이번 전송 허용 해제"}).click();
  assert.equal(await badge.count(), 0);
  await page.getByRole("textbox", {name:"메시지", exact:true}).and(page.locator(":focus")).waitFor();
  await openFolderReadOptions(page);
  await grant.click();
  await badge.waitFor();
  const draft = page.getByRole("textbox", { name: "메시지", exact: true });
  await draft.fill("안내에서 “개관일” 확인해줘");
  await draft.press("Enter");
  await page.getByText("작업 폴더 조회 · 2회").click();
  await page.getByText("파일 읽기 · 안내.md · 2–2줄").waitFor();
  assert.equal(await badge.count(), 0);
  await page.getByText(/원문 · 안내.md · 2줄.*개관일 5월 12일/s).waitFor();
  await checkFolderStatus(page);
  await openFolderReadOptions(page);
  await grant.click();
  await badge.waitFor();
  await page.getByRole("button", {name:"이번 전송 허용 해제"}).click();
  await draft.fill("이번에는 일반 대화");
  await draft.press("Enter");
  await page.getByText("[mock] 수신한 메시지: 이번에는 일반 대화", { exact: true }).waitFor();
  await page.reload();
  await page.getByText("작업 폴더 조회 · 2회").waitFor();
  const data = await (await request.get(url, { headers })).json();
  const reads = data.turns[0].workspaceReads;
  assert.deepEqual(reads.map(row => row.tool), ["search_workspace", "read_file"]);
  assert.equal(reads[0].skipped, false);
  assert.equal(data.turns[1].workspaceReads, undefined);
  const logs = await (await request.get(`${base}/api/call-logs/export`, { headers })).json();
  assert.ok(JSON.stringify(logs).includes(JSON.stringify(reads)));
  const activity = await (await request.get(`${base}/api/projects/${project.id}/activity`, { headers })).json();
  assert.deepEqual(activity.slice(0, 2).map(row => row.action), ["tool_read", "tool_search"]);
  await openFolderReadOptions(page);
  await grant.click();
  await badge.waitFor();
  await draft.fill("폴더 목록");
  await draft.press("Enter");
  await page.getByText("작업 폴더 조회 · 1회").click();
  await page.getByText("폴더 목록 · 작업 폴더 · 1개", { exact: true }).waitFor();
  await page.getByText("폴더 목록 · 작업 폴더 안내.md", { exact: true }).waitFor();
  await checkFolderStatus(page);
  await page.reload();
  await page.getByText("작업 폴더 조회 · 1회").waitFor();
  const listRead = { tool: "list_entries", path: "", count: 1, limited: false };
  const latest = await (await request.get(url, { headers })).json();
  assert.deepEqual(latest.turns.at(-1).workspaceReads, [listRead]);
  const listLogs = await (await request.get(`${base}/api/call-logs/export`, { headers })).json();
  assert.deepEqual(listLogs[0].workspaceReads, [listRead]);
  const listActivity = await (await request.get(`${base}/api/projects/${project.id}/activity`, { headers })).json();
  assert.equal(listActivity[0].action, "tool_list");
  await writeFile(join(folder, "읽을수없는.md"), Buffer.from([0xff]));
  await openFolderReadOptions(page);
  await grant.click();
  await badge.waitFor();
  await draft.fill("“폐관일” 찾아줘");
  await draft.press("Enter");
  const partialTurn = page.getByRole("article").filter({ has: page.getByText("“폐관일” 찾아줘", { exact: true }) });
  await partialTurn.getByText(/일부 파일은 검색하지 못했습니다/).waitFor();
  await page.reload();
  await partialTurn.getByText("작업 폴더 조회 · 1회").click();
  await partialTurn.getByText("본문 검색 · “폐관일” · 확인한 범위에 일치 없음 · 일부 항목을 검색하지 못함", { exact: true }).waitFor();
  const incompleteRead = { tool: "search_workspace", path: "", query: "폐관일", matched: false, limited: false, skipped: true };
  assert.deepEqual((await (await request.get(url, { headers })).json()).turns.at(-1).workspaceReads, [incompleteRead]);
  assert.deepEqual((await (await request.get(`${base}/api/call-logs/export`, { headers })).json())[0].workspaceReads, [incompleteRead]);
  const { scope } = await (await request.get(`${url}/workspace-read`, { headers })).json();
  await openFolderReadOptions(page);
  await grant.click();
  await badge.waitFor();
  assert.ok((await request.put(root, { headers, data: { previous: registered, path: null } })).ok());
  assert.equal((await request.post(`${url}/chat`, { headers, data: { message: "개관일", workspaceScope: scope } })).status(), 409);
  assert.ok((await request.put(root, { headers, data: { previous: null, path: folder } })).ok());
  const retryMessage = "다시 연결한 폴더에서 “개관일” 확인";
  await draft.fill(retryMessage);
  await draft.press("Enter");
  await page.getByRole("alert").filter({ hasText: "읽기를 다시 허용하세요" }).waitFor();
  assert.equal(await draft.inputValue(), retryMessage);
  assert.equal((await (await request.get(url, { headers })).json()).turns.length, 4);
  await openFolderReadOptions(page);
  await grant.click();
  await badge.waitFor();
  await draft.press("Enter");
  const retriedTurn = page.getByRole("article").filter({ has: page.getByText(retryMessage, { exact: true }) });
  await retriedTurn.getByText("작업 폴더 조회 · 2회").waitFor();
  await retriedTurn.getByText(/원문 · 안내.md · 2줄.*개관일 5월 12일/s).waitFor();
  assert.deepEqual(pageErrors, []);
});

test("이번 전송 허용은 확인 중 취소하거나 폴더를 재등록하고 섹션·모델을 바꾸면 남지 않는다", { timeout: 60_000 }, async t => {
  const {page, token, base, pageErrors} = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(), "ags-grant-"));
  t.after(() => rm(folder, { recursive:true, force:true }));
  const headers = { authorization: `Bearer ${token}` };
  const req = page.request;
  const project = await (await req.post(`${base}/api/projects`, {headers, data:{name:"조회 범위"}})).json();
  const root = `${base}/api/projects/${project.id}/root`;
  assert.ok((await req.put(root, {headers, data:{path:folder, previous:null}})).ok());
  const {sections} = await (await req.get(`${base}/api/projects`, {headers})).json();
  const sectionId = sections.find(s => s.projectId === project.id).id;
  const other = await (await req.post(`${base}/api/projects/${project.id}/sections`, {headers, data:{name:"다음 작업"}})).json();
  assert.ok((await req.put(`${base}/api/settings/connections/openai`, {
    headers, data:{revision:0, defaultModel:"fixture", baseUrl:"", key:"fixture-only"},
  })).ok());
  assert.ok((await req.post(`${base}/api/sessions`, {headers,data:{provider:"mock",model:"",sectionId}})).ok());
  await page.reload();
  await page.getByRole("navigation", {name:"대화 목록"}).getByRole("button", {name:"새 대화"}).click();
  const badge = page.getByRole("button",{name:/^폴더 읽기 · 1회 허용 · /});
  async function allow() {
    const dialog = await openFolderReadOptions(page);
    await dialog.getByRole("button",{name:"이번 전송에 허용"}).click();
  }
  const delayed = Promise.withResolvers();
  await page.route("**/workspace-read", route => delayed.resolve(route), {times:1});
  await allow();
  const route = await delayed.promise;
  await page.keyboard.press("Escape");
  await route.continue();
  await checkFolderStatus(page);
  await allow();
  await badge.waitFor();
  await projectAction(page, "폴더 연결", "조회 범위");
  const panel = page.locator(".workspace-panel[open]");
  await panel.getByLabel("작업 폴더 절대 경로").fill(folder);
  await panel.getByRole("button",{name:"읽기 전용 연결"}).click();
  await badge.waitFor({state:"hidden"});
  await panel.getByRole("button",{name:panelCloseName}).click();
  await allow();
  await badge.waitFor();
  await manageCurrent(page);
  await page.getByRole("menuitem",{name:"섹션으로 이동…"}).click();
  const move = page.getByRole("dialog",{name:"섹션으로 이동"});
  await move.getByRole("combobox",{name:"이동할 섹션"}).selectOption(other.id);
  await move.getByRole("button",{name:"이동",exact:true}).click();
  await badge.waitFor({state:"hidden"});
  await allow();
  await badge.waitFor();
  await chooseChatModel(page,"openai","fixture");
  await badge.waitFor({state:"hidden"});
  await checkFolderStatus(page);
  assert.deepEqual(pageErrors,[]);
});

test("자동 조회를 지원하지 않는 연결에서 수동 첨부 방법을 안내한다", { timeout: 60_000 }, async t => {
  const { page, token, base, pageErrors } = await openBrowserWorkspace(t);
  const headers = { authorization: `Bearer ${token}` };
  const req = page.request;
  const project = await (await req.post(`${base}/api/projects`, { headers, data: { name: "첨부 안내" } })).json();
  const catalog = await (await req.get(`${base}/api/projects`, { headers })).json();
  const sectionId = catalog.sections.find(section => section.projectId === project.id).id;
  for (const provider of ["openrouter", "custom"]) {
    const baseUrl = provider === "custom" ? "http://127.0.0.1:1/v1" : "";
    assert.ok((await req.put(`${base}/api/settings/connections/${provider}`, {
      headers, data: { revision: 0, defaultModel: "fixture", key: "fixture-only", baseUrl },
    })).ok());
  }
  const session = await (await req.post(`${base}/api/sessions`, { headers, data: { provider: "mock", model: "", sectionId } })).json();
  await page.reload();
  await page.getByRole("navigation", { name: "대화 목록" }).getByRole("button", { name: "새 대화" }).click();
  for (const [provider, label] of [["openrouter", "OpenRouter"], ["custom", "사용자 지정 API"]]) {
    await chooseChatModel(page, provider, "fixture");
    await page.getByRole("button",{name:"폴더 읽기 · 미지원",exact:true}).click();
    await page.getByText(`${label} 연결에서는 작업 폴더 자동 조회`, { exact: false }).filter({ hasText: "현재 대화에 첨부" }).waitFor();
    assert.equal(await page.getByRole("radio").count(), 0);
    await page.getByRole("button", {name:"파일 줄 첨부"}).click();
    await page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부"}).waitFor();
    await page.keyboard.press("Escape");
    const response = await req.get(`${base}/api/sessions/${session.id}/workspace-read`, { headers });
    assert.equal(response.status(), 409);
    assert.deepEqual(await response.json(), { error: "workspace_read_unavailable", reason: "unsupported_provider" });
  }
  assert.deepEqual(pageErrors, []);
});

const sharingProviders = {
  openai: { endpoint: "/openai/v1/responses" },
  anthropic: { endpoint: "/anthropic/v1/messages" },
  gemini: { endpoint: "/gemini/v1beta/models/fixture:generateContent" },
};
for (const provider of Object.keys(sharingProviders)) test(`${provider}에 승인한 목록·검색 정보를 보내고 한 턴 뒤 공유를 해제한다`, { timeout: 90_000 }, async t => {
  const claude = provider === "anthropic";
  const gemini = provider === "gemini";
  const providerLabel = { openai: "OpenAI", anthropic: "Anthropic (Claude)", gemini: "Google Gemini" }[provider];
  const definitionsOf = request => gemini ? request.tools?.[0].functionDeclarations : request.tools;
  const share = `${provider}_root_names`;
  const requests = [];
  const reasoning = { type: "reasoning", id: "rs_fixture", summary: [], encrypted_content: "opaque-fixture" };
  let beforeReadDecision;
  const outputMessage = text => ({ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] });
  const thinking = { type: "thinking", thinking: "fixture", signature: "synthetic-signature" };
  const geminiSearch = { thoughtSignature: "c2ln", functionCall: { id: "call_search", name: "search_workspace", args: { query: "전시 개막" } } };
  const geminiRead = { thoughtSignature: "cmVhZA==", functionCall: { id: "call_line", name: "read_file" } };
  const fake = createServer(async (req, res) => {
    const decisionPath = sharingProviders[provider].endpoint;
    const streamPath = gemini ? "/gemini/v1beta/models/fixture:streamGenerateContent?alt=sse" : decisionPath;
    const plainChat = provider === "openai" && req.url === "/openai/v1/chat/completions";
    if (req.url !== decisionPath && req.url !== streamPath && !plainChat) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (provider === "openai" && (plainChat ? !body.messages || body.tools : !Array.isArray(body.input) || body.store !== false))
      return res.writeHead(400).end();
    requests.push(body);
    const offering = gemini ? req.url === decisionPath : body.tools && body.tool_choice?.type !== "none";
    if (offering) {
      const ask = gemini ? body.contents.at(-1).parts.at(-1).text : (body.input ?? body.messages).at(-1).content;
      const readTool = definitionsOf(body)?.[0].name;
      if (readTool === "read_file" || readTool === "read_search_context") {
        const args = readTool === "read_file" ? {} : { candidates: [2, 1] };
        const part = readTool === "read_file" ? geminiRead
          : { ...geminiRead, functionCall: { ...geminiRead.functionCall, name: readTool, args } };
        await beforeReadDecision?.();
        if (gemini) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          candidates: [{ finishReason: "STOP", content: { role: "model", parts: [part] } }],
          usageMetadata: { candidatesTokenCount: 5, thoughtsTokenCount: 3 },
        }));
        if (claude) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          type: "message", role: "assistant", stop_reason: "tool_use", usage: { output_tokens: 8 },
          content: [{ ...thinking, signature: "synthetic-read-signature" }, { type: "tool_use", id: "call_line", name: readTool, input: args }],
        }));
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          status: "completed", output: [{ type: "function_call", call_id: "call_line", name: readTool, arguments: JSON.stringify(args) }],
          usage: { output_tokens: 8 },
        }));
      }
      if (provider === "openai" && body.tools[0]?.name === "search_workspace") {
        const output = [{ type: "function_call", id: "fc_search", call_id: "call_search",
          name: "search_workspace", arguments: JSON.stringify({ query: "전시 개막" }) }];
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          status: "completed", output, usage: { output_tokens: 12 },
        }));
      }
      if (ask === "직접 답변 전 한도 도달") {
        const exhausted = gemini ? { candidates: [{ finishReason: "MAX_TOKENS" }], usageMetadata: { thoughtsTokenCount: 100 } }
          : claude ? { type: "message", role: "assistant", stop_reason: "max_tokens", content: [thinking], usage: { output_tokens: 100 } }
          : { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [reasoning], usage: { output_tokens: 100 } };
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(exhausted));
      }
      if (ask === "폴더 변경 대기" || ask === "요청 중단 대기") await new Promise(resolve => fake.emit("folder-decision", resolve));
      if (gemini) {
        const search = body.tools[0].functionDeclarations[0].name === "search_workspace";
        const parts = search ? [geminiSearch] : ask === "목록 없이 답해" ? [{ text: "직접 답변" }] : [{
          thoughtSignature: "c2ln", functionCall: { id: "call_fixture", name: ask === "잘못된 도구" ? "unknown" : "list_entries", args: {} },
        }];
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          candidates: [{ finishReason: "STOP", content: { role: "model", parts } }],
          usageMetadata: { promptTokenCount: 30, candidatesTokenCount: search ? 10 : 3, thoughtsTokenCount: 2, totalTokenCount: search ? 42 : 35 },
        }));
      }
      if (claude) {
        const direct = ask === "목록 없이 답해";
        const search = body.tools[0].name === "search_workspace";
        const tool = search ? { type: "tool_use", id: "call_search", name: "search_workspace", input: { query: "전시 개막" } }
          : { type: "tool_use", id: "call_fixture", name: ask === "잘못된 도구" ? "unknown" : "list_entries", input: {} };
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          type: "message", role: "assistant", stop_reason: direct ? "end_turn" : "tool_use",
          content: direct ? [{ type: "text", text: "직접 답변" }] : [thinking, tool], usage: { input_tokens: 30, output_tokens: search ? 12 : 5 },
        }));
        return;
      }
      const tool = { type: "function_call", id: "fc_fixture", call_id: "call_fixture", status: "completed",
        name: ask === "잘못된 도구" ? "unknown" : "list_entries", arguments: "{}" };
      const output = ask === "목록 없이 답해" ? [outputMessage("직접 답변")] : [reasoning, tool];
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        status: "completed", output, usage: { input_tokens: 30, output_tokens: 5, output_tokens_details: { reasoning_tokens: 2 }, total_tokens: 35 },
      }));
    } else {
      const usingResult = body.toolConfig?.functionCallingConfig.mode === "NONE" || body.tool_choice?.type === "none" || body.input?.at(-1).type === "function_call_output";
      const result = body.input?.at(-1);
      const toolResult = claude ? body.messages.at(-1).content[0] : undefined;
      const geminiResult = gemini ? body.contents.at(-1).parts[0].functionResponse : undefined;
      const hit = gemini ? geminiResult?.response.hit
        : toolResult?.tool_use_id === "call_search" ? JSON.parse(toolResult.content).hit
        : result?.call_id === "call_search" ? JSON.parse(result.output).hit : null;
      const candidates = gemini ? geminiResult?.response.hits
        : toolResult?.tool_use_id === "call_search" ? JSON.parse(toolResult.content).hits
        : result?.call_id === "call_search" ? JSON.parse(result.output).hits : undefined;
      const read = gemini ? geminiResult?.response : toolResult?.tool_use_id === "call_line" ? JSON.parse(toolResult.content)
        : result?.call_id === "call_line" ? JSON.parse(result.output) : undefined;
      const content = read?.excerpts ? read.excerpts.map(e => e.text).join("\n")
        : candidates ? `후보 위치: ${candidates.map(h => h.path).join(", ")}`
        : read?.text ?? (
          hit ? `검색한 위치는 ${hit.path} ${hit.line}줄입니다.` : usingResult ? "자료 목록에 안내.md가 있습니다." : "일반 답변");
      if (gemini) {
        const event = { candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: content }] } }] };
        return res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify(event)}\n\n`);
      }
      if (claude) {
        const events = [{ type: "message_start" }, { type: "content_block_start", content_block: { type: "text", text: content } },
          { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" }];
        res.writeHead(200, { "content-type": "text/event-stream" }).end(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(""));
        return;
      }
      if (!plainChat) {
        const events = [{ type: "response.output_text.delta", delta: content }, { type: "response.completed",
          response: { status: "completed", output: [outputMessage(content)], usage: { output_tokens: 10 } } }];
        return res.writeHead(200, { "content-type": "text/event-stream" }).end(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(""));
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
        .end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    }
  });
  fake.listen(0, "127.0.0.1");
  await once(fake, "listening");
  t.after(() => { fake.closeAllConnections(); fake.close(); });
  const { page, token, base, pageErrors } = await openBrowserWorkspace(t, fake.address().port);
  const headers = { authorization: `Bearer ${token}` };
  const req = page.request;
  assert.ok((await req.put(`${base}/api/settings/connections/${provider}`, { headers,
    data: { revision: 0, baseUrl: "", defaultModel: "fixture", key: `synthetic-${provider}` } })).ok());
  const folder = await mkdtemp(join(tmpdir(), "ags-shared-names-" + "전시기록".repeat(9)));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, "안내.md"), "로컬에서만 볼 본문");
  await writeFile(join(folder, ".hidden.md"), "숨긴 문서");
  const project = await (await req.post(`${base}/api/projects`, { headers, data: { name: "공유 실험" } })).json();
  const { sections } = await (await req.get(`${base}/api/projects`, { headers })).json();
  const sectionId = sections.find(s => s.projectId === project.id).id;
  const linked = await req.put(`${base}/api/projects/${project.id}/root`, { headers, data: { path: folder, previous: null } });
  const { root } = await linked.json();
  const session = await (await req.post(`${base}/api/sessions`, { headers, data: { sectionId, provider, model: "fixture" } })).json();
  const url = `${base}/api/sessions/${session.id}`;
  const limits = await (await req.get(`${url}/context`, { headers })).json();
  assert.ok((await req.put(`${url}/context`, { headers, data: { ...limits, outputBudget: 100 } })).ok());
  const { scope } = await (await req.get(`${url}/workspace-read`, { headers })).json();
  assert.equal((await req.post(`${url}/chat`, { headers, data: { message: "이전 클라이언트", workspaceScope: scope } })).status(), 409);
  for (const other of Object.keys(sharingProviders).filter(id => id !== provider)) {
    assert.equal((await req.post(`${url}/chat`, { headers,
      data: { message: "공급자 불일치", workspaceScope: scope, workspaceShare: `${other}_root_names` } })).status(), 409);
    assert.equal((await req.post(`${url}/chat`, { headers,
      data: { message: "검색 공유 대상 불일치", workspaceScope: scope, workspaceShare: `${other}_search_location` } })).status(), 409);
    assert.equal((await req.post(`${url}/chat`, { headers,
      data: { message: "후보 공유 대상 불일치", workspaceScope: scope, workspaceShare: `${other}_search_candidates` } })).status(), 409);
    assert.equal((await req.post(`${url}/chat`, { headers,
      data: { message: "주변 원문 공유 대상 불일치", workspaceScope: scope, workspaceShare: `${other}_search_context` } })).status(), 409);
    assert.equal((await req.post(`${url}/chat`, { headers,
      data: { message: "원문 공유 대상 불일치", workspaceScope: scope, workspaceShare: `${other}_search_line` } })).status(), 409);
  }
  assert.equal(requests.length, 0);
  await page.reload();
  await page.getByRole("navigation", { name: "대화 목록" }).getByRole("button", { name: "새 대화" }).click();
  const grant = page.getByRole("radio", { name: /최상위 이름/ });
  const options = page.getByRole("dialog", {name:"이번 전송 구성",exact:true});
  async function approve(name = "이번 전송에 허용") {
    await options.getByRole("button", {name,exact:true}).click();
    await options.waitFor({state:"hidden"});
  }
  const scopeRequests = [];
  const trackScope = req => { if (req.url().endsWith("/workspace-read")) scopeRequests.push(req); };
  page.on("request", trackScope);
  const composition = page.getByRole("button", {name:/^이번 전송 구성/});
  for (const width of [390,1440]) {
    await page.setViewportSize({width,height:850});
    // History can still be loading. Measure only after the controls above the composer mount.
    await composition.waitFor();
    const messages = page.locator(".conversation:visible .messages");
    const before = await messages.boundingBox();
    await openFolderReadOptions(page);
    assert.equal(await options.getByRole("radio").count(),5);
    assert.equal(await options.getByRole("table", {name:"블록별 입력 예산"}).isVisible(),width >= 768);
    await grant.click();
    assert.equal(await options.evaluate(el=>el.scrollWidth - el.clientWidth),0);
    const bounds = await options.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    assert.equal((await messages.boundingBox()).height,before.height);
    await page.keyboard.press("Escape");
    await composition.and(page.locator(":focus")).waitFor();
    await options.waitFor({state:"hidden"});
  }
  assert.equal(scopeRequests.length,0);
  page.off("request",trackScope);
  await openFolderReadOptions(page);
  assert.equal(await grant.isChecked(), false);
  await grant.click();
  await page.getByText(root, { exact: false }).waitFor();
  const input = page.getByRole("textbox", { name: "메시지", exact: true });
  await approve();
  await checkFolderStatus(page,true);
  assert.equal(requests.length,0);
  await input.fill("작업 폴더에 어떤 문서가 있지?");
  await input.press("Enter");
  await page.getByText("자료 목록에 안내.md가 있습니다.", { exact: true }).waitFor();
  await page.getByText("작업 폴더 조회 · 1회").click();
  await page.getByText("폴더 목록 · 작업 폴더 · 1개").waitFor();
  await checkFolderStatus(page);
  assert.equal(requests.length, 2);
  const final = requests[1];
  let content;
  if (gemini) {
    assert.deepEqual(requests[0].tools[0].functionDeclarations.map(fn => fn.name), ["list_entries"]);
    assert.equal(requests[0].toolConfig.functionCallingConfig.mode, "AUTO");
    assert.deepEqual(final.tools, requests[0].tools);
    assert.equal(final.toolConfig.functionCallingConfig.mode, "NONE");
    assert.equal(final.generationConfig.maxOutputTokens, 95);
    assert.deepEqual(final.contents.at(-2), { role: "model", parts: [{
      thoughtSignature: "c2ln", functionCall: { id: "call_fixture", name: "list_entries", args: {} },
    }] });
    const last = final.contents.at(-1);
    assert.equal(last.role, "user");
    assert.equal(last.parts.length, 1);
    assert.equal(last.parts[0].functionResponse.id, "call_fixture");
    assert.equal(last.parts[0].functionResponse.name, "list_entries");
    content = JSON.stringify(last.parts[0].functionResponse.response);
  } else if (claude) {
    assert.deepEqual(requests[0].tools.map(t => t.name), ["list_entries"]);
    assert.deepEqual(requests[0].tool_choice, { type: "auto", disable_parallel_tool_use: true });
    assert.deepEqual(final.tools, requests[0].tools);
    assert.deepEqual(final.tool_choice, { type: "none" });
    assert.equal(final.max_tokens, 95);
    assert.deepEqual(final.messages.at(-2), { role: "assistant", content: [
      thinking, { type: "tool_use", id: "call_fixture", name: "list_entries", input: {} },
    ] });
    const last = final.messages.at(-1);
    assert.equal(last.role, "user");
    assert.equal(last.content.length, 1);
    assert.equal(last.content[0].type, "tool_result");
    assert.equal(last.content[0].tool_use_id, "call_fixture");
    content = last.content[0].content;
  } else {
    assert.deepEqual(requests[0].tools.map(t => t.name), ["list_entries"]);
    assert.equal(requests[0].parallel_tool_calls, false);
    assert.equal(requests[0].store, false);
    assert.equal(requests[0].max_output_tokens, 100);
    assert.equal(final.tools, undefined);
    assert.equal(final.previous_response_id, undefined);
    assert.equal(final.store, false);
    assert.equal(final.max_output_tokens, 95);
    assert.deepEqual(final.input.slice(0, -3), requests[0].input);
    assert.deepEqual(final.input.at(-3), reasoning);
    assert.equal(final.input.at(-2).call_id, "call_fixture");
    const result = final.input.at(-1);
    assert.equal(result.type, "function_call_output");
    assert.equal(result.call_id, "call_fixture");
    content = result.output;
  }
  assert.deepEqual(JSON.parse(content), { entries: [{ name: "안내.md", directory: false }], limited: false });
  assert.ok(!JSON.stringify(requests).includes("ags-shared-names-"));
  assert.doesNotMatch(JSON.stringify(requests), /로컬에서만 볼 본문|hidden\.md/);
  const logs = await (await req.get(`${base}/api/call-logs/export`, { headers })).json();
  assert.equal(logs.length, 2);
  assert.match(logs[1].body, /call_fixture/);
  if (provider === "openai") {
    assert.equal(logs[0].contextBudget.blockUsage.at(-1).includedMessages, 3);
    assert.equal(logs[0].request.maxTokens, 95);
    assert.equal(logs[1].usage.reasoningTokens, 2);
    assert.equal(logs[1].usage.outputTokens, 5);
    assert.equal(logs[0].usage.outputTokens, 10);
  }
  for (const log of logs) {
    assert.equal(log.contextBudget.blockUsage.at(-1).block, "tool");
    assert.equal(log.contextBudget.blockUsage.reduce((n, row) => n + row.estimatedTokens, 0), log.contextBudget.estimatedInput);
  }
  assert.match(logs[0].answer, /안내.md/);
  await input.fill("이번에는 일반 대화");
  await input.press("Enter");
  await page.getByText("일반 답변", { exact: true }).waitFor();
  assert.equal(requests.length, 3);
  assert.ok(!requests[2].tools && !JSON.stringify(requests[2]).includes("안내.md"));
  const ask = async message => (await req.post(`${url}/chat`, { headers,
    data: { message, workspaceScope: scope, workspaceShare: share } })).text();
  assert.match(await ask("목록 없이 답해"), /직접 답변/);
  assert.match(await ask("잘못된 도구"), /provider_failed/);
  assert.equal(requests.length, 5);
  if (provider === "openai") {
    assert.ok((await req.put(`${url}/context`, { headers, data: { ...limits, outputBudget: 15 } })).ok());
    assert.match(await ask("첫 호출 최소 예산 미달"), /workspace_tool_budget/);
    assert.equal(requests.length, 5);
  }
  assert.ok((await req.put(`${url}/context`, { headers, data: { ...limits, outputBudget: provider === "openai" ? 20 : 5 } })).ok());
  assert.match(await ask("출력 예산 소진"), /workspace_tool_budget/);
  assert.equal(requests.length, 6);
  assert.ok((await req.put(`${url}/context`, { headers, data: { ...limits, outputBudget: 100 } })).ok());
  await openFolderReadOptions(page);
  await grant.click();
  await page.getByText(root, { exact: false }).waitFor();
  await approve();
  await input.fill("직접 답변 전 한도 도달");
  await input.press("Enter");
  await page.getByText(/표시할 답변을 받기 전에 출력 예산을 모두 사용했습니다/).waitFor();
  assert.equal(requests.length, 7);
  const [failedLog] = await (await req.get(`${base}/api/call-logs/export`, { headers })).json();
  assert.equal(failedLog.status, "failed");
  assert.equal(gemini ? failedLog.usage.reasoningTokens : failedLog.usage.outputTokens, 100);
  assert.ok((await req.put(`${url}/context`, { headers, data: limits })).ok());
  const pause = once(fake, "folder-decision");
  const pending = await fetch(`${url}/chat`, { method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ message: "요청 중단 대기", workspaceScope: scope, workspaceShare: share }) });
  const [resume] = await pause;
  try {
    const cancelId = pending.headers.get("x-request-id");
    assert.ok((await req.post(`${base}/api/chat/${cancelId}/cancel`, { headers })).ok());
    assert.match(await pending.text(), /event: cancelled/);
  } finally {
    resume();
  }
  assert.equal(requests.length, 8);
  {
    await mkdir(join(folder, "자료"));
    await writeFile(join(folder, "자료", "행사.md"), "제목\n전시 개막 · 원문보호표식");
    await writeFile(join(folder, "읽을수없는.md"), Buffer.from([0xff]));
    await writeFile(join(folder, ".hidden.md"), "전시 개막 · 숨김표식");
    assert.ok((await req.put(`${url}/context`, { headers, data: { ...limits, outputBudget: 100 } })).ok());
    const searchGrant = page.getByRole("radio", { name: /첫 일치 위치/ });
    await openFolderReadOptions(page);
    await grant.click();
    await approve();
    await openFolderReadOptions(page);
    assert.ok(await grant.isChecked());
    await searchGrant.click();
    await options.getByText("이름만 허용 중").waitFor();
    await page.getByText(/첫 일치 항목의 상대 경로/).waitFor();
    assert.equal(await grant.isChecked(), false);
    await approve("허용 범위 변경");
    await input.fill("전시 개막이 나오는 문서와 줄 번호를 찾아줘");
    await input.press("Enter");
    await page.getByText("검색한 위치는 자료/행사.md 2줄입니다.", { exact: true }).waitFor();
    await checkFolderStatus(page);
    assert.equal(requests.length, 10);
    const sourceLink = page.getByRole("button", {name:"자료/행사.md · 2줄 원문 열기"});
    await sourceLink.click();
    const localSource = page.getByRole("dialog", {name:"근거 원문"});
    assert.equal(await localSource.locator("pre").innerText(), "전시 개막 · 원문보호표식");
    await localSource.getByRole("button", {name:"근거 원문 닫기"}).click();
    assert.equal(requests.length, 10);
    const definitions = definitionsOf(requests[8]);
    assert.deepEqual(definitions.map(t => t.name), ["search_workspace"]);
    const followup = requests[9];
    let shared;
    if (gemini) {
      assert.equal(followup.generationConfig.maxOutputTokens, 88);
      assert.deepEqual(definitions[0].parametersJsonSchema.required, ["query"]);
      assert.equal(requests[8].toolConfig.functionCallingConfig.mode, "AUTO");
      assert.deepEqual(followup.tools, requests[8].tools);
      assert.equal(followup.toolConfig.functionCallingConfig.mode, "NONE");
      assert.deepEqual(followup.contents.at(-2), { role: "model", parts: [geminiSearch] });
      const result = followup.contents.at(-1).parts[0].functionResponse;
      assert.equal(result.id, "call_search");
      assert.equal(result.name, "search_workspace");
      shared = result.response;
    } else if (claude) {
      assert.equal(followup.max_tokens, 88);
      assert.deepEqual(requests[8].tools[0].input_schema.required, ["query"]);
      assert.deepEqual(followup.tools, requests[8].tools);
      assert.deepEqual(followup.tool_choice, { type: "none" });
      assert.deepEqual(followup.messages.at(-2).content, [thinking,
        { type: "tool_use", id: "call_search", name: "search_workspace", input: { query: "전시 개막" } }]);
      assert.equal(followup.messages.at(-1).content[0].tool_use_id, "call_search");
      shared = JSON.parse(followup.messages.at(-1).content[0].content);
    } else {
      assert.equal(followup.max_output_tokens, 88);
      shared = JSON.parse(followup.input.at(-1).output);
    }
    assert.match(shared.hit.version, /^[a-f0-9]{64}$/);
    assert.deepEqual(shared, { hit: { path: "자료/행사.md", line: 2, version: shared.hit.version }, limited: false, skipped: true });
    assert.doesNotMatch(JSON.stringify(requests.slice(8)), /원문보호표식|숨김표식|읽을수없는\.md|ags-shared-names-/);
    const turn = (await (await req.get(url, { headers })).json()).turns.at(-1);
    assert.deepEqual(turn.workspaceReads.map(r => [r.tool, r.query, r.hit, r.skipped]), [["search_workspace", "전시 개막", shared.hit, true]]);
    const activity = await (await req.get(`${base}/api/projects/${project.id}/activity`, { headers })).json();
    assert.deepEqual(activity.slice(0, 2).map(a => [a.action, a.path, a.start, a.end]), [
      ["file", shared.hit.path, 2, 2], ["tool_search", shared.hit.path, 2, 2],
    ]);
    await input.fill("일반 대화로 복귀");
    await input.press("Enter");
    const plainTurn = page.getByRole("article").filter({ has: page.getByText("일반 대화로 복귀", { exact: true }) });
    await plainTurn.getByText("일반 답변", { exact: true }).waitFor();
    await page.getByRole("button", { name: "전송 ↑", exact: true }).waitFor();
    assert.equal(requests.length, 11);
    assert.equal(requests[10].tools, undefined);
    assert.ok(!JSON.stringify(requests[10]).includes(shared.hit.path));
  }
  {
    await openFolderReadOptions(page);
    await page.getByRole("radio", {name:/첫 일치 줄 원문.*최대 3회/}).click();
    await page.getByText(/모델이 요청하면 해당 버전/).waitFor();
    await approve();
    await input.fill("전시 개막이 적힌 줄을 인용해 줘");
    await input.press("Enter");
    await page.getByText("전시 개막 · 원문보호표식", { exact: true }).waitFor();
    await page.getByRole("button", { name: "전송 ↑", exact: true }).waitFor();
    await checkFolderStatus(page);
    const rounds = requests.slice(11);
    assert.deepEqual(rounds.map(r => definitionsOf(r)?.map(t => t.name)), [["search_workspace"], ["read_file"], provider === "openai" ? undefined : ["read_file"]]);
    const budget = r => gemini ? r.generationConfig.maxOutputTokens : claude ? r.max_tokens : r.max_output_tokens;
    const result = r => gemini ? r.contents.at(-1).parts[0].functionResponse.response
      : JSON.parse(claude ? r.messages.at(-1).content[0].content : r.input.at(-1).output);
    assert.deepEqual(rounds.map(budget), [100, 88, 80]);
    if (gemini) {
      assert.deepEqual(rounds.map(r => r.toolConfig.functionCallingConfig.mode), ["AUTO", "AUTO", "NONE"]);
      assert.deepEqual(rounds[2].tools, rounds[1].tools);
      assert.deepEqual(rounds[2].contents.slice(0, -2), rounds[1].contents);
      assert.deepEqual(rounds[1].contents.at(-2), { role: "model", parts: [geminiSearch] });
      assert.deepEqual(rounds[2].contents.at(-2), { role: "model", parts: [geminiRead] });
      for (const [round, call] of [[rounds[1], geminiSearch], [rounds[2], geminiRead]]) {
        const response = round.contents.at(-1).parts[0].functionResponse;
        assert.equal(response.name, call.functionCall.name);
        assert.equal(response.id, call.functionCall.id);
      }
    } else if (claude) {
      assert.equal(rounds[1].tool_choice.type, "auto");
      assert.equal(rounds[2].tool_choice.type, "none");
      assert.deepEqual(rounds[2].tools, rounds[1].tools);
      assert.deepEqual(rounds[2].messages.slice(0, -2), rounds[1].messages);
      assert.deepEqual(rounds[2].messages.at(-2).content.map(b => b.signature ?? b.id), ["synthetic-read-signature", "call_line"]);
      assert.equal(rounds[1].messages.at(-2).content[0].signature, thinking.signature);
      assert.equal(rounds[1].messages.at(-1).content[0].tool_use_id, "call_search");
      assert.equal(rounds[2].messages.at(-1).content[0].tool_use_id, "call_line");
    } else assert.deepEqual(rounds[2].input.slice(0, -2), rounds[1].input);
    const searchHit = result(rounds[1]).hit;
    assert.deepEqual(result(rounds[2]), { path: searchHit.path, line: 2, text: "전시 개막 · 원문보호표식" });
    assert.ok(!JSON.stringify(rounds.slice(0, 2)).includes("원문보호표식"));
    assert.doesNotMatch(JSON.stringify(rounds), /제목|숨김표식|ags-shared-names-/);
    const reads = (await (await req.get(url, { headers })).json()).turns.at(-1).workspaceReads;
    assert.deepEqual(reads.map(r => r.tool), ["search_workspace", "read_file"]);
    assert.equal(reads[1].version, searchHit.version);
    await (await req.post(`${url}/chat`, { headers, data: { message: "일반 대화" } })).text();
    assert.ok(!JSON.stringify(requests.at(-1)).includes("원문보호표식"));
    beforeReadDecision = () => writeFile(join(folder, "자료", "행사.md"), "전시 개막 · 바뀐원문");
    const beforeChange = requests.length;
    const changed = await req.post(`${url}/chat`, { headers, data: {
      message: "변경 중인 문서 검색", workspaceScope: scope, workspaceShare: `${provider}_search_line`,
    } });
    assert.match(await changed.text(), /workspace_read_failed/);
    assert.equal(requests.length, beforeChange + 2);
    const failedRead = (await (await req.get(url, { headers })).json()).turns.at(-1).workspaceReads.at(-1);
    assert.equal(failedRead.tool, "read_file");
    assert.equal(failedRead.failed, true);
    beforeReadDecision = undefined;
    const askLine = async () => (await req.post(`${url}/chat`, { headers, data: {
      message: "일치하는 원문 확인", workspaceScope: scope, workspaceShare: `${provider}_search_line`,
    } })).text();
    const exhaustedBudget = provider === "openai" ? 30 : 20;
    assert.ok((await req.put(`${url}/context`, { headers, data: { ...limits, outputBudget: exhaustedBudget } })).ok());
    const beforeBudget = requests.length;
    assert.match(await askLine(), /workspace_tool_budget/);
    assert.deepEqual(requests.slice(beforeBudget).map(budget), [exhaustedBudget, exhaustedBudget - 12]);
    assert.deepEqual((await (await req.get(url, { headers })).json()).turns.at(-1).workspaceReads.map(r => r.tool), ["search_workspace"]);
    await writeFile(join(folder, "자료", "행사.md"), "일치하지 않는 문구");
    assert.ok((await req.put(`${url}/context`, { headers, data: limits })).ok());
    const beforeMiss = requests.length;
    assert.match(await askLine(), /event: done/);
    assert.deepEqual(requests.slice(beforeMiss).map(r => definitionsOf(r)?.[0].name), ["search_workspace", provider === "openai" ? undefined : "search_workspace"]);
    assert.equal(result(requests.at(-1)).hit, null);
  }
  {
    for (const name of ["01초안", "02수정", "03검토", "04보류"]) {
      await writeFile(join(folder, `${name}.md`), "내부 검토\n전시 개막 · 비공개날짜\n전시 개막 · 내부메모");
    }
    const before = requests.length;
    const candidateGrant = page.getByRole("radio", {name:/최대 3개 문서의 일치 위치/});
    await openFolderReadOptions(page);
    await candidateGrant.click();
    await page.getByText(/서로 다른 문서에서 첫 일치 줄/).waitFor();
    assert.equal(await candidateGrant.isChecked(), true);
    await approve();
    const badge = page.getByRole("button", {name:`폴더 읽기 · 1회 허용 · ${providerLabel}에 최대 3개 문서의 일치 위치 공유`,exact:true});
    await page.setViewportSize({width:320,height:600});
    assert.ok((await badge.innerText()).includes(`${providerLabel}에 최대 3개 문서의 일치 위치 공유`));
    assert.equal(await badge.getAttribute("aria-description"),root);
    assert.ok((await badge.boundingBox()).height<100,"긴 폴더명이 대화 영역을 가림");
    await badge.click();
    assert.ok(await candidateGrant.isChecked());
    await options.getByText(root,{exact:true}).waitFor();
    await options.getByRole("button",{name:"이번 전송 허용 해제"}).scrollIntoViewIfNeeded();
    const close = await options.getByRole("button",{name:"이번 전송 구성 닫기"}).boundingBox();
    assert.ok(close.y >= (await options.boundingBox()).y,"허용 범위를 보는 동안 닫기 버튼이 가려짐");
    await page.keyboard.press("Escape");
    await page.setViewportSize({width:1440,height:850});
    await input.fill("전시 개막의 후보 문서 위치들을 찾아줘");
    await input.press("Enter");
    const turn = page.getByRole("article").filter({ hasText: "전시 개막의 후보 문서 위치들을 찾아줘" });
    await turn.getByText("후보 위치: 01초안.md, 02수정.md, 03검토.md", { exact: true }).waitFor();
    assert.equal(requests.length, before + 2);
    const last = requests.at(-1);
    const result = gemini ? last.contents.at(-1).parts[0].functionResponse.response
      : JSON.parse(claude ? last.messages.at(-1).content[0].content : last.input.at(-1).output);
    assert.deepEqual(Object.keys(result).sort(), ["hits", "limited", "skipped"]);
    assert.equal(result.limited, true);
    assert.equal(result.hits.length, 3);
    await turn.getByText("작업 폴더 조회 · 1회").click();
    for (const hit of result.hits) {
      assert.deepEqual(Object.keys(hit).sort(), ["line", "path", "version"]);
      assert.equal(hit.line, 2);
      assert.match(hit.version, /^[a-f0-9]{64}$/);
      await turn.getByText(`${hit.path} · 2줄 · 버전 ${hit.version.slice(0, 8)}`).waitFor();
    }
    assert.doesNotMatch(JSON.stringify(requests.slice(before)), /비공개날짜|내부메모|04보류|숨김표식|ags-shared-names-/);
    await checkFolderStatus(page);
    const activity = await (await req.get(`${base}/api/projects/${project.id}/activity`, { headers })).json();
    for (const hit of result.hits) assert.ok(activity.some(r => r.action === "tool_search" && r.path === hit.path && r.start === hit.line));
    const logs = await (await req.get(`${base}/api/call-logs/export`, { headers })).json();
    assert.ok(logs.some(log => log.workspaceReads?.some(read => JSON.stringify(read.hits) === JSON.stringify(result.hits))));
    await input.fill("후보 공유 종료");
    await input.press("Enter");
    await page.getByRole("article").filter({ hasText: "후보 공유 종료" }).getByText("일반 답변", { exact: true }).waitFor();
    assert.equal(requests.at(-1).tools, undefined);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /01초안|02수정|03검토/);
  }
  {
    for (const [name, date] of [["01초안", "5월 8일 초안"], ["02수정", "6월 3일 승인"]]) {
      await writeFile(join(folder, `${name}.md`), ["제외된 머리말", "안내", "일정", "전시 개막", date, "끝", "제외된 꼬리말"].join("\n"));
    }
    const before = requests.length;
    await openFolderReadOptions(page);
    await page.getByRole("radio", {name:/최대 2개 문서의 주변 원문/}).click();
    await page.getByText(/모델이 고른 최대 2개/).waitFor();
    await approve();
    await input.fill("개막 일정의 초안과 승인본을 대조해 줘");
    await input.press("Enter");
    const turn = page.getByRole("article").filter({ hasText: "개막 일정의 초안과 승인본을 대조해 줘" });
    await turn.getByText(/6월 3일 승인.*5월 8일 초안/s).last().waitFor();
    const rounds = requests.slice(before);
    assert.deepEqual(rounds.map(r => definitionsOf(r)?.[0].name), ["search_workspace", "read_search_context", provider === "openai" ? undefined : "read_search_context"]);
    const payload = r => gemini ? r.contents.at(-1).parts[0].functionResponse.response
      : JSON.parse(claude ? r.messages.at(-1).content[0].content : r.input.at(-1).output);
    const hits = payload(rounds[1]).hits;
    const { excerpts } = payload(rounds[2]);
    assert.deepEqual(excerpts.map(({ text, ...meta }) => meta), [hits[1], hits[0]].map(h => ({
      ...h, start: 2, end: 6, totalLines: 7, truncated: true, nextStart: 7,
    })));
    assert.doesNotMatch(JSON.stringify(rounds), /제외된 머리말|제외된 꼬리말|비공개날짜|내부메모/);
    await turn.getByText("작업 폴더 조회 · 3회").click();
    for (const e of excerpts) await turn.getByText(`파일 읽기 · ${e.path} · 2–6줄`).waitFor();
    await checkFolderStatus(page);
    const activity = await (await req.get(`${base}/api/projects/${project.id}/activity`, { headers })).json();
    for (const e of excerpts) assert.ok(activity.some(a => a.path === e.path && a.start === 2 && a.end === 6));
    await input.fill("문맥 공유 종료");
    await input.press("Enter");
    await page.getByRole("article").filter({ hasText: "문맥 공유 종료" }).getByText("일반 답변", { exact: true }).waitFor();
    assert.equal(requests.at(-1).tools, undefined);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /6월 3일 승인|5월 8일 초안/);
  }
  const beforeUnlink = requests.length;
  const waiting = once(fake, "folder-decision");
  const changing = ask("폴더 변경 대기");
  const [release] = await waiting;
  try {
    assert.ok((await req.put(`${base}/api/projects/${project.id}/root`, { headers, data: { previous: root, path: null } })).ok());
    assert.ok((await req.put(`${base}/api/projects/${project.id}/root`, { headers, data: { previous: null, path: folder } })).ok());
  } finally {
    release();
  }
  assert.match(await changing, /workspace_read_failed/);
  assert.equal(requests.length, beforeUnlink + 1);
  const activity = await (await req.get(`${base}/api/projects/${project.id}/activity`, { headers })).json();
  assert.equal(activity.filter(row => row.action === "tool_list").length, 1);
  assert.deepEqual(pageErrors, []);
});
test("입력창의 이번 전송 구성에서 저장한 예산과 현재 초안의 실제 입력을 확인한다", { timeout: 60_000 }, async t => {
  const { page, base, token, pageErrors } = await openBrowserWorkspace(t);
  await page.getByRole("button", { name: "첫 대화 시작" }).click();
  await page.getByRole("textbox", { name: "메시지", exact: true }).waitFor();
  const id = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const route = `${base}/api/sessions/${id}`;
  const headers = { Authorization: `Bearer ${token}` };
  const draft = page.getByRole("textbox", { name: "메시지", exact: true });
  const line = page.getByRole("button", { name: /^이번 전송 구성/ });
  const dialog = page.getByRole("dialog", { name: "이번 전송 구성" });
  const sources = await (await page.request.get(route + "/sources", { headers })).json();
  assert.ok((await page.request.put(route + "/sources", { headers, data: {
    memory: "이 대화 전용 메모", retrieval: "직접 입력한 근거", revision: sources.revision,
  } })).ok());
  await draft.fill("  이번 질문  ");
  await line.filter({ hasText: /기억 1건.*자료 1건.*약 [\d,]+토큰/ }).waitFor();
  await line.press("Enter");
  await dialog.locator("summary").filter({ hasText: /^현재 입력$/ }).click();
  assert.equal(await dialog.locator("details[open] pre").textContent(), "이번 질문");
  await dialog.locator("summary").filter({ hasText: /^자료$/ }).click();
  await dialog.locator("pre").filter({ hasText: "직접 입력한 근거" }).waitFor();
  await page.keyboard.press("Escape");
  await line.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "  이번 질문  ");
  assert.ok((await page.request.put(route + "/context", { headers, data: { turns: 0, inputBudget: 1, outputBudget: null } })).ok());
  await draft.fill("긴 질문으로 변경");
  await line.filter({ hasText: /입력 한도 초과/ }).waitFor();
  assert.doesNotMatch(await line.textContent(), /기억 1건|자료 1건/);
  assert.equal((await (await page.request.get(route, { headers })).json()).turns.length, 0);
  assert.deepEqual(pageErrors, []);
});

test("현재 대화의 프리셋을 편집해 새 지침으로 적용하고 다른 대화는 목록에서 바로 관리한다", { timeout: 60_000 }, async t => {
  const { page, token, base, pageErrors } = await openBrowserWorkspace(t);
  const headers = { Authorization: `Bearer ${token}` };
  const modelName = "fixture-long-model-name-for-composer-layout-2026";
  const connection = await page.request.put(base + "/api/settings/connections/openai", {
    headers, data: {revision:0, baseUrl:"", defaultModel:modelName, key:"fixture-only"},
  });
  assert.ok(connection.ok(), await connection.text());
  const oldResponse = await page.request.post(base + "/api/sessions", { headers });
  assert.ok(oldResponse.ok(), await oldResponse.text());
  const old = await oldResponse.json();
  await page.request.put(base + "/api/sessions/" + old.id + "/title", { headers, data: { previous: old.title, title: "이전 기록" } });
  await page.reload();
  await page.getByRole("button", { name: "＋ 새 대화", exact: true }).click();
  await page.waitForFunction(oldId => { const id = sessionStorage.getItem("ags-session"); return id && id !== oldId; }, old.id);
  const active = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const draft = page.getByRole("textbox", { name: "메시지", exact: true });
  const composer = page.locator(".conversation:visible .composer");
  const controls = composer.getByRole("group", {name:"대화 프리셋"});
  assert.equal(await controls.getByRole("button", {name:"지침 편집"}).count(),0);
  const picker = controls.getByRole("combobox", {name:"분야 프리셋", exact:true});
  const name = "내 회의록 · " + "회의 결정 및 근거 정리 ".repeat(5).trim();
  await draft.fill("이어서 작성");
  await picker.selectOption({label:"지침 편집…"});
  const editor = page.getByRole("dialog", { name: "프리셋 지침 편집" });
  await editor.getByLabel("분야 지침").waitFor();
  await page.waitForFunction(() => document.querySelector(".preset-editor-form textarea")?.value.length > 0);
  await editor.getByLabel("프리셋 이름").fill(name);
  await editor.getByLabel("분야 지침").fill("합의된 결정만 기록하세요.");
  await editor.getByRole("button", { name: "저장하고 적용" }).click();
  await editor.waitFor({ state:"hidden" });
  await controls.getByText("내 분야 프리셋", {exact:true}).waitFor();
  await picker.and(page.locator(":focus")).waitFor();
  assert.equal(await picker.locator("option:checked").textContent(), name);
  const modelButton = composer.getByRole("button", {name:"등록 모델 선택"});
  await modelButton.click();
  await page.locator(`[data-provider="openai"][data-model="${modelName}"]`).click();
  await modelButton.getByText(modelName, {exact:true}).waitFor();
  const presetChip = controls.locator("label");
  for (const width of [320, 360, 375, 480, 768, 840, 1440]) {
    await page.setViewportSize({width,height:850});
    const area = await composer.boundingBox();
    const sendButton = composer.getByRole("button", {name:"전송 ↑"});
    const send = await sendButton.boundingBox();
    assert.ok(send.x >= area.x && send.x + send.width <= area.x + area.width);
    const tools = composer.locator(".composer-tools");
    const visibleTools = await tools.boundingBox();
    assert.ok(await tools.evaluate(el=>el.scrollWidth<=el.clientWidth+1),`${width}px에서 도구가 한 줄에 들어가야 한다`);
    const model = await modelButton.boundingBox();
    for (const control of [modelButton, presetChip]) {
      assert.ok(await control.locator(".chip-value").evaluate(el => el.clientWidth > 0), `${width}px에서 선택한 이름이 가려짐`);
    }
    for (const chip of [modelButton,presetChip]) {
      const box = await chip.boundingBox();
      assert.ok(box.x >= visibleTools.x - 1 && box.x + box.width <= visibleTools.x + visibleTools.width + 1);
      assert.equal(box.height, model.height);
      if (width < 768) {
        assert.ok(box.height >= 44);
        assert.equal(box.y, model.y);
        assert.deepEqual(await sendButton.boundingBox(), send);
      }
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await modelButton.focus();
    await page.keyboard.press("Tab");
    await picker.and(page.locator(":focus")).waitFor();
    await picker.selectOption({label:"지침 편집…"});
    await editor.waitFor();
    await page.keyboard.press("Escape");
    await picker.and(page.locator(":focus")).waitFor();
    assert.equal(await picker.locator("option:checked").textContent(),name);
    await page.keyboard.press("Tab");
    await sendButton.and(page.locator(":focus")).waitFor();
  }
  assert.equal(await draft.inputValue(), "이어서 작성");
  const previewResponse = await page.request.post(base + "/api/sessions/" + active + "/context-preview", {
    headers, data: { message: "기록", limits: { turns: 0, inputBudget: null, outputBudget: null } }
  });
  assert.ok(previewResponse.ok(),await previewResponse.text());
  assert.ok((await previewResponse.json()).messages.some(m => m.content.includes("합의된 결정만 기록하세요.")));
  const row = page.locator(".session-row").filter({has:page.getByRole("button", {name:"이전 기록",exact:true})});
  await row.getByRole("button", {name:"대화 관리"}).click();
  await page.getByRole("menuitem", {name:"대화 영구 삭제",exact:true}).click();
  await page.getByRole("button", {name:"영구 삭제 확인"}).click();
  await row.waitFor({state:"detached"});
  assert.equal(await draft.inputValue(), "이어서 작성");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), active);
  await page.reload();
  await picker.selectOption({label:"지침 편집…"});
  await page.waitForFunction(() => document.querySelector(".preset-editor-form textarea")?.value === "합의된 결정만 기록하세요.");
  assert.deepEqual(pageErrors, []);
});

test("검색 중 다른 창에서 대화 이름을 바꿔도 새 이름을 다시 저장하거나 취소할 수 있다", async t => {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("작성 중인 메시지");
  const id = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const url = `${base}/api/sessions/${id}/title`;
  const headers = {authorization: `Bearer ${token}`};
  const search = page.getByRole("searchbox", {name:"대화 목록 검색"});
  const field = page.getByRole("textbox", {name:"대화 이름", exact:true});
  const trigger = page.getByRole("button", {name:"대화 관리", exact:true});
  async function conflict(previous, title, proposed) {
    await search.fill(previous);
    await trigger.click();
    await page.getByRole("menuitem", {name:"이름 변경"}).click();
    await field.fill(proposed);
    assert.ok((await page.request.put(url, {headers, data:{previous, title}})).ok());
    await field.press("Enter");
    await page.getByRole("heading", {name:title, exact:true}).waitFor();
    assert.ok(await field.isVisible(), "검색 조건이 바뀌지 않았다면 충돌한 편집을 유지해야 합니다.");
    await page.getByRole("alert").filter({hasText:title}).waitFor();
    assert.equal(await field.inputValue(), proposed);
    assert.ok(await field.evaluate(input => input === document.activeElement));
  }
  await conflict("새 대화", "다른 창의 이름", "내가 정한 이름");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", {name:"내가 정한 이름", exact:true}).waitFor();
  await page.getByText("일치하는 대화가 없습니다.", {exact:true}).waitFor();
  assert.ok(await search.evaluate(input => input === document.activeElement));
  assert.equal(await search.inputValue(), "새 대화");
  await conflict("내가 정한 이름", "최종 제목", "저장하지 않을 이름");
  await page.keyboard.press("Escape");
  await field.waitFor({state:"detached"});
  assert.ok(await search.evaluate(input => input === document.activeElement));
  await search.fill("");
  await page.getByRole("button", {name:"최종 제목", exact:true}).waitFor();
  assert.equal(await draft.inputValue(), "작성 중인 메시지");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), id);
  assert.deepEqual(pageErrors, []);
});

test("대화 이름 저장을 기다리며 메시지를 작성하면 응답이 초점을 가져가지 않는다", async t => {
  const {page, pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  await manageCurrent(page);
  await page.getByRole("menuitem", {name:"이름 변경"}).click();
  const field = page.getByRole("textbox", {name:"대화 이름", exact:true});
  await field.fill("새로운 제목");
  const release = Promise.withResolvers();
  await page.route("**/sessions/*/title", async route => {
    await release.promise;
    await route.continue();
  });
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  try {
    await Promise.all([page.waitForRequest("**/sessions/*/title"), field.press("Enter")]);
    await draft.fill("이어서");
  } finally {
    release.resolve();
  }
  await page.getByRole("heading", {name:"새로운 제목", exact:true}).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await draft.evaluate(input => input === document.activeElement));
  await page.keyboard.insertText(" 작성");
  assert.equal(await draft.inputValue(), "이어서 작성");
  assert.deepEqual(pageErrors, []);
});

test("목록 메뉴는 누른 행에 붙고 다른 대화의 이름을 바꿔도 초안과 선택을 유지한다", async t => {
  const {page, base, token, context, pageErrors} = await openBrowserWorkspace(t);
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  await page.locator(".session-link[aria-current]").waitFor();
  const firstId = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  await page.getByRole("button", {name:"＋ 새 대화"}).click();
  await page.waitForFunction(first => sessionStorage.getItem("ags-session") !== first, firstId);
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("작성 중인 초안");
  const selectedId = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  const other = page.locator(".session-row:not(:has([aria-current]))").first();
  const trigger = other.getByRole("button", {name:"대화 관리"});
  await trigger.focus();
  await trigger.press("ArrowDown");
  const menu = other.getByRole("menu", {name:"대화 관리"});
  const rename = menu.getByRole("menuitem", {name:"이름 변경"});
  await menu.locator(':focus').filter({hasText:"이름 변경"}).waitFor();
  await rename.press("End");
  await menu.locator(':focus').filter({hasText:"대화 영구 삭제"}).waitFor();
  await page.keyboard.press("Home");
  await rename.press("Enter");
  const field = other.getByRole("textbox", {name:"대화 이름"});
  await field.fill("이전 작업");
  await field.press("Enter");
  await other.getByRole("button", {name:"이전 작업",exact:true}).waitFor();
  assert.ok(await trigger.evaluate(button => button === document.activeElement));
  assert.equal(await draft.inputValue(), "작성 중인 초안");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")), selectedId);
  await trigger.click();
  await draft.click();
  await menu.waitFor({state:"hidden"});

  const touch = await context.browser().newPage({viewport:{width:360, height:640}, hasTouch:true});
  try {
    await touch.goto(base);
    await touch.getByLabel("로컬 인증 토큰").fill(token);
    await touch.getByRole("button", {name:"작업실 열기"}).click();
    await touch.getByRole("button", {name:"대화 목록 열기"}).tap();
    const button = touch.locator(".session-row").filter({has:touch.getByRole("button", {name:"이전 작업", exact:true})}).getByRole("button", {name:"대화 관리"});
    await button.tap();
    const popup = touch.getByRole("menu", {name:"대화 관리"});
    await popup.getByRole("menuitem", {name:"이름 변경"}).waitFor();
    await touch.waitForFunction(() => document.querySelector(".session-menu:popover-open")?.style.left);
    const box = await popup.boundingBox(), anchor = await button.boundingBox();
    const viewport = touch.viewportSize();
    assert.ok(box && anchor && box.x >= 0 && box.y >= 0 &&
      box.x + box.width <= viewport.width && box.y + box.height <= viewport.height);
    assert.ok(Math.min(Math.abs(box.y - anchor.y - anchor.height), Math.abs(anchor.y - box.y - box.height)) <= 5);
    await popup.getByRole("menuitem", {name:"이름 변경"}).tap();
    await touch.getByLabel("대화 이름", {exact:true}).press("Escape");
    await touch.waitForFunction(() => document.activeElement?.classList.contains("manage-session"));
    assert.ok(await button.evaluate(b => b === document.activeElement));
  } finally {
    await touch.close();
  }
  assert.deepEqual(pageErrors, []);
});

test("전체 화면에서 등록한 모델만 공급자별로 선택한다", { timeout: 60_000 }, async t => {
  const { page, token, base, pageErrors } = await openBrowserWorkspace(t);
  const headers = { Authorization: `Bearer ${token}` };
  let catalogs = 0;
  for (const provider of ["openai", "gemini"]) {
    const configured = await page.request.put(`${base}/api/settings/connections/${provider}`, {
      headers, data: {revision: 0, baseUrl: "", defaultModel: "default-fixture", key: "fixture-only"}
    });
    assert.ok(configured.ok(), await configured.text());
    await page.route(`**/api/providers/${provider}/models`, route => {
      catalogs++;
      const catalog = Array.from({length: 80}, (_, i) => ({id: `model-${i}`, name: `Model ${i}`}));
      return route.fulfill({json: [...catalog, {id: `${provider}-extra`, name: "Model Z"}, {id: "unused", name: "미사용"}]});
    });
  }
  await page.reload();
  await page.getByRole("button", {name:"첫 대화 시작"}).click();
  const quick = page.getByRole("button", {name:"등록 모델 선택"});
  await quick.click();
  const picker = page.getByRole("dialog", {name:"대화 모델 선택"});
  const originalProvider = await picker.locator('[data-model][aria-pressed="true"]').getAttribute("data-provider");
  assert.equal(await picker.locator('[data-model="default-fixture"]').count(), 2);
  assert.equal(catalogs, 0);
  await picker.getByRole("button", {name:"사용할 모델 관리"}).click();
  const settings = page.getByRole("dialog", {name:"설정", exact:true});
  const rect = await settings.boundingBox();
  assert.equal(rect.width, page.viewportSize().width);
  assert.equal(rect.height, page.viewportSize().height);
  await settings.getByLabel("대화 공급자").selectOption("gemini");
  const pin = settings.getByRole("button", {name:"gemini-extra 사용 목록"});
  await pin.scrollIntoViewIfNeeded();
  await pin.focus();
  const position = () => pin.evaluate(button => ({
    listScroll: button.closest("ul").scrollTop,
    top: Math.round(button.getBoundingClientRect().top),
    focused: document.activeElement === button,
  }));
  const before = await position();
  assert.ok(before.listScroll > 0 && before.focused);
  for (const pressed of [true, false, true]) {
    const saved = page.waitForResponse(r => r.url().endsWith("/favorites") && r.request().method() === "PUT");
    await pin.press("Space");
    assert.ok((await saved).ok());
    await settings.getByRole("button", {name:"gemini-extra 사용 목록", pressed}).waitFor();
    assert.deepEqual(await position(), before);
  }
  const catalogRequestsInSettings = catalogs;
  assert.ok(catalogRequestsInSettings >= 1);
  await settings.getByLabel("설정 닫기").click();
  await quick.click();
  await picker.locator('[data-provider="gemini"][data-model="gemini-extra"]').waitFor();
  assert.equal(await picker.locator('[data-model="unused"], [data-model="openai-extra"]').count(), 0);
  assert.equal(await picker.locator('[data-model="default-fixture"][aria-pressed="true"]').getAttribute("data-provider"), originalProvider);
  await picker.getByLabel("등록 모델 검색").fill("gemini-extra");
  assert.equal(await picker.getByRole("heading", {level:3}).count(), 1);
  await picker.getByRole("button", {name:"대화 모델 선택 닫기"}).click();
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await draft.fill("다음 질문 초안");
  await page.getByRole("button", {name:"이 대화 설정", exact:true}).click();
  const options = page.getByRole("dialog", {name:"이 대화 설정", exact:true});
  await options.waitFor();
  assert.equal(await options.getByRole("button", {name:"대화 모델", exact:true}).count(), 0);
  await options.getByRole("button", {name:"이 대화 설정 닫기"}).click();
  await page.setViewportSize({width:375, height:812});
  await quick.click();
  await picker.getByLabel("등록 모델 검색").fill("gemini-extra");
  await picker.locator('[data-provider="gemini"][data-model="gemini-extra"]').click();
  await picker.waitFor({state:"hidden"});
  assert.equal(await draft.inputValue(), "다음 질문 초안");
  await page.reload();
  await quick.waitFor();
  assert.match(await quick.textContent(), /gemini-extra/);
  assert.equal(catalogs, catalogRequestsInSettings);
  assert.deepEqual(pageErrors, []);
});


test("폴더 선택은 경로만 채우고 연결은 별도로 확정한다", async t => {
  const { page, token, base } = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(), "ags-selected-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const headers = { Authorization: `Bearer ${token}` };
  await page.request.post(base + "/api/projects", {headers, data: {name: "전시 기록"}});
  const projects = () => page.request.get(base + "/api/projects", {headers}).then(r => r.json());
  await page.route("**/api/projects", async route =>
    route.fulfill({json: {...await projects(), folderPicker: true}}));
  let selected = null;
  await page.route("**/api/projects/pick-folder", route => route.fulfill({json: {path: selected}}));
  await page.getByRole("button", {name: /^작업 패널 /}).click();
  const panel = page.getByRole("dialog", {name: "프로젝트 · 파일"});
  const field = panel.getByLabel("작업 폴더 절대 경로");
  const browse = panel.getByRole("button", {name: "폴더 찾아보기…"});
  await field.fill("기존 입력");
  await browse.click();
  await field.focus();
  assert.equal(await field.inputValue(), "기존 입력");
  selected = folder;
  await browse.click();
  await page.waitForFunction(value => document.querySelector(".project-content input[required]")?.value === value, folder);
  assert.equal((await projects()).projects[0].root, null);
  await panel.getByRole("button", {name: "읽기 전용 연결"}).click();
  const changeFolder = panel.getByText("연결 폴더 변경", {exact:true});
  await field.waitFor({state:"hidden"});
  await projectAction(page, "폴더 연결");
  await field.fill("확정 전 입력");
  await changeFolder.click();
  await changeFolder.click();
  assert.equal(await field.inputValue(), "확정 전 입력");
  assert.equal((await projects()).projects[0].root, await realpath(folder));
});

test("최근 작업 폴더에서 새 대화를 연결해 즐겨찾기와 파일 바로가기로 원문을 다시 연다", async t => {
  const { page, base, token, pageErrors } = await openBrowserWorkspace(t);
  const dir = await mkdtemp(join(tmpdir(),"ags-shortcuts-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const folder = join(dir,"전시");
  const doc = join(folder,"자료","교정.md");
  await mkdir(join(folder,"자료","작년"),{recursive:true});
  await writeFile(doc,"표지\n첫 번째 원고");
  const button = (name,scope=page) => scope.getByRole("button",{name,exact:true});
  const add = button("자료 추가");
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  const panel = page.getByRole("dialog",{name:"프로젝트 · 파일",exact:true});
  const picker = page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부"});
  const menu = page.getByRole("dialog",{name:"자료 추가"});
  const reads = [], writes = [];
  page.on("request",r => {
    if (r.url().endsWith("/file")) reads.push(r.postDataJSON());
    if (/\/(attach|chat|workspace-read|approve)$/.test(r.url())) writes.push(r.url());
  });
  async function shortcuts() {
    await add.click();
    await button("최근 자료 · 즐겨찾기",menu).click();
    await menu.getByText("파일 바로가기",{exact:true}).waitFor();
  }
  await button("첫 대화 시작").click();
  await add.click();
  await button("작업 폴더 연결").click();
  await page.getByLabel("작업 폴더 절대 경로").fill(folder);
  await button("폴더 확인").click();
  await button("만들고 대화 연결").click();
  await button("자료/",panel).click();
  await button("폴더 즐겨찾기 추가",panel).click({timeout:3000});
  await button("폴더 즐겨찾기 해제",panel).waitFor();
  await button("작년/",panel).click();
  await panel.getByText("표시할 항목이 없습니다.").waitFor();
  await panel.getByText("즐겨찾기 · 최근 폴더",{exact:true}).click();
  await button("자료/",panel.locator(".shortcut-list")).click();
  await button("교정.md",panel).click();
  await button("파일 바로가기 추가",panel).click();
  await button("파일 바로가기 해제",panel).waitFor();
  await shortcuts();
  await button("자료/교정.md",menu).click();
  await button("파일 바로가기 해제",picker).click();
  await button("파일 바로가기 추가",picker).waitFor();
  await page.keyboard.press("Escape");
  await button("파일 바로가기 추가",panel).click();
  await button("파일 바로가기 해제",panel).waitFor();
  await panel.getByRole("button",{name:panelCloseName}).click();
  await writeFile(doc,"표지\n교정 후 최신 원고");
  await page.reload();
  await button("＋ 새 대화").click();
  await page.locator(".conversation:visible .section-label").waitFor({state:"hidden"});
  await draft.fill("다시 쓸 초안");
  await add.click();
  await button("작업 폴더 연결").click();
  await page.getByText("최근 작업 폴더",{exact:true}).click();
  await page.locator(".recent-roots button").filter({hasText:"전시"}).click();
  await button("이 섹션에 연결").click();
  await button("자료/",panel).waitFor();
  await panel.getByRole("button",{name:panelCloseName}).click();
  await page.setViewportSize({width:375,height:812});
  const before = reads.length;
  await shortcuts();
  await button("자료/",menu).waitFor();
  assert.equal(await menu.evaluate(el => el.scrollWidth<=el.clientWidth),true);
  assert.equal(reads.length,before);
  await button("자료/작년/",menu).click();
  await picker.getByText("표시할 항목이 없습니다.").waitFor();
  await page.keyboard.press("Escape");
  await add.and(page.locator(":focus")).waitFor();
  await shortcuts();
  await button("자료/교정.md",menu).click();
  await picker.getByText("교정 후 최신 원고",{exact:true}).first().waitFor();
  assert.equal(reads.at(-1).path,"자료/교정.md");
  assert.ok(reads.at(-1).rootKey);
  await page.keyboard.press("Escape");
  await rm(doc);
  await shortcuts();
  await button("자료/교정.md",menu).click();
  await picker.getByRole("alert").filter({hasText:"경로를 찾을 수 없습니다"}).waitFor();
  await picker.getByText("즐겨찾기 · 최근 폴더",{exact:true}).click();
  await button("자료/교정.md 바로가기 해제",picker).click();
  await button("자료/교정.md 바로가기 해제",picker).waitFor({state:"detached"});
  await page.keyboard.press("Escape");
  assert.equal(await draft.inputValue(),"다시 쓸 초안");
  assert.deepEqual(writes,[]);
  const headers = {authorization:"Bearer "+token};
  const project = (await (await page.request.get(base+"/api/projects",{headers})).json()).projects[0];
  const api = base+"/api/projects/"+project.id;
  const pin = data => page.request.put(api+"/shortcuts",{headers,data:{kind:"folder",rootKey:project.rootKey,pinned:true,...data}});
  assert.equal((await pin({path:"../밖"})).status(),400);
  assert.equal((await pin({path:".git"})).status(),400);
  assert.equal((await pin({path:"자료",rootKey:"stale"})).status(),409);
  assert.equal((await pin({path:"자료",kind:"file"})).status(),409);
  assert.equal((await page.request.post(api+"/entries",{headers,data:{path:"자료",rootKey:"stale"}})).status(),409);
  assert.deepEqual((await (await page.request.get(api+"/shortcuts",{headers})).json()).favorites,[{kind:"folder",path:"자료"}]);
  assert.deepEqual(pageErrors,[]);
});

test("입력창에서 드롭과 @로 연결된 파일을 골라 확인한 줄만 첨부한다", async t => {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  const folder = await mkdtemp(join(tmpdir(),"ags-drop-"));
  t.after(() => rm(folder,{recursive:true,force:true}));
  await mkdir(join(folder,"자료"));
  await writeFile(join(folder,"기준.md"),"다른 문서");
  await writeFile(join(folder,"자료","기준.md"),"뒷부분 제외\n채택한 결정\n근거 한 줄\n제외");
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  const button = (name,scope=page) => scope.getByRole("button",{name,exact:true});
  const picker = page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부"});
  const list = page.getByRole("listbox",{name:"연결 폴더 파일"});
  const reads = [], sends = [], attachments = [];
  page.on("request",request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/file")) reads.push(request.postDataJSON());
    if (path.endsWith("/attach")) attachments.push(request.postDataJSON());
    if (/\/(chat|approve|workspace-read)$/.test(path)) sends.push(path);
  });
  async function drop(names) {
    await draft.evaluate((el,names) => {
      const dataTransfer = new DataTransfer();
      for (const name of names) dataTransfer.items.add(new File(["외부 본문"],name));
      el.dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer}));
    },names);
  }
  await button("첫 대화 시작").click();
  await draft.fill("원래 초안");
  const cdp = await page.context().newCDPSession(page);
  const box = await draft.boundingBox();
  for (const type of ["dragEnter","dragOver","drop"]) {
    await cdp.send("Input.dispatchDragEvent",{type,x:box.x+12,y:box.y+10,
      data:{items:[],files:[folder],dragOperationsMask:1}});
  }
  const folderDialog = page.getByRole("dialog",{name:"작업 폴더 연결"});
  await folderDialog.getByText(/전체 경로를 알 수 없습니다/).waitFor();
  assert.equal(await folderDialog.getByLabel("작업 폴더 절대 경로").inputValue(),"");
  await page.keyboard.press("Escape");
  await cdp.detach();
  await drop(["기준.md"]);
  await page.getByText(/먼저 작업 폴더를 연결/).waitFor({timeout:3000});
  assert.equal(await draft.inputValue(),"원래 초안");
  await button("작업 폴더 연결").click();
  await page.getByLabel("작업 폴더 절대 경로").fill(folder);
  await button("폴더 확인").click();
  await button("만들고 대화 연결").click();
  const panel = page.getByRole("dialog",{name:"프로젝트 · 파일"});
  await button("기준.md",panel).waitFor();
  await panel.getByRole("button",{name:panelCloseName}).click();
  await page.setViewportSize({width:375,height:812});
  await draft.fill("이메일 me@example.org");
  assert.equal(await list.count(),0);
  await draft.fill("검토 요청 @기준");
  await list.getByRole("option",{name:"자료/기준.md"}).waitFor();
  assert.equal(await list.evaluate(el => el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().top>=0),true);
  assert.deepEqual(reads,[]);
  await draft.press("ArrowDown");
  await draft.dispatchEvent("keydown",{key:"Enter",isComposing:true});
  assert.deepEqual(sends,[]);
  await draft.press("Enter");
  await button("2줄 선택",picker).waitFor();
  assert.equal(reads.at(-1).path,"자료/기준.md");
  assert.ok(reads.at(-1).rootKey);
  assert.ok(await button("프로젝트 파일 발췌 첨부 닫기",picker).evaluate(el=>el.clientHeight<=48));
  await page.keyboard.press("Escape");
  assert.equal(await draft.inputValue(),"검토 요청 @기준");
  await draft.press("ArrowDown");
  await list.waitFor();
  await draft.press("Escape");
  await draft.fill("취소 @기");
  await list.waitFor();
  await draft.press("Escape");
  await list.waitFor({state:"hidden"});
  assert.equal(await draft.inputValue(),"취소 @기");
  await draft.fill("원래 초안");
  await drop(["기준.md","다른.md"]);
  await page.getByText(/하나씩/).waitFor();
  await drop(["기준.md"]);
  await list.getByRole("option",{name:"자료/기준.md"}).waitFor();
  assert.equal(await list.getByRole("option").count(),2);
  assert.equal(reads.length,1);
  await list.getByRole("option",{name:"자료/기준.md"}).click();
  await picker.getByText("채택한 결정",{exact:true}).first().waitFor();
  assert.equal((await picker.innerText()).includes("외부 본문"),false);
  await page.keyboard.press("Escape");
  assert.deepEqual(attachments,[]);
  await draft.fill("질문 @기준 뒤 문장");
  await draft.evaluate(el => el.setSelectionRange(6,6));
  await draft.press("Backspace");
  await list.getByRole("option",{name:"자료/기준.md"}).click();
  await button("2줄 선택",picker).click();
  await button("3줄 선택",picker).click({modifiers:["Shift"]});
  await button("현재 대화에 첨부",picker).click();
  await draft.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"질문  뒤 문장");
  assert.equal(await draft.evaluate(el=>el.selectionStart),3);
  assert.deepEqual(attachments.map(a=>[a.path,a.start,a.end]),[["자료/기준.md",2,3]]);
  assert.deepEqual(sends,[]);
  const headers = {authorization:"Bearer "+token};
  const project = (await (await page.request.get(base+"/api/projects",{headers})).json()).projects[0];
  const endpoint = base+"/api/projects/"+project.id+"/file-names";
  const post = data => page.request.post(endpoint,{headers,data});
  assert.equal((await post({root:"stale",query:""})).status(),409);
  assert.equal((await post({root:project.root,droppedPath:join(tmpdir(),"기준.md")})).status(),403);
  assert.deepEqual(pageErrors,[]);
});

test("미소속 대화에서 폴더를 먼저 확인하고 승인 후 연결하며 같은 폴더는 재사용한다", async t => {
  const {page,base,token,pageErrors} = await openBrowserWorkspace(t);
  const temp = await mkdtemp(join(tmpdir(),"ags-folder-"));
  t.after(() => rm(temp,{recursive:true,force:true}));
  const folder = join(temp,"전시 원고");
  await mkdir(folder);
  await writeFile(join(folder,"작품.md"),"승인 자료");
  const headers = {authorization:`Bearer ${token}`};
  const catalog = () => page.request.get(`${base}/api/projects`,{headers}).then(r => r.json());
  const button = (name,scope=page) => scope.getByRole("button",{name,exact:true});
  const draft = page.getByRole("textbox",{name:"메시지",exact:true});
  const dialog = page.getByRole("dialog",{name:"작업 폴더 연결",exact:true});
  const panel = page.getByRole("dialog",{name:"프로젝트 · 파일",exact:true});
  const path = dialog.getByLabel("작업 폴더 절대 경로");
  const name = dialog.getByLabel("프로젝트 이름");
  const sends = [];
  page.on("request",r => {
    if (/\/(chat|workspace-read|approve|propose)$/.test(r.url())) sends.push(r.url());
  });
  async function open() {
    await button("자료 추가").click();
    await button("작업 폴더 연결").click();
    await dialog.waitFor();
  }
  await button("첫 대화 시작").click();
  await draft.fill("작업 중인 초안");
  const id = await page.evaluate(() => sessionStorage.getItem("ags-session"));
  await page.setViewportSize({width:375,height:812});
  await open();
  await path.fill(join(temp,"없음"));
  await button("폴더 확인",dialog).click();
  await dialog.getByRole("alert").waitFor();
  await path.fill(`"${folder}"`);
  await button("폴더 확인",dialog).click();
  assert.equal(await name.inputValue(),"전시 원고");
  const writeOption = dialog.getByLabel("승인형 저장 허용");
  assert.equal(await writeOption.isChecked(),false);
  assert.ok(await writeOption.evaluate(el => el.clientWidth <= el.clientHeight * 2));
  assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  await page.keyboard.press("Escape");
  await button("자료 추가").and(page.locator(":focus")).waitFor();
  assert.equal((await catalog()).projects.length,0);
  assert.equal(await draft.inputValue(),"작업 중인 초안");
  const post = (endpoint,data) => page.request.post(`${base}/api/projects/${endpoint}`,{headers,data});
  const preview = await (await post("folder-preview",{path:folder})).json();
  const input = {path:preview.path,key:preview.key,sessionId:id,sectionRevision:0,name:"전시",writable:true};
  assert.equal((await post("connect-folder",input)).status(),400);
  assert.equal((await post("connect-folder",{...input,approved:true,key:"stale"})).status(),409);
  assert.equal((await post("connect-folder",{...input,approved:true,sectionRevision:1})).status(),409);
  assert.equal((await catalog()).projects.length,0);
  await open();
  await path.fill(folder);
  await button("폴더 확인",dialog).click();
  await name.fill("교정");
  await button("만들고 대화 연결",dialog).click();
  await button("작품.md",panel).waitFor();
  assert.equal(await panel.locator(".project-breadcrumb").innerText(),"교정 / 일반");
  await panel.getByRole("button",{name:panelCloseName}).click();
  assert.equal(await draft.inputValue(),"작업 중인 초안");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("ags-session")),id);
  const saved = await catalog();
  assert.equal(saved.projects[0].writable,false);
  assert.equal(saved.projects[0].root,await realpath(folder));
  await page.setViewportSize({width:1366,height:820});
  await page.route("**/api/projects", async route => route.fulfill({json:{...await catalog(),folderPicker:true}}));
  let selected = null;
  await page.route("**/api/projects/pick-folder",route => selected === false
    ? route.fulfill({status:503,json:{error:"folder_picker_unavailable"}})
    : route.fulfill({json:{path:selected}}));
  await page.reload();
  await button("＋ 새 대화").click();
  await page.locator(".conversation:visible .section-label").waitFor({state:"hidden"});
  await draft.fill("다른 초안");
  await open();
  const browse = button("폴더 찾아보기…",dialog);
  await browse.click();
  await path.focus();
  assert.equal(await path.inputValue(),"");
  selected = false;
  await browse.click();
  await dialog.getByRole("alert").waitFor();
  selected = folder;
  await browse.click();
  await dialog.getByRole("option",{name:"교정 / 일반"}).waitFor({state:"attached"});
  assert.equal(await name.count(),0);
  assert.equal(await dialog.getByLabel("승인형 저장 허용").count(),0);
  await button("이 섹션에 연결",dialog).click();
  await button("작품.md",panel).waitFor();
  assert.equal(await draft.inputValue(),"다른 초안");
  assert.deepEqual(await catalog(),saved);
  await panel.getByRole("button",{name:panelCloseName}).click();
  await button("＋ 새 대화").click();
  await page.locator(".conversation:visible .section-label").waitFor({state:"hidden"});
  await draft.fill("저장 전 초안");
  await open();
  selected = join(temp,"새 원고");
  await mkdir(selected);
  await browse.click();
  await dialog.getByLabel("승인형 저장 허용").check();
  await page.route("**/api/projects/connect-folder",async route => {
    const result = await route.fetch();
    assert.equal(result.ok(),true);
    await route.abort();
  },{times:1});
  await button("만들고 대화 연결",dialog).click();
  await dialog.getByText(/새로고침해 대화 소속/).waitFor();
  await page.reload();
  await page.locator(".conversation:visible .section-label").filter({hasText:"새 원고"}).waitFor();
  assert.equal(await draft.inputValue(),"저장 전 초안");
  const after = await catalog();
  assert.equal(after.projects.length,2);
  assert.equal(after.projects.find(p=>p.name==="새 원고").writable,true);
  assert.deepEqual(sends,[]);
  assert.deepEqual(pageErrors,[]);
});

test("입력창 자료 추가에서 미소속 대화를 연결하고 현재 섹션의 파일과 웹 자료를 연다", async t => {
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t);
  const button = (name, scope = page) => scope.getByRole("button", {name, exact:true});
  const add = button("자료 추가");
  const menu = page.getByRole("dialog", {name:"자료 추가", exact:true});
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  const panel = page.getByRole("dialog", {name:"프로젝트 · 파일", exact:true});
  const headers = {authorization:`Bearer ${token}`};
  const writes = [];
  page.on("request", r => {
    if (r.method() !== "GET" && /\/(root|chat|workspace-read|compare|github)$/.test(new URL(r.url()).pathname))
      writes.push(r.url());
  });
  await button("첫 대화 시작").click();
  await draft.fill("아직 보내지 않은 질문");
  assert.equal(await add.count(),1);
  const open = async () => {
    await add.click();
    await button("파일 줄 첨부",menu).and(page.locator(":focus")).waitFor();
    const box = await menu.boundingBox();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x+box.width <= page.viewportSize().width);
    assert.ok(box.y+box.height <= (await add.boundingBox()).y+1);
  };
  await open();
  assert.equal(await button("프로젝트 자료",menu).count(),0);
  await page.keyboard.press("Escape");
  await page.getByRole("button",{name:/^작업 패널 /}).click();
  await panel.getByRole("heading",{name:"내 폴더 연결"}).waitFor();
  await button("예제 프로젝트로 둘러보기",panel).click();
  await panel.locator(".project-breadcrumb").waitFor();
  await panel.getByRole("button",{name:panelCloseName}).click();
  const entries = [];
  page.on("request", r => {
    if (new URL(r.url()).pathname.endsWith("/entries")) entries.push(r.url());
  });
  await open();
  await button("작업 폴더 연결",menu).click();
  await page.getByLabel("작업 폴더 절대 경로").and(page.locator(":focus")).waitFor();
  assert.equal(await panel.count(),0);
  await page.keyboard.press("Escape");
  await add.and(page.locator(":focus")).waitFor();
  await open();
  await button("파일 줄 첨부",menu).click();
  const picker = page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부"});
  const select = picker.getByRole("combobox",{name:"프로젝트 선택"});
  await select.waitFor();
  assert.equal(await select.inputValue(),"");
  assert.deepEqual(entries,[]);
  await select.selectOption({label:"전시 준비 예제"});
  await button("STATUS.md",picker).waitFor();
  await page.keyboard.press("Escape");
  const move=page.getByRole("dialog",{name:"섹션으로 이동",exact:true});
  const viewport = page.viewportSize();
  await page.setViewportSize({width:375,height:812});
  await open();
  await button("기존 섹션에 연결",menu).click();
  await expectSectionMoveFocus(move, () => page.keyboard.press("Escape"), add);
  await page.setViewportSize(viewport);
  // The composer still owns the return focus when a title editor is open in the sidebar.
  const search = page.getByRole("searchbox", {name:"대화 목록 검색"});
  const title = page.getByRole("textbox", {name:"대화 이름", exact:true});
  await search.fill("새 대화");
  await manageCurrent(page);
  await page.getByRole("menuitem", {name:"이름 변경"}).click();
  await title.fill("편집 중인 이름");
  await open();
  await button("기존 섹션에 연결",menu).click();
  await move.getByLabel("이동할 섹션").selectOption({index:1});
  await expectSectionMoveFocus(move, () => button("이동",move).click(), add);
  await add.and(page.locator(":focus")).waitFor();
  assert.equal(await title.inputValue(), "편집 중인 이름");
  await title.press("Escape");
  await search.fill("");
  const label=await page.locator(".conversation:visible .section-label").innerText();
  assert.equal(await page.locator(".conversation:visible header").getByRole("button",{name:/파일 열기$/}).count(),0);
  for (const width of [320,375,999,1000,1366]) {
    await page.setViewportSize({width,height:812});
    await open();
    assert.ok((await menu.innerText()).includes(label));
    assert.equal(await button("프로젝트 자료",menu).isVisible(),width<1000);
    assert.equal(await button("프로젝트 자료 바로가기").isVisible(),width>=1000);
    assert.equal(await menu.getByRole("button",{name:/^(연결 폴더 변경|프로젝트 파일 열기|지식 안내도)$/}).count(),0);
    await page.keyboard.press("Escape");
    await add.and(page.locator(":focus")).waitFor();
  }
  await button("프로젝트 자료 바로가기").click();
  await button("연결 폴더 변경",page.getByRole("dialog",{name:"프로젝트 자료",exact:true})).click();
  await panel.getByLabel("작업 폴더 절대 경로").and(page.locator(":focus")).waitFor();
  await panel.getByRole("button",{name:panelCloseName}).click();
  await openPanelPage(page,"프로젝트 파일");
  await button("STATUS.md",panel).waitFor();
  assert.equal(await panel.locator(".project-breadcrumb").innerText(),label);
  await openPanelPage(page,"지식 안내도");
  const knowledge=page.getByRole("dialog",{name:"지식 안내도",exact:true});
  await knowledge.locator(".knowledge-body").getByText(label,{exact:true}).waitFor();
  await knowledge.getByRole("button",{name:panelCloseName}).click();
  await page.setViewportSize({width:375,height:812});
  await open();
  await button("프로젝트 자료",menu).click();
  const web=page.getByRole("dialog",{name:"프로젝트 자료",exact:true});
  await web.getByText(label,{exact:true}).waitFor();
  await button("웹 링크",web).click();
  await button("링크 추가",web).click();
  await web.getByLabel("HTTPS 주소").waitFor();
  await page.keyboard.press("Escape");
  await add.and(page.locator(":focus")).waitFor();
  await open();
  await button("파일 줄 첨부",menu).click();
  await page.getByRole("dialog",{name:"프로젝트 파일 발췌 첨부"}).waitFor();
  await page.keyboard.press("Escape");
  await add.and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(),"아직 보내지 않은 질문");
  assert.deepEqual(writes,[]);
  const sessions = await (await page.request.get(`${base}/api/sessions`,{headers})).json();
  assert.equal(sessions.length,1);
  assert.equal(sessions[0].sectionLabel,label);
  assert.deepEqual(pageErrors,[]);
});

test("핵심 과업의 클릭 수와 화면 전환 수를 측정한다", { timeout: 60_000 }, async t => {
  const reply = "개막 전에 안내문을 확정하세요.";
  const prompts = [];
  const provider = createServer(async (req, res) => {
    assert.equal(req.url, "/openai/v1/chat/completions");
    let body = "";
    for await (const chunk of req) body += chunk;
    prompts.push(JSON.parse(body).messages);
    if (!prompts.at(-1).at(-1).content.includes("실패 예제")) {
      const event = {choices:[{delta:{content:reply}, finish_reason:"stop"}]};
      res.writeHead(200, {"content-type":"text/event-stream"}).end(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
    } else {
      res.writeHead(429, {"content-type":"application/json"}).end('{"error":"fixture quota reached"}');
    }
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => new Promise(resolve => provider.close(resolve)));
  const {page, base, token, pageErrors} = await openBrowserWorkspace(t, provider.address().port, "", true);
  await page.setViewportSize({width:900, height:800});
  const headers = {authorization:`Bearer ${token}`};
  assert.ok((await page.request.put(`${base}/api/settings/collaboration`, {headers, data:{enabled:true}})).ok());
  const button = (scope, name) => scope.getByRole("button", {name, exact:true});
  const project = page.getByRole("dialog", {name:"프로젝트 · 파일", exact:true});
  const openProject = page.getByRole("button", {name:/^작업 패널 /});
  const draft = page.getByRole("textbox", {name:"메시지", exact:true});
  await openProject.click();
  await button(project, "예제 프로젝트로 둘러보기").click();
  await startSectionChat(page);
  await project.waitFor({state:"hidden"});
  await draft.waitFor();

  // Count browser events only between the start and the visible result of each task.
  async function measure(name, limits, perform) {
    await page.evaluate(() => {
      let clicks = 0;
      const count = event => { if (event.isTrusted) clicks++; };
      const screen = () => {
        const modal = document.querySelector("dialog:modal");
        return modal ? modal.getAttribute("aria-label") ?? modal.querySelector("h2")?.textContent ?? "대화상자" : "대화";
      };
      const screens = [screen()];
      const record = () => {
        const active = screen();
        if (active !== screens.at(-1)) screens.push(active);
      };
      const observer = new MutationObserver(record);
      observer.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:["open"]});
      document.addEventListener("click", count, true);
      window.finishPathMeasurement = () => {
        record();
        observer.disconnect();
        document.removeEventListener("click", count, true);
        return {clicks, screens};
      };
    });
    await perform();
    const {clicks, screens} = await page.evaluate(() => window.finishPathMeasurement());
    t.diagnostic(`${name}: 클릭 ${clicks}회, 화면 전환 ${screens.length - 1}회 (${screens.join(" → ")})`);
    assert.ok(clicks > 0 && clicks <= limits.clicks, `${name}: ${clicks} clicks`);
    assert.ok(screens.length - 1 <= limits.transitions, screens.join(" → "));
  }

  await measure("파일 줄을 첨부해 질문", {clicks:8, transitions:2}, async () => {
    await openProject.click();
    await button(project, "STATUS.md").click();
    await button(project, "3줄 선택").click();
    await button(project, "4줄 선택").click({modifiers:["Shift"]});
    await button(project, "현재 대화에 첨부").click();
    await project.getByText("3–4줄을 첨부했습니다.", {exact:true}).waitFor();
    await button(project, panelCloseName).click();
    await draft.click();
    await draft.fill("선택한 줄의 결정을 알려줘");
    await button(page, "전송 ↑").click();
    await page.getByRole("article").getByText(reply, {exact:true}).waitFor();
    for (const line of ["목표는 토요일 개막 전에 관람 안내문을 확정하는 것이다.", "전시 소개에는 발굴 조사 연표를 넣기로 했다."]) {
      assert.ok(prompts[0].some(message => message.content.includes(line)), line);
    }
  });

  await openProject.click();
  await startSectionChat(page);
  await project.waitFor({state:"hidden"});
  const question = "선택한 줄의 결정을 알려줘";
  await draft.fill("선택한 줄의");
  const picker = page.getByRole("dialog", {name:"프로젝트 파일 발췌 첨부", exact:true});
  await openComposerSource(page, "파일 줄 첨부");
  await picker.waitFor();
  await page.keyboard.press("Escape");
  await button(page, "자료 추가").and(page.locator(":focus")).waitFor();
  assert.equal(await draft.inputValue(), "선택한 줄의");
  assert.equal(prompts.length, 1);
  async function attachAndSend() {
    const before = prompts.length;
    await button(page, "자료 추가").click();
    await button(page.getByRole("dialog",{name:"자료 추가",exact:true}), "파일 줄 첨부").click();
    await button(picker, "STATUS.md").click();
    await button(picker, "3줄 선택").click();
    await button(picker, "4줄 선택").click({modifiers:["Shift"]});
    await button(picker, "현재 대화에 첨부").click();
    await draft.and(page.locator(":focus")).waitFor();
    assert.equal(await draft.inputValue(), "선택한 줄의");
    assert.equal(prompts.length, before);
    await draft.fill(question);
    await button(page, "전송 ↑").click();
    await page.getByRole("article").getByText(reply, {exact:true}).waitFor();
    assert.deepEqual(prompts.at(-1), prompts[0]);
  }
  await measure("입력창 ＋에서 파일 줄을 첨부해 질문", {clicks:7, transitions:2}, attachAndSend);

  const review = page.getByRole("dialog", {name:"독립 검토", exact:true});
  async function acceptReview() {
    const before = prompts.length;
    assert.equal(await review.getByRole("combobox", {name:"검토 모델", exact:true}).inputValue(), JSON.stringify(["mock", ""]));
    assert.equal(await review.getByLabel("검토 모델에 보낼 내용").inputValue(), reply);
    await button(review, "승인하고 검토 요청").click();
    const excerpt = review.getByLabel("반영할 검토 내용");
    await excerpt.waitFor();
    assert.ok((await excerpt.inputValue()).includes(reply));
    await excerpt.click();
    await excerpt.fill("안내문을 확정하세요.");
    await button(review, "입력창에 추가").click();
    await review.waitFor({state:"hidden"});
    await draft.and(page.locator(":focus")).waitFor();
    assert.equal(await draft.inputValue(), "기존 초안\n\n안내문을 확정하세요.");
    await page.keyboard.type("!");
    assert.equal(await draft.inputValue(), "기존 초안\n\n안내문을 확정하세요.!");
    assert.equal(prompts.length, before);
  }
  await draft.fill("기존 초안");
  await measure("파일 탭에서 독립 검토로 전환해 의견을 초안에 반영", {clicks:6, transitions:3}, async () => {
    await openPanelPage(page, "독립 검토");
    await button(review, "마지막 답변 추가").click();
    await acceptReview();
    assert.equal(prompts.length, 2);
  });

  await draft.fill("실패 예제");
  await button(page, "전송 ↑").click();
  const failed = page.getByRole("article").filter({hasText:"실패 예제"});
  await button(failed, "실패한 호출 보기").waitFor();
  await measure("실패 원문 확인", {clicks:1, transitions:1}, async () => {
    await button(failed, "실패한 호출 보기").click();
    const log = page.getByRole("dialog", {name:"실패한 호출", exact:true});
    await log.getByText("실패 · HTTP 429", {exact:true}).waitFor();
    await log.locator("pre").filter({hasText:"fixture quota reached"}).waitFor();
    assert.equal(prompts.length, 3);
  });
  await button(page, "실패한 호출 닫기").click();
  await page.setViewportSize({width:375,height:812});
  await openPanelPage(page,"프로젝트 파일");
  await startSectionChat(page);
  await project.waitFor({state:"hidden"});
  await draft.fill("선택한 줄의");
  const send = button(page, "전송 ↑");
  const tools = page.locator(".conversation:visible .composer-tools");
  const initial = await send.boundingBox();
  const add = button(page, "자료 추가");
  const pinned = await add.boundingBox();
  assert.ok(pinned && pinned.x >= 0 && pinned.width >= 44 && pinned.height >= 44 && pinned.x + pinned.width < initial.x);
  assert.ok(initial && initial.x >= 0 && initial.x + initial.width <= 375 && initial.y + initial.height <= 812);
  await tools.evaluate(el => {
    el.scrollLeft = el.scrollWidth;
    if (el.scrollWidth > el.clientWidth && el.scrollLeft === 0) throw new Error("입력 도구를 스크롤할 수 없습니다.");
  });
  assert.deepEqual(await send.boundingBox(),initial);
  assert.deepEqual(await add.boundingBox(),pinned);
  await measure("375px 입력창 ＋에서 파일 줄을 첨부해 질문", {clicks:7, transitions:2}, attachAndSend);
  await page.setViewportSize({width:900,height:800});
  await draft.fill("기존 초안\n\n");
  await measure("답변에서 바로 독립 검토한 문장을 초안에 반영", {clicks:6, transitions:2}, async () => {
    const answer = page.getByRole("article").getByText(reply, {exact:true});
    await answer.scrollIntoViewIfNeeded();
    const box = await answer.boundingBox();
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, {steps:6});
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.getSelection().toString()), reply);
    await button(page, "문장 독립 검토").click();
    await acceptReview();
  });
  assert.deepEqual(pageErrors, []);
});
