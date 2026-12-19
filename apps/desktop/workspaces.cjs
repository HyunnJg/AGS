const { app, dialog, Menu, safeStorage } = require("electron");
const childProcess = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const { basename, dirname, isAbsolute, join, relative } = require("node:path");
const { sessionSchemaVersion } = require("./package.json");

const limit = 5;

// The normal server can initialize an empty DB. A folder selected here must already be an AGS workspace.
function checkWorkspace(folder) {
  const file = join(folder, "sessions.sqlite");
  if (!lstatSync(file).isFile()) throw new Error("Missing workspace");
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version < 1 || version > sessionSchemaVersion) throw new Error("Unsupported workspace");
    db.prepare("SELECT id,title,preset FROM sessions LIMIT 0");
    db.prepare("SELECT session_id,message,reply,status FROM turns LIMIT 0");
    db.prepare("SELECT session,project,path,version FROM file_references LIMIT 0");
  } finally {
    db.close();
  }
}

function workspacePicker(window, directory, inform, confirm, available) {
  const file = join(app.getPath("userData"), "recent-workspaces.bin");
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

  function remember(folder) {
    const list = recent();
    const pending = `${file}.${randomUUID()}.tmp`;
    try {
      if (!list) throw new Error("Unreadable history");
      const updated = [folder, ...list.filter(path => relative(folder, path) !== "")].slice(0, limit);
      writeFileSync(pending, safeStorage.encryptString(JSON.stringify(updated)), { flag: "wx", flush: true });
      renameSync(pending, file);
    } catch {
      try { rmSync(pending, { force: true }); } catch { /* Keep the previous list. */ }
      inform("최근 목록에 저장하지 못했습니다.", `작업실 폴더는 그대로 사용할 수 있습니다. 폴더에서 직접 선택하세요.\n\n${folder}`);
    }
  }

  function open(folder) {
    const failed = () => {
      if (!window.isDestroyed()) inform("작업실을 열 수 없습니다.",
        `폴더 위치와 AGS 버전을 확인하세요. 이미 열려 있다면 해당 창을 사용하세요.\n\n${folder}`);
    };
    try {
      checkWorkspace(folder);
      const child = childProcess.spawn(process.execPath, [], {
        detached: true, stdio: "ignore",
        env: { ...process.env, AGS_STATE_DIR: folder, AGS_PORT: "0", AGS_DESKTOP_REOPEN: "1" },
      });
      child.on("error", failed);
      child.unref();
      return true;
    } catch {
      failed();
      return false;
    }
  }

  function choose(path) {
    if (window.isDestroyed() || !available()) return;
    try {
      const folder = path ?? dialog.showOpenDialogSync(window, {
        title: "기존 AGS 작업실 폴더 선택", properties: ["openDirectory"],
      })?.[0];
      if (!folder || !confirm("작업실을 새 창에서 열까요?",
        `본인이 만든 작업실만 여세요. 이전 버전의 데이터는 열 때 업데이트됩니다.\n\n${folder}`, "새 창에서 열기")) return;
      const actual = realpathSync.native(folder);
      if (relative(realpathSync.native(directory), actual) === "") {
        inform("현재 작업실입니다.", "다른 작업실 폴더를 선택하세요.");
        return;
      }
      if (path && relative(path, actual) !== "") throw new Error("Folder changed");
      if (open(actual)) remember(actual);
    } catch {
      inform("작업실을 열 수 없습니다.", "이동한 작업실은 폴더에서 다시 선택하세요.");
    }
  }

  function clear() {
    if (window.isDestroyed() || !available() || !confirm("최근 목록을 비울까요?",
      "이 작업실의 목록만 지웁니다. 폴더와 대화는 그대로 남습니다.", "목록 비우기")) return;
    try { rmSync(file, { force: true }); }
    catch { inform("목록을 비우지 못했습니다.", "폴더 권한을 확인하세요."); }
  }

  function show() {
    const list = recent();
    const items = [{ label: "폴더에서 선택…", click: () => choose() }, { type: "separator" }];
    if (list?.length) {
      items.push({ label: "최근 작업실", enabled: false });
      for (const folder of list) {
        const name = `${basename(folder)}   ·   ${basename(dirname(folder))}`;
        items.push({ label: name.replaceAll("&", "&&"), click: () => choose(folder) });
      }
    } else {
      items.push({ label: list ? "최근 작업실 없음" : "최근 목록을 읽을 수 없습니다", enabled: false });
    }
    if (!list || list.length) items.push({ type: "separator" }, { label: "최근 목록 비우기…", click: clear });
    Menu.buildFromTemplate(items).popup({ window });
  }

  return { show, remember, open };
}

module.exports = { workspacePicker };
