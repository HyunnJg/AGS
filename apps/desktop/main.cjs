const { app, BrowserWindow, clipboard, dialog, shell } = require("electron");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { join, resolve } = require("node:path");
const { attachResume } = require("./resume.cjs");
const { attachBackup } = require("./backup.cjs");
const { defaultDirectory, isDefault, workspaceIdentity, workspaceProfile, hasWorkspaceState, workspaceLabel } = require("./workspaces.cjs");

const directory = resolve(process.env.AGS_STATE_DIR || defaultDirectory);
const identity = workspaceIdentity(directory);
const reopenDefault = process.env.AGS_DESKTOP_REOPEN === "default";
const profiles = join(app.getPath("appData"), "AGS");

let window;
let server;
let stopping = false;
let backup;

function stop() {
  if (stopping) return;
  stopping = true;
  if (!server?.pid || server.exitCode !== null || server.signalCode) {
    app.quit();
    return;
  }
  // A backup can start another server in this process. Only stop the old child.
  const child = server;
  const force = setTimeout(() => child.kill(), 5000).unref();
  child.once("exit", () => clearTimeout(force));
  if (child.connected) child.disconnect();
}

const failures = {
  port: "지정한 포트를 사용 중입니다. AGS_PORT를 비우거나 다른 포트를 선택하세요.",
  locked: "이 작업실을 사용 중인 AGS 서버를 종료한 뒤 다시 열어 주세요.",
  startup: "데이터 폴더 권한과 포트 설정을 확인하고 패키지 전체를 다시 풀어 주세요.",
};

function fail(reason) {
  if (stopping) return;
  stop();
  dialog.showErrorBox("AGS를 열 수 없습니다", failures[reason] ?? failures.startup);
}

function openWorkspace(origin, token) {
  window = new BrowserWindow({
    title: `AGS · ${workspaceLabel(identity)}`, width: 1280, height: 860, show: false,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      partition: "ags-workspace",
    },
  });
  window.on("page-title-updated", event => event.preventDefault());
  window.removeMenu();
  const web = window.webContents;
  const trusted = event => event.senderFrame === web.mainFrame && web.mainFrame.url === `${origin}/`;
  attachResume(web, trusted);
  backup = attachBackup(window, directory, trusted);
  web.ipc.handle("ags:copy-text", async (event, text) => {
    if (stopping || !trusted(event) || typeof text !== "string") return false;
    await clipboard.writeText(text);
    return true;
  });
  web.session.setPermissionRequestHandler((_web, _permission, respond) => respond(false));
  web.session.setPermissionCheckHandler(() => false);
  const requests = web.session.webRequest;
  requests.onBeforeSendHeaders((details, respond) => {
    const { requestHeaders, url, frame } = details;
    if (!stopping && details.webContentsId === web.id && frame === web.mainFrame &&
        url.startsWith(`${origin}/api/`) && requestHeaders.Authorization === "Bearer ags-desktop") {
      requestHeaders.Authorization = `Bearer ${token}`;
    }
    respond({ requestHeaders });
  });
  web.on("will-navigate", event => event.preventDefault());
  web.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  web.on("will-prevent-unload", event => {
    const choice = dialog.showMessageBoxSync(window, {
      type: "warning", title: "AGS", message: "대화 위치와 초안을 저장하지 못했습니다.",
      detail: "계속 작성으로 돌아가 초안을 복사하거나 저장 공간을 확인하세요. 저장 없이 닫으면 다음에 이전 초안이 열릴 수 있습니다.",
      buttons: ["계속 작성", "저장 없이 닫기"], defaultId: 0, cancelId: 0,
    });
    if (choice === 1) event.preventDefault();
    else backup.cancelExport();
  });
  window.on("closed", () => {
    requests.onBeforeSendHeaders(null);
    stop();
  });
  window.loadURL(origin).then(() => {
    if (stopping || web.isDestroyed()) return;
    window.show();
    // The opener may already be gone. Its IPC channel is independent of the server's.
    if (process.connected && ["1", "default"].includes(process.env.AGS_DESKTOP_REOPEN)) {
      process.send("workspace-shown", () => {});
    }
  }).catch(() => { if (!web.isDestroyed()) fail("startup"); });
}

function launch(reopen = false) {
  const token = randomBytes(32).toString("hex");
  server = spawn(join(__dirname, "node.exe"), [join(__dirname, "dist/apps/server/src/main.js")], {
    cwd: __dirname, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: { ...process.env, AGS_STATE_DIR: directory, AGS_DESKTOP_PICKER: "1", AGS_DESKTOP_IPC: "1",
      ...(reopen && { AGS_DESKTOP_REOPEN: "1" }), AGS_PORT: process.env.AGS_PORT || "0", AGS_LOCAL_TOKEN: token },
  });
  const timeout = setTimeout(() => fail("startup"), 60000);
  server.once("message", message => {
    clearTimeout(timeout);
    if (stopping) return;
    if (!Number.isInteger(message.port)) return fail(message.error);
    openWorkspace(`http://127.0.0.1:${message.port}`, token);
  });
  server.once("error", () => {
    clearTimeout(timeout);
    fail("startup");
  });
  // An explicitly disconnected IPC pipe can outlive the process's exit event.
  server.once("exit", async (code) => {
    clearTimeout(timeout);
    if (stopping) {
      const resume = await backup?.afterShutdown(code === 0);
      if (!resume) return app.quit();
      // Keep the instance lock and the original profile, including any legacy drafts.
      window = undefined;
      backup = undefined;
      stopping = false;
      try { launch(true); } catch { fail("startup"); }
      return;
    }
    if (!window) return fail("startup");
    window.webContents.session.webRequest.onBeforeSendHeaders(null);
    dialog.showErrorBox("AGS 서버가 종료됐습니다", "쓰던 초안을 복사한 뒤 창을 닫고 다시 실행하세요.");
  });
}

// A fresh workspace uses the physical folder for both the instance lock and saved state.
const profile = join(profiles, workspaceProfile(identity));
app.setPath("userData", profile);
if (reopenDefault && (!isDefault(directory) || !isDefault(identity))) {
  dialog.showErrorBox("기본 작업실 위치가 바뀌었습니다", "다른 작업실 열기에서 폴더를 다시 확인하세요.");
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else if (process.env.AGS_DESKTOP_REOPEN === "focus-only") {
  // A busy DB without an existing desktop instance must never start a second server.
  app.exit(1);
} else {
  // Older versions could save drafts under an alias. Preserve them without combining profiles.
  const previous = join(profiles, workspaceProfile(reopenDefault ? defaultDirectory : directory));
  if (previous !== profile && hasWorkspaceState(previous)) app.setPath("userData", previous);
  app.on("second-instance", () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on("window-all-closed", stop);
  app.whenReady().then(() => launch(reopenDefault)).catch(() => fail("startup"));
}
