import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { _electron as electron } from "playwright";

test("Windows 패키지에서 작업실 열기, 중복 실행, 초안 보호와 정상 종료", { timeout: 90_000 }, async t => {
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
  await input.press("Enter");
  await page.getByText("[mock] 수신한 메시지: 이어서 쓸 내용", { exact: true }).waitFor();
  await close(page);
  const reopened = await open();
  await reopened.getByText("[mock] 수신한 메시지: 이어서 쓸 내용", { exact: true }).waitFor();
  const composer = reopened.getByRole("textbox", { name: "메시지", exact: true });
  await composer.fill("중단 확인 ".repeat(800));
  await composer.press("Enter");
  await reopened.locator(".reply").last().filter({ hasText: /중단 확인/ }).waitFor();
  await close(reopened);
  const resumed = await open();
  await resumed.getByText(/중단됨$/, { exact: true }).first().waitFor();
  assert.equal(await resumed.getByRole("article").count(), 2);
  assert.equal(await resumed.getByRole("button", { name: "중단" }).count(), 0);
  await close(resumed);
});
