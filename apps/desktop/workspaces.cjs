const { app, dialog, Menu, safeStorage } = require("electron");
const childProcess = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { basename, dirname, isAbsolute, join, relative } = require("node:path");
const { sessionSchemaVersion } = require("./package.json");

const limit = 5;
const defaultDirectory = join(homedir(), ".ags", "private");

// Match picker paths even when the launcher received a junction or a Windows short name.
// On first launch only an ancestor may exist. The server still owns directory creation.
function workspaceIdentity(directory) {
  let current = directory;
  for (;;) {
    try {
      return join(realpathSync.native(current), relative(current, directory));
    } catch (error) {
      const parent = dirname(current);
      if (error.code !== "ENOENT" || parent === current) return directory;
      current = parent;
    }
  }
}

const defaultIdentity = workspaceIdentity(defaultDirectory);
const isDefault = folder => relative(defaultIdentity, folder) === "";

// Keep the existing profile key. Window titles must not expose folder names or chat content.
function workspaceProfile(directory) {
  return createHash("sha256").update(directory.toLowerCase()).digest("hex");
}

// Chromium can create an empty profile before AGS has saved anything.
function hasWorkspaceState(profile) {
  return ["resume.bin", "recent-workspaces.bin"].some(name => {
    try {
      lstatSync(join(profile, name));
      return true;
    } catch (error) {
      // Leave errors other than absence to the existing recovery dialogs.
      return error.code !== "ENOENT";
    }
  });
}

function workspaceLabel(directory) {
  return isDefault(directory) ? "기본 작업실" :
    `작업실 ${workspaceProfile(directory).slice(0,6).toUpperCase()}`;
}

// The normal server can initialize an empty DB. A folder selected here must already be an AGS workspace.
function openMode(folder) {
  const file = join(folder, "sessions.sqlite");
  if (!lstatSync(file).isFile()) throw new Error("Missing workspace");
  const { DatabaseSync } = require("node:sqlite");
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version < 1 || version > sessionSchemaVersion) throw new Error("Unsupported workspace");
    db.prepare("SELECT id,title,preset FROM sessions LIMIT 0");
    db.prepare("SELECT session_id,message,reply,status FROM turns LIMIT 0");
    db.prepare("SELECT session,project,path,version FROM file_references LIMIT 0");
    return "1";
  } catch (error) {
    // SQLite BUSY can mean a running desktop owns the exclusive lock. Only try activation.
    if (error.code === "ERR_SQLITE_ERROR" && error.errcode === 5) return "focus-only";
    throw error;
  } finally {
    db?.close();
  }
}

function workspacePicker(window, directory, inform, confirm, available) {
  const file = join(app.getPath("userData"), "recent-workspaces.bin");
  const atDefault = isDefault(workspaceIdentity(directory));
  let activation;
  function recent() {
    try {
      const list = JSON.parse(safeStorage.decryptString(readFileSync(file)));
      if (Array.isArray(list) && list.length <= limit && list.every(path => typeof path === "string" && isAbsolute(path))) return list;
    } catch (error) {
      if (error.code === "ENOENT") return [];
    }
    // Preserve unreadable history until the user explicitly clears it.
    return null;
  }

  function saveRecent(list) {
    if (!list.length) return rmSync(file, { force: true });
    const pending = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(pending, safeStorage.encryptString(JSON.stringify(list)), { flag: "wx", flush: true });
      renameSync(pending, file);
    } catch (error) {
      try { rmSync(pending, { force: true }); } catch { /* Keep the previous list. */ }
      throw error;
    }
  }

  function remember(folder, previous) {
    activation = undefined;
    const list = recent();
    try {
      if (!list) throw new Error("Unreadable history");
      if (previous ? !list.includes(previous) : list[0] === folder) return;
      const rest = list.filter(path => path !== previous && relative(folder, path) !== "");
      saveRecent([folder, ...rest].slice(0, limit));
    } catch {
      inform("최근 목록에 저장하지 못했습니다.", `작업실 폴더는 그대로 사용할 수 있습니다. 폴더에서 직접 선택하세요.\n\n${folder}`);
    }
  }

  function open(folder, { addToRecent = false, previous } = {}) {
    const failed = () => {
      if (!window.isDestroyed()) inform("작업실을 열 수 없습니다.",
        `폴더 위치와 AGS 버전을 확인하세요. 이미 열려 있다면 해당 창을 사용하세요.\n\n${folder}`);
    };
    try {
      const mode = openMode(folder);
      const handoff = mode === "focus-only";
      const waitForWindow = addToRecent && !handoff;
      // All entries labelled as the default workspace must recover the same profile.
      const reopen = isDefault(folder) && mode === "1" ? "default" : mode;
      const child = childProcess.spawn(process.execPath, [], {
        detached: true, stdio: waitForWindow ? ["ignore", "ignore", "ignore", "ipc"] : "ignore",
        env: { ...process.env, AGS_STATE_DIR: folder, AGS_PORT: "0", AGS_DESKTOP_REOPEN: reopen },
      });
      const request = handoff || addToRecent ? { folder, previous } : undefined;
      activation = request;
      const cancel = () => {
        if (activation === request) activation = undefined;
      };
      child.on("error", () => {
        cancel();
        failed();
      });
      if (handoff) {
        child.on("exit", code => {
          if (window.isDestroyed() || activation !== request) return;
          activation = undefined;
          if (code !== 0) {
            inform("다른 프로그램에서 사용 중인 작업실입니다.", "사용 중인 서버나 프로그램을 종료한 뒤 다시 여세요.");
          } else if (addToRecent) remember(folder, previous);
        });
      } else if (waitForWindow) {
        // A successful spawn can still fail to open the database or load the page.
        child.once("disconnect", cancel);
        child.once("exit", cancel);
        child.once("message", message => {
          if (message === "workspace-shown" && !window.isDestroyed() && activation === request) {
            remember(folder, previous);
          }
          if (child.connected) child.disconnect();
        });
        child.channel?.unref();
      }
      child.unref();
    } catch {
      failed();
    }
  }

  function choose(path, { shortcut = false, previous } = {}) {
    if (window.isDestroyed() || !available()) return;
    try {
      const selected = path ?? dialog.showOpenDialogSync(window, {
        title: "기존 AGS 작업실 폴더 선택", properties: ["openDirectory"],
      })?.[0];
      if (!selected) return;
      // Only resolve a saved path after confirmation. The OS picker is an explicit selection.
      const folder = path ?? realpathSync.native(selected);
      const notice = "열려 있으면 해당 창으로 이동합니다. 본인이 만든 작업실만 여세요. 이전 버전의 데이터는 열 때 업데이트됩니다.";
      const location = `${workspaceLabel(folder)}\n${folder}`;
      if (previous) {
        if (!confirm("최근 목록의 위치를 바꾸고 열까요?",
          `최근 목록만 바꿉니다. 파일과 미전송 초안은 옮기지 않습니다.\n${notice}\n\n이전 위치\n${previous}\n\n새 위치 · ${location}`, "교체하고 열기")) return;
      } else if (!confirm("작업실을 열까요?", `${notice}\n\n${location}`, "작업실 열기")) return;
      // Recheck the default path after approval in case its junction moved.
      let actual;
      try {
        actual = realpathSync.native(isDefault(folder) ? defaultDirectory : folder);
      } catch (error) {
        if (!path || isDefault(folder) || !["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
        if (confirm("작업실을 열 수 없습니다.",
          `이 위치에 폴더가 없습니다. 작업실을 옮겼다면 새 위치를 선택하세요.\n\n${folder}`, "폴더 다시 선택…")) {
          choose(undefined, { previous: folder });
        }
        return;
      }
      if (relative(realpathSync.native(directory), actual) === "") {
        inform("현재 작업실입니다.", "다른 작업실 폴더를 선택하세요.");
        return;
      }
      if (relative(folder, actual) !== "") throw new Error("Folder changed");
      open(actual, { addToRecent: !shortcut, previous });
    } catch {
      inform("작업실을 열 수 없습니다.", shortcut ?
        "기본 작업실 위치를 확인하세요. 옮긴 작업실은 폴더에서 직접 선택하세요." : "이동한 작업실은 폴더에서 다시 선택하세요.");
    }
  }

  function forget(folder) {
    if (window.isDestroyed() || !available() || !confirm("최근 목록에서 뺄까요?",
      `현재 목록에서만 뺍니다. 폴더와 대화, 초안은 그대로 남습니다.\n\n${workspaceLabel(folder)}\n${folder}`, "목록에서 빼기")) return;
    try {
      // A folder may have moved or be offline. Only consult the current encrypted list.
      const list = recent();
      if (!list) throw new Error("Unreadable history");
      if (list.includes(folder)) saveRecent(list.filter(path => path !== folder));
      if (activation && (activation.previous === folder || relative(activation.folder, folder) === "")) activation = undefined;
    } catch {
      inform("최근 목록에서 빼지 못했습니다.", "목록을 다시 열거나 폴더 권한을 확인하세요.");
    }
  }

  function clear() {
    if (window.isDestroyed() || !available() || !confirm("최근 목록을 비울까요?",
      "이 작업실의 목록만 지웁니다. 폴더와 대화는 그대로 남습니다.", "목록 비우기")) return;
    try {
      saveRecent([]);
      activation = undefined;
    } catch { inform("목록을 비우지 못했습니다.", "폴더 권한을 확인하세요."); }
  }

  function show() {
    const list = recent();
    const items = [{ label: "폴더에서 선택…", click: () => choose() }];
    if (!atDefault && !list?.some(isDefault)) {
      items.push({ label: "기본 작업실 열기", click: () => choose(defaultIdentity, { shortcut: true }) });
    }
    items.push({ type: "separator" });
    if (list?.length) {
      items.push({ label: "최근 작업실", enabled: false });
      const submenu = [];
      for (const folder of list) {
        const name = `${basename(folder)}   ·   ${basename(dirname(folder))}   (${workspaceLabel(folder)})`;
        const label = name.replaceAll("&", "&&");
        items.push({ label, click: () => choose(folder) });
        submenu.push({ label, click: () => forget(folder) });
      }
      items.push({ type: "separator" }, { label: "최근 목록에서 빼기", submenu });
    } else {
      items.push({ label: list ? "최근 작업실 없음" : "최근 목록을 읽을 수 없습니다", enabled: false });
      if (!list) items.push({ type: "separator" });
    }
    if (!list || list.length) items.push({ label: "최근 목록 비우기…", click: clear });
    Menu.buildFromTemplate(items).popup({ window });
  }

  return { show, remember, open };
}

module.exports = { defaultDirectory, isDefault, workspaceIdentity, workspaceProfile, hasWorkspaceState, workspaceLabel, workspacePicker };
