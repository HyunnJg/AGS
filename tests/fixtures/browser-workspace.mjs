import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright";

export const panelCloseName = /^(패널 닫기|대화로 돌아가기)$/;

export async function openSidebar(page) {
  await page.locator(".sidebar-drawer:modal").waitFor({state:"hidden"});
  await page.getByRole("button", {name:"대화 목록 열기"}).click();
  await page.locator(".sidebar-drawer:modal").waitFor();
}

export async function closeSidebar(page) {
  await page.getByRole("button", {name:"대화 목록 닫기"}).click();
  await page.locator(".sidebar-drawer:modal").waitFor({state:"hidden"});
}

export async function reachSidebar(page) {
  const panel = page.locator(".workspace-panel:modal");
  if (await panel.isVisible()) await panel.getByRole("button", {name:panelCloseName}).click();
  if (!await page.locator(".sidebar-drawer:modal").isVisible() &&
      await page.getByRole("button", {name:"대화 목록 열기"}).isVisible()) await openSidebar(page);
}

export async function startSectionChat(page) {
  const label = await page.locator(".workspace-panel[open] .project-breadcrumb").innerText();
  await reachSidebar(page);
  const name = label + " 대화 만들기";
  const changed = page.waitForResponse(r => new URL(r.url()).pathname === "/api/sessions" && r.request().method() === "POST" && r.ok());
  await page.getByRole("button", {name, exact:true}).click();
  const chat = await (await changed).json();
  await page.waitForFunction(id => sessionStorage.getItem("ags-session") === id, chat.id);
}

export async function projectAction(page, action, projectName) {
  if (!projectName && action !== "새 프로젝트") {
    projectName = await page.locator(".workspace-panel[open] .project-breadcrumb span").first().innerText();
  }
  await reachSidebar(page);
  if (action === "새 프로젝트") {
    await page.getByRole("button", {name:"＋ 새 프로젝트", exact:true}).click();
    return;
  }
  const name = projectName + " 프로젝트 관리";
  await page.getByRole("button", {name, exact:true}).click();
  await page.getByRole("dialog", {name, exact:true}).getByRole("button", {name:action, exact:true}).click();
}

export async function openComposerSource(page, name) {
  await page.getByRole("button", {name:"자료 추가", exact:true}).click();
  await page.getByRole("dialog", {name:"자료 추가", exact:true}).getByRole("button", {name, exact:true}).click();
}

export async function openProjectMaterials(page) {
  await page.locator(".workspace-rail").waitFor({state:"attached"});
  const shortcut = page.getByRole("button",{name:"프로젝트 자료 바로가기",exact:true});
  if (await shortcut.isVisible()) await shortcut.click();
  else await openComposerSource(page,"프로젝트 자료");
}

export async function openPanelPage(page, name) {
  // After reload, wait for the workspace to mount before checking which navigation is visible.
  const rail = page.locator(".workspace-rail");
  await rail.waitFor({state:"attached"});
  if (await rail.isVisible()) {
    const label = name === "첨부 자료" ? "현재 대화 첨부" : name;
    const shortcut = rail.getByRole("button", {name:label + " 바로가기", exact:true});
    if (await shortcut.isVisible()) {
      if (await shortcut.getAttribute("aria-pressed") !== "true") await shortcut.click();
    } else {
      await page.keyboard.press("Control+k");
      const command = page.getByRole("combobox",{name:"명령 검색"});
      await command.fill(label);
      await command.press("Enter");
    }
    return;
  }
  if (!await page.locator(".workspace-panel[open]").isVisible()) {
    await page.getByRole("button", {name:/^작업 패널 /}).click();
  }
  const tab = page.getByRole("group", {name:"작업 패널 전환"}).getByRole("button", {name, exact:true});
  if (await tab.getAttribute("aria-current") !== "page") await tab.click();
}

export async function chooseReplyAction(root, name) {
  await root.getByRole("button",{name:"답변 더보기",exact:true}).click();
  await root.getByRole("menu",{name:"답변 더보기"}).getByRole("menuitem",{name,exact:true}).click();
}

export async function openFolderReadOptions(page) {
  await page.getByRole("button", {name:/^이번 전송 구성/}).click();
  const dialog = page.getByRole("dialog", {name:"이번 전송 구성",exact:true});
  await dialog.getByText(/저장한 첨부/).waitFor();
  return dialog;
}

export async function checkFolderStatus(page, allowed = false) {
  const dialog = await openFolderReadOptions(page);
  await dialog.getByRole("region",{name:"이번 전송의 폴더 읽기"}).getByText(allowed ? "이번 전송 허용" : "끔", {exact:true}).waitFor();
  await dialog.getByRole("button", {name:"이번 전송 구성 닫기"}).click();
}

export async function prepareBrowserWorkspace(t, providerPort, extensionPython = "", fixtureOpenAI = false) {
  const workspace = await mkdtemp(join(tmpdir(), "ags-browser-"));
  const dir = join(workspace, "private");
  const token = randomBytes(32).toString("hex");
  let browser;
  let child;
  let closed;
  async function start(port) {
    const transport = new URL("./provider-transport.mjs", import.meta.url).href;
    child = spawn(process.execPath, ["--import", transport, "dist/apps/server/src/main.js"], {
      env: {
        ...process.env,
        AGS_STATE_DIR: dir,
        AGS_EXTENSION_PYTHON: extensionPython,
        AGS_PORT: String(port),
        AGS_LOCAL_TOKEN: token,
        AGS_OPENROUTER_API_KEY: "",
        AGS_OPENROUTER_MODEL: "",
        AGS_TEST_PROVIDER_PORT: providerPort === undefined ? "" : String(providerPort),
        AGS_ANTHROPIC_API_KEY: "",
        AGS_ANTHROPIC_MODEL: "",
        AGS_GEMINI_API_KEY: "",
        AGS_GEMINI_MODEL: "",
        AGS_OPENAI_API_KEY: providerPort && fixtureOpenAI ? "fixture-only" : "",
        AGS_VOYAGE_API_KEY: "",
        AGS_OPENAI_MODEL: providerPort && fixtureOpenAI ? "fixture-a" : "",
        AGS_CUSTOM_MODEL: "",
        AGS_CUSTOM_API_KEY: "",
        AGS_CUSTOM_BASE_URL: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    closed = once(child, "close");
    const lines = createInterface({ input: child.stdout });
    const [line] = await Promise.race([
      once(lines, "line"),
      closed.then(() => {
        throw new Error("Server exited");
      }),
    ]);
    assert.match(line, /^AGS http:\/\/127\.0\.0\.1:\d+$/);
    return line.slice(4);
  }
  async function stop(signal = "SIGTERM") {
    if (child) {
      child.kill(signal);
      await closed;
      child = undefined;
    }
  }
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      try {
        await stop();
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    }
  });
  browser = await chromium.launch({ executablePath: process.env.AGS_TEST_CHROMIUM || undefined });
  const base = await start(0);
  const context = await browser.newContext();
  context.setDefaultTimeout(20_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const isRunning = () => child?.exitCode === null && child.signalCode === null;
  const openLogin = diagnostic => openWorkspaceLogin(context, base, diagnostic, isRunning);
  return { dir, token, start, stop, base, context, openLogin };
}

export async function openBrowserWorkspace(t, ...options) {
  const { dir, token, start, stop, base, context, openLogin } = await prepareBrowserWorkspace(t, ...options);
  const { page, login, pageErrors } = await openLogin(line => t.diagnostic(line));
  await login.fill(token);
  // The empty state appears before the workspace is ready. Some tests stop the
  // server immediately to seed the database, so finish the first task list read.
  const [tasks] = await Promise.all([
    page.waitForResponse(base + "/api/tasks"),
    page.getByRole("button", { name: "작업실 열기" }).click(),
  ]);
  assert.equal(tasks.status(), 200, "Initial task list");
  await tasks.json();
  await page.getByRole("button", { name: "첫 대화 시작" }).waitFor();
  return { dir, token, start, stop, base, context, page, pageErrors };
}

async function initialConnectionFailed(request, page, base) {
  return request?.failure()?.errorText === "net::ERR_CONNECTION_FAILED" &&
    request.isNavigationRequest() && request.frame() === page.mainFrame() &&
    request.method() === "GET" && request.url() === base + "/" &&
    !request.redirectedFrom() && (await request.response()) === null;
}

async function openWorkspaceLogin(context, base, diagnostic, isRunning) {
  const pageErrors = [];
  // Never include headers, response bodies or workspace URLs in diagnostics.
  const css = new Map();
  const received = response => {
    if (response.url() === base + "/app.css") css.set(response.request(), response.status());
  };
  const failed = request => {
    // A rejected response can emit both events for the same request.
    if (request.url() === base + "/app.css") css.set(request, css.get(request) ?? "request failed");
  };
  for (const attempt of [1, 2]) {
    const page = await context.newPage();
    let first;
    page.once("request", request => { first = request; });
    page.on("pageerror", e => pageErrors.push(e.message));
    page.on("response", received);
    page.on("requestfailed", failed);
    let response;
    try {
      response = await page.goto(base);
      assert.equal(response?.status(), 200, `GET /: HTTP ${response?.status() ?? "no response"}`);
      const login = page.getByLabel("로컬 인증 토큰");
      await login.or(page.getByRole("button", {name:"화면 스타일 다시 불러오기"})).waitFor();
      assert.ok(await login.isVisible(), "작업실 시작 시 화면 스타일을 적용하지 못했습니다.");
      return { page, login, pageErrors };
    } catch (error) {
      if (!response && await initialConnectionFailed(first, page, base)) {
        diagnostic(`GET /: ERR_CONNECTION_FAILED (${attempt}/2)`);
        if (attempt === 1 && isRunning()) {
          // Reusing the tab races Chromium's own navigation to its error page.
          await page.close();
          continue;
        }
      }
      throw error;
    } finally {
      page.off("response", received);
      page.off("requestfailed", failed);
      if (response?.status() === 200) {
        const outcomes = [...css.values()];
        if (outcomes.length !== 1 || outcomes[0] !== 200) diagnostic(`/app.css: ${outcomes.join(" → ") || "no response"}`);
      }
    }
  }
}
